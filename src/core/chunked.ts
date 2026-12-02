import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config/defaults";
import type { Depth, FetchedVideo } from "./types";
import { fetchVideo } from "./fetch";
import { formatMasterpack, resetApiCallCount, MAX_INPUT_TOKENS_PER_CALL } from "./api/inferbase-client";
import { MASTERPACK_TOKEN_BUDGET } from "./chunk-fit";
import { checkApiBudget } from "./api/budget-guard";
import { estimateJob } from "./api/preflight-estimate";
import { formatUsd, PRICING } from "./api/cost";
import { renderMasterpackPdf } from "./pdf/renderer";
import { canLoadLocalLLM, sleep } from "./config/cpu-guard";
import { ensureModel, loadLocalModel, LocalLLMUnavailableError, type LocalModel } from "./local-llm/model-loader";
import { refineOutline } from "./local-llm/refiner";
import { enrichOutline } from "./local-llm/enricher";
import { markStage, saveJobState, type ChunkState } from "./job/state";
import type { ProgressTracker } from "./job/progress";
import { formatTimestamp } from "../lib/youtube/url";
import { combineProse, combineMasterpacks, planChunks, type ProducedPart } from "./long-video";
import { buildAdaptiveLeaves, type LeafPart } from "./chunk-adaptive";
import { getDepthTier, enrichmentPassesFor, formatDepthTable } from "./config/depth-tiers";
import { writeMasterpack } from "./emit/masterpack";
import type { DraftChapter } from "./segment/cluster";
import type { PipelineOptions, PipelineResult } from "./pipeline";

export interface ChunkedPipelineInput {
  config: Config;
  options: PipelineOptions;
  job: import("./job/state").JobState;
  statePath: string;
  jobDir: string;
  depth: Depth;
  targetLang: string;
  tracker: ProgressTracker;
  log: (message: string) => void;
  notes: string[];
  skipApi: boolean;
  video?: FetchedVideo | null;
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

function chunkKey(start: number, end: number): string {
  return `${Math.round(start)}-${Math.round(end)}`;
}

export async function runChunkedPipeline(input: ChunkedPipelineInput): Promise<PipelineResult> {
  const { config, options, job, statePath, jobDir, depth, targetLang, tracker, log, notes, skipApi } = input;

  let video = input.video ?? null;
  if (!video) {
    log("Fetching transcript and metadata...");
    video = await fetchVideo(options.url, {
      cookiesPath: options.cookiesPath,
      onWarn: log,
      maxVideoMinutes: config.maxVideoMinutes,
      allowLong: true,
      sourceLangOverride: options.sourceLang,
      sourceLangFallback: config.sourceLangFallback,
    });
  }
  markStage(job, "FETCH", "done", `${video.segments.length} segments, ${video.sourceLang}`);
  await saveJobState(statePath, job);

  const chunkMinutes = config.chunkMinutes > 0 ? config.chunkMinutes : 90;
  const plan = planChunks(video, config);
  const windows = plan.map((entry) => entry.window);
  // Budget for the masterpack alone; the system prompt is reserved separately.
  const splitLimit = MASTERPACK_TOKEN_BUDGET;

  const previousByKey = new Map<string, ChunkState>();
  for (const previous of job.chunks ?? []) {
    if (previous.status === "done" && previous.prosePath) {
      previousByKey.set(chunkKey(previous.start, previous.end), previous);
    }
  }

  log(formatDepthTable(depth, video.duration));

  const estimate = estimateJob(video.duration, chunkMinutes, PRICING.inputPerMillion, PRICING.outputPerMillion);
  log(
    `Long video (${formatTimestamp(video.duration)}) → ${windows.length} chunks of ~${chunkMinutes} min (${estimate.chunkCount} estimated), one API call per chunk (cap ${config.maxChunks}).`,
  );
  log(`Estimated total input tokens:  ~${estimate.estimatedInputTokens.toLocaleString()}`);
  log(`Estimated total output tokens: ~${estimate.estimatedOutputTokens.toLocaleString()}`);
  log(`Estimated total cost:          ~${formatUsd(estimate.estimatedCostUsd)} (at current model rates)`);
  log(`Provider: ${config.apiProvider}`);

  const budget = checkApiBudget(windows.length, config.apiProvider);
  if (!budget.safe) {
    const warning = budget.warning ?? "This job may exceed the provider's daily call limit.";
    if (!options.force) {
      throw new Error(`[API] ${warning} → pass --force to run anyway, or raise maxChunks/chunkMinutes.`);
    }
    log(`WARNING: ${warning} Continuing because --force was set.`);
  } else if (budget.dailyLimit !== null) {
    log(`Budget check: ${windows.length} calls / ${budget.dailyLimit} → SAFE`);
  } else {
    log(`Budget check: ${windows.length} calls → no daily cap on ${budget.provider}`);
  }

  resetApiCallCount(windows.length * 4);

  let model: LocalModel | null = null;
  if (!options.noRefine && !skipApi) {
    const guard = canLoadLocalLLM(config);
    if (!guard.ok) {
      log(`Skipping local refinement: ${guard.reason}`);
    } else {
      try {
        log("Loading the local model once for all chunks (first run downloads ~1 GB)...");
        const modelFile = await ensureModel(config);
        model = await loadLocalModel(config, modelFile);
      } catch (error) {
        const reason = error instanceof LocalLLMUnavailableError ? error.message : String(error);
        log(`Local refinement disabled: ${reason}`);
        model = null;
      }
    }
  }

  const enrichmentPasses = enrichmentPassesFor(depth, config.enrichmentPasses);
  let translationFailed = false;

  const chunkDir = join(jobDir, "chunks");
  await mkdir(chunkDir, { recursive: true });

  const produced: ProducedPart[] = [];
  const chunkStates: ChunkState[] = [];
  let totalCost = 0;
  let totalInputTokens = 0;
  let apiCallsMade = 0;
  let languageMismatch = false;

  tracker.begin("SEGMENT");

  const refine = model
    ? async (chapters: DraftChapter[]): Promise<{ chapters: DraftChapter[]; notes: string[] }> => {
        let current = chapters;
        try {
          const refined = await refineOutline(current, {
            model,
            config,
            sourceLang: video!.sourceLang,
            targetLang,
          });
          current = refined.chapters;
          notes.push(...refined.notes);
          if (refined.translationFailed) translationFailed = true;
        } catch (error) {
          notes.push(`Refinement skipped (${error instanceof Error ? error.message : String(error)}).`);
        }
        if (enrichmentPasses > 0) {
          try {
            const enriched = await enrichOutline(current, { model, config, passes: enrichmentPasses });
            current = enriched.chapters;
            notes.push(...enriched.notes);
          } catch (error) {
            notes.push(`Enrichment skipped (${error instanceof Error ? error.message : String(error)}).`);
          }
        }
        return { chapters: current, notes: [] };
      }
    : undefined;

  try {
    for (let index = 0; index < windows.length; index++) {
      const window = windows[index];
      const label = `Chunk ${index + 1}/${windows.length}`;

      const leaves: LeafPart[] = await buildAdaptiveLeaves(
        video,
        window,
        {
          video,
          config,
          depth,
          targetLang,
          useCache: true,
          onProgress: (step) => log(`${label}: ${step}`),
          refine,
        },
        splitLimit,
      );

      for (let leafIndex = 0; leafIndex < leaves.length; leafIndex++) {
        const leaf = leaves[leafIndex];
        const flatIndex = chunkStates.length;
        const key = chunkKey(leaf.window.start, leaf.window.end);
        const leafLabel = leaves.length > 1 ? `${label}.${leafIndex + 1}` : label;
        const chunkPath = join(chunkDir, String(flatIndex + 1).padStart(3, "0"));
        const proseFile = join(chunkPath, "notes.md");
        const mpFile = join(chunkPath, "masterpack.json");
        const txtFile = join(chunkPath, "masterpack.txt");

        const previous = previousByKey.get(key);
        if (previous?.prosePath) {
          const prose = await readText(previous.prosePath);
          if (prose !== null) {
            produced.push({ window: leaf.window, prose, masterpack: leaf.masterpack });
            chunkStates.push({
              index: flatIndex,
              start: leaf.window.start,
              end: leaf.window.end,
              status: "done",
              prosePath: previous.prosePath,
              apiTokens: previous.apiTokens ?? 0,
              costUsd: previous.costUsd ?? 0,
              inputTokens: previous.inputTokens ?? 0,
              outputTokens: previous.outputTokens ?? 0,
              apiCallMade: true,
              apiCalls: 1,
            });
            totalCost += previous.costUsd ?? 0;
            totalInputTokens += previous.apiTokens ?? 0;
            log(`${leafLabel}: reused from previous run.`);
            continue;
          }
        }

        await mkdir(chunkPath, { recursive: true });
        await writeFile(mpFile, `${JSON.stringify(leaf.masterpack, null, 2)}\n`, "utf8");
        await writeFile(txtFile, leaf.text, "utf8");

        let prose: string;
        let inputTokens = leaf.tokens;
        let outputTokens = 0;
        let costUsd = 0;
        let apiCallMade = false;
        let chunkApiCalls = 0;
        let translationRetried = false;

        if (skipApi) {
          prose = `# ${leaf.masterpack.title}\n\n(${leafLabel}: API skipped in --dry-run.)\n`;
        } else {
          const result = await formatMasterpack({
            config,
            masterpack: leaf.masterpack,
            text: leaf.text,
            depth,
            targetLang,
            force: options.force,
            chunkIndex: flatIndex,
            onRetry: (attempt, waitMs, reason) =>
              log(`${leafLabel}: API retry ${attempt} in ${Math.round(waitMs / 1000)}s (${reason})`),
            onLog: log,
          });
          prose = result.prose;
          inputTokens = result.tokens;
          outputTokens = result.outputTokens;
          costUsd = result.costUsd;
          apiCallMade = true;
          chunkApiCalls = result.apiCalls;
          translationRetried = result.translationRetried;
          apiCallsMade += result.apiCalls;
          if (result.languageMismatch) languageMismatch = true;
          totalInputTokens += result.tokens;
          totalCost += result.costUsd;
          log(
            `${leafLabel}: API ok${translationRetried ? " (+1 translation retry)" : ""}, ${result.tokens.toLocaleString()} in / ${result.outputTokens.toLocaleString()} out, ~${formatUsd(result.costUsd)}.`,
          );
        }

        await writeFile(proseFile, `${prose}\n`, "utf8");
        chunkStates.push({
          index: flatIndex,
          start: leaf.window.start,
          end: leaf.window.end,
          status: "done",
          prosePath: proseFile,
          apiTokens: inputTokens,
          costUsd,
          inputTokens,
          outputTokens,
          apiCallMade,
          apiCalls: apiCallMade ? chunkApiCalls : 0,
          translationRetried,
        });
        produced.push({ window: leaf.window, prose, masterpack: leaf.masterpack });

        job.chunks = chunkStates.slice();
        await saveJobState(statePath, job);
      }

      tracker.set((index + 1) / windows.length);
      if (config.chunkPauseMs > 0 && index < windows.length - 1) {
        await sleep(config.chunkPauseMs);
      }
    }
  } finally {
    if (model) await model.dispose();
  }

  if (!produced.length) {
    throw new Error(
      "[CHUNK] Every chunk was empty: no speech was found in any window → pick a video with a real transcript.",
    );
  }

  if (chunkStates.length < 1) {
    throw new Error("[CHUNK] Assertion failed: the chunker produced no chunks → this is a bug, please report it.");
  }
  if (!skipApi) {
    const expectedCalls = chunkStates.reduce((sum, chunk) => sum + (chunk.apiCalls ?? 0), 0);
    const retries = chunkStates.filter((chunk) => chunk.translationRetried).length;
    if (apiCallsMade !== expectedCalls || expectedCalls < chunkStates.length) {
      throw new Error(
        `[CHUNK] Assertion failed: ${apiCallsMade} API calls for ${chunkStates.length} chunks (expected ${expectedCalls}, ${retries} translation retr${retries === 1 ? "y" : "ies"}) — every chunk must make exactly one call, plus at most one translation retry.`,
      );
    }
  }

  const tokenTable = chunkStates
    .map(
      (chunk) =>
        `  chunk ${String(chunk.index + 1).padStart(2, "0")}  ${formatTimestamp(chunk.start)}-${formatTimestamp(chunk.end)}  in ${String(chunk.inputTokens ?? 0).padStart(6)}  out ${String(chunk.outputTokens ?? 0).padStart(5)}  call ${chunk.apiCallMade ? "yes" : "no"}`,
    )
    .join("\n");
  log(`Per-chunk token breakdown:\n${tokenTable}`);

  job.languageMismatch = languageMismatch;
  job.translationFailed = translationFailed;
  if (languageMismatch) {
    log("WARNING: the API output language did not match the target language. The PDF may not be fully translated.");
  }

  markStage(job, "SCRUB", "done", "per-chunk");
  markStage(job, "EMBED", "done", "per-chunk");
  markStage(job, "REFINE", model ? "done" : "skipped", model ? "per-chunk" : "local model unavailable");
  markStage(job, "SEGMENT", "done", `${chunkStates.length} chunks`);
  markStage(job, "EMIT", "done", `${produced.length} parts`);
  markStage(job, "API", skipApi ? "skipped" : "done", skipApi ? "--dry-run" : `${apiCallsMade} chunk calls`);
  await saveJobState(statePath, job);

  const combinedProse = combineProse(produced, video);
  await writeFile(join(jobDir, "notes.md"), combinedProse, "utf8");

  const combinedMasterpack = combineMasterpacks(produced, video, depth, targetLang);
  await writeMasterpack(combinedMasterpack, jobDir);
  job.artifacts.masterpackJson = join(jobDir, "masterpack.json");
  job.artifacts.masterpackTxt = join(jobDir, "masterpack.txt");

  let pdfPath: string | undefined;
  if (!skipApi) {
    tracker.begin("PDF");
    const outPath = join(jobDir, "notes.pdf");
    await renderMasterpackPdf({
      masterpack: combinedMasterpack,
      channel: video.channel,
      prose: combinedProse,
      outPath,
    });
    pdfPath = outPath;
    job.artifacts.pdf = outPath;
    markStage(job, "PDF", "done", outPath);
    log(`PDF written to ${outPath}`);
  } else {
    markStage(job, "PDF", "skipped", "--dry-run");
  }

  job.status = "done";
  job.currentStage = null;
  await saveJobState(statePath, job);
  tracker.finish();

  if (!skipApi) {
    log(
      `Done: ${chunkStates.length} chunks, ${apiCallsMade} API calls, ${totalInputTokens.toLocaleString()} input tokens, ~${formatUsd(totalCost)} total.`,
    );
  }

  return {
    job,
    jobDir,
    masterpackPath: join(jobDir, "masterpack.json"),
    masterpackTextPath: join(jobDir, "masterpack.txt"),
    prosePath: join(jobDir, "notes.md"),
    pdfPath,
    prose: combinedProse,
    notes,
  };
}
