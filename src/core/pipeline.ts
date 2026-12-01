import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config/defaults";
import type { Depth, EmbeddedBlock, FetchedVideo, ScrubResult } from "./types";
import { fetchVideo } from "./fetch";
import { scrub } from "./scrub";
import { embedBlocks } from "./embed/embedder";
import { readCache, writeCache } from "./embed/cache";
import { buildOutline } from "./segment/outline-builder";
import { extractEntities } from "./segment/entities";
import { resolveEntities } from "./segment/fuzzy-match";
import { getAmbiguityNote } from "./segment/stoplist";
import type { DraftChapter } from "./segment/cluster";
import { buildMasterpack, masterpackToText, readMasterpack, writeMasterpack } from "./emit/masterpack";
import { formatMasterpack, TokenBudgetError, resetApiCallCount, MAX_INPUT_TOKENS_PER_CALL } from "./api/inferbase-client";
import { fitMasterpackToBudget, MASTERPACK_TOKEN_BUDGET } from "./chunk-fit";
import { formatTokenBudgetTable, DEFAULT_WARN_TOKENS, DEFAULT_FAIL_TOKENS } from "./api/token-preflight";
import { formatUsd } from "./api/cost";
import { renderMasterpackPdf } from "./pdf/renderer";
import { canLoadLocalLLM, resolveThreads, shouldPauseForBattery, sleep } from "./config/cpu-guard";
import { ensureModel, loadLocalModel, LocalLLMUnavailableError } from "./local-llm/model-loader";
import { refineOutline, type RefineResult } from "./local-llm/refiner";
import { enrichOutline } from "./local-llm/enricher";
import { enrichmentPassesFor } from "./config/depth-tiers";
import { ProgressTracker, type ProgressInfo } from "./job/progress";
import {
  createJobState,
  jobStatePath,
  loadJobState,
  markStage,
  saveJobState,
  type JobState,
} from "./job/state";
import { nextStage, resetFrom } from "./job/resume";
import { parseVideoId } from "../lib/youtube/url";
import { runChunkedPipeline } from "./chunked";
import { shouldChunk } from "./long-video";

export interface PipelineOptions {
  url: string;
  depth: Depth;
  targetLang?: string;
  dryRun?: boolean;
  force?: boolean;
  noRefine?: boolean;
  outputDir?: string;
  cookiesPath?: string;
  resume?: boolean;
  allowLong?: boolean;
  sourceLang?: string;
  debugEntities?: boolean;
  onProgress?: (info: ProgressInfo) => void;
  onLog?: (message: string) => void;
}

export interface PipelineResult {
  job: JobState;
  jobDir: string;
  masterpackPath: string;
  masterpackTextPath: string;
  prosePath?: string;
  pdfPath?: string;
  prose?: string;
  notes: string[];
}

interface PipelineContext {
  video: FetchedVideo | null;
  scrubbed: ScrubResult | null;
  embedded: EmbeddedBlock[] | null;
  chapters: DraftChapter[] | null;
  passingMentions: number;
  usedYouTubeChapters: boolean;
  refined: RefineResult | null;
}

async function exists(path: string): Promise<boolean> {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

async function writeEntityDebug(embedded: EmbeddedBlock[], videoId: string): Promise<void> {
  const debugDir = join(process.cwd(), "debug");
  await mkdir(debugDir, { recursive: true });

  const entities = extractEntities(embedded);
  const groups = resolveEntities(entities.flatMap((entry) => entry.entities));

  const annotatedGroups = groups.map((group) => {
    const note =
      getAmbiguityNote(group.canonical) ??
      group.variants.map((variant) => getAmbiguityNote(variant)).find((value) => value) ??
      null;
    return {
      canonical: group.canonical,
      variants: group.variants,
      mergedBlockCount: group.variants.length,
      riskFlag: note ? `high — ${note}` : null,
    };
  });

  const payload = {
    videoId,
    generatedAt: new Date().toISOString(),
    blocks: embedded.map((block, index) => ({
      blockIdx: index,
      start: block.start,
      end: block.end,
      text: block.text,
      entities: entities[index]?.entities ?? [],
    })),
    groups: annotatedGroups,
  };
  await writeFile(join(debugDir, `entities-${videoId}.json`), `${JSON.stringify(payload, null, 2)}\n`, "utf8");

  const mergeLines = annotatedGroups
    .filter((group) => group.variants.length > 1 || group.riskFlag)
    .map((group) => {
      const base = `${group.canonical}  <-  ${group.variants.join(" | ")}`;
      return group.riskFlag ? `${base}   [RISK: ${group.riskFlag}]` : base;
    });
  const mergeText = `${mergeLines.length ? mergeLines.join("\n") : "No entity merges for this video."}\n`;
  await writeFile(join(debugDir, "merges.txt"), mergeText, "utf8");
  await writeFile(join(debugDir, `merges-${videoId}.txt`), mergeText, "utf8");
}

export async function runPipeline(config: Config, options: PipelineOptions): Promise<PipelineResult> {
  resetApiCallCount();
  const log = options.onLog ?? (() => {});
  const videoId = parseVideoId(options.url);
  if (!videoId) throw new Error(
    `[FETCH] Could not read the video id: "${options.url}" is not a YouTube URL or id → paste a full youtube.com/watch?v=… link or the 11-character id.`,
  );

  const depth = options.depth;
  const targetLang = options.targetLang ?? config.defaultTargetLang;
  const jobDir = options.outputDir ?? join(config.cacheDir, "output", `${videoId}-${depth}`);

  const statePath = jobStatePath(join(config.cacheDir, "jobs"), videoId, depth);
  const restored = options.resume ? await loadJobState(statePath) : null;
  const job: JobState =
    restored ?? createJobState({ videoId, url: options.url, depth, targetLang });
  job.targetLang = targetLang;
  job.status = "running";
  if (restored && job.error) resetFrom(job, nextStage(job) ?? "FETCH");

  const tracker = new ProgressTracker({ onUpdate: options.onProgress });
  const notes: string[] = [];
  const ctx: PipelineContext = {
    video: null,
    scrubbed: null,
    embedded: null,
    chapters: null,
    passingMentions: 0,
    usedYouTubeChapters: false,
    refined: null,
  };

  const masterpackJsonPath = join(jobDir, "masterpack.json");
  const masterpackTxtPath = join(jobDir, "masterpack.txt");
  const prosePath = join(jobDir, "notes.md");
  const pdfPath = join(jobDir, "notes.pdf");

  const skipApi = Boolean(options.dryRun);
  const resumeOptions = { dryRun: skipApi, refineEnabled: !options.noRefine };

  if (options.resume && job.chunks?.length) {
    return runChunkedPipeline({
      config,
      options,
      job,
      statePath,
      jobDir,
      depth,
      targetLang,
      tracker,
      log,
      notes,
      skipApi,
      video: null,
    });
  }

  const order = ["FETCH", "SCRUB", "EMBED", "SEGMENT", "REFINE", "EMIT", "API", "PDF"] as const;
  type Stage = (typeof order)[number];

  const startStage = options.resume ? nextStage(job, resumeOptions) : ("FETCH" as Stage);
  if (!startStage) {
    log("Job already complete.");
    tracker.finish();
    return finalise();
  }

  const loadVideo = async (): Promise<FetchedVideo> => {
    if (!ctx.video) {
      log("Fetching transcript and metadata...");
      ctx.video = await fetchVideo(options.url, {
        cookiesPath: options.cookiesPath,
        onWarn: log,
        maxVideoMinutes: config.maxVideoMinutes,
        allowLong: options.allowLong || config.chunkMinutes > 0,
        sourceLangOverride: options.sourceLang,
        sourceLangFallback: config.sourceLangFallback,
      });
    }
    return ctx.video;
  };
  const loadScrubbed = async (): Promise<ScrubResult> => {
    if (!ctx.scrubbed) ctx.scrubbed = scrub(await loadVideo());
    return ctx.scrubbed;
  };
  const loadEmbedded = async (): Promise<EmbeddedBlock[]> => {
    if (ctx.embedded) return ctx.embedded;
    const cached = readCache(config.cacheDir, videoId);
    if (cached) {
      log("Using cached embeddings.");
      ctx.embedded = cached;
      return cached;
    }
    const scrubbed = await loadScrubbed();
    const embedded = await embedBlocks(scrubbed.blocks, {
      batchSize: config.batchSize,
      batchPauseMs: config.batchPauseMs,
      threads: resolveThreads(config),
      modelsDir: config.modelsDir,
      onProgress: (done, total) => tracker.set(done / Math.max(1, total)),
    });
    writeCache(config.cacheDir, videoId, embedded);
    ctx.embedded = embedded;
    return embedded;
  };

  const startIndex = order.indexOf(startStage as Stage);

  for (let i = startIndex; i < order.length; i++) {
    const stage = order[i];

    if (stage === "API" && skipApi) {
      markStage(job, "API", "skipped", "--dry-run");
      markStage(job, "PDF", "skipped", "--dry-run");
      await saveJobState(statePath, job);
      break;
    }

    try {
      switch (stage) {
        case "FETCH": {
          tracker.begin("FETCH");
          markStage(job, "FETCH", "running");
          await saveJobState(statePath, job);
          const video = await loadVideo();
          markStage(job, "FETCH", "done", `${video.segments.length} segments, ${video.sourceLang}, ${video.sourceCaptionType ?? "manual"} captions`);
          log(`Fetched ${video.segments.length} transcript segments (${video.sourceLang}, ${video.sourceCaptionType ?? "manual"} captions).`);
          if (video.sourceCaptionType === "auto") {
            log("Warning: captions are auto-generated (ASR). Names, numbers and technical terms may be wrong.");
          }
          if (video.contentFlags?.length) {
            log(`Content flags: ${video.contentFlags.join(", ")}.`);
          }
          tracker.set(1);
          await saveJobState(statePath, job);
          const chunkable = shouldChunk(video, config, options.allowLong);
          if (chunkable) {
            log("Video exceeds the single-call length cap; switching to chunked processing.");
            return runChunkedPipeline({
              config,
              options,
              job,
              statePath,
              jobDir,
              depth,
              targetLang,
              tracker,
              log,
              notes,
              skipApi,
              video,
            });
          }
          break;
        }
        case "SCRUB": {
          tracker.begin("SCRUB");
          markStage(job, "SCRUB", "running");
          await saveJobState(statePath, job);
          const scrubbed = await loadScrubbed();
          markStage(job, "SCRUB", "done", `${scrubbed.blocks.length} blocks`);
          log(`Scrubbed to ${scrubbed.blocks.length} blocks (${scrubbed.stats.fillerWordsRemoved} filler words, ${scrubbed.stats.duplicateLines} duplicate lines removed).`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "EMBED": {
          tracker.begin("EMBED");
          markStage(job, "EMBED", "running");
          await saveJobState(statePath, job);
          if (!ctx.embedded && !readCache(config.cacheDir, videoId) && (await shouldPauseForBattery(config))) {
            log("On battery and pauseOnBattery is set. Waiting for AC power...");
            while (await shouldPauseForBattery(config)) await sleep(15_000);
          }
          const embedded = await loadEmbedded();
          markStage(job, "EMBED", "done", `${embedded.length} vectors`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "SEGMENT": {
          tracker.begin("SEGMENT");
          markStage(job, "SEGMENT", "running");
          await saveJobState(statePath, job);
          const video = await loadVideo();
          const embedded = await loadEmbedded();
          const outline = buildOutline(embedded, video.chapters, depth);
          ctx.chapters = outline.chapters;
          ctx.passingMentions = outline.passingMentions;
          ctx.usedYouTubeChapters = outline.usedYouTubeChapters;
          if (options.debugEntities) {
            await writeEntityDebug(embedded, videoId);
            log(`Wrote entity debug files to debug/entities-${videoId}.json and debug/merges.txt.`);
          }
          markStage(job, "SEGMENT", "done", `${outline.chapters.length} chapters`);
          log(`Built ${outline.chapters.length} chapters via ${outline.usedYouTubeChapters ? "YouTube chapters" : "text tiling"}.`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "REFINE": {
          if (!ctx.chapters) {
            markStage(job, "REFINE", "skipped", "no outline in memory");
            tracker.skip("REFINE");
            await saveJobState(statePath, job);
            break;
          }
          if (options.noRefine) {
            markStage(job, "REFINE", "skipped", "--no-refine");
            tracker.skip("REFINE");
            await saveJobState(statePath, job);
            break;
          }
          const guard = canLoadLocalLLM(config);
          if (!guard.ok) {
            markStage(job, "REFINE", "skipped", guard.reason);
            log(`Skipping local refinement: ${guard.reason}`);
            tracker.skip("REFINE");
            await saveJobState(statePath, job);
            break;
          }
          tracker.begin("REFINE");
          markStage(job, "REFINE", "running");
          await saveJobState(statePath, job);
          try {
            log("Loading the local model (first run downloads ~1 GB)...");
            const modelFile = await ensureModel(config);
            const model = await loadLocalModel(config, modelFile);
            try {
              ctx.refined = await refineOutline(ctx.chapters, {
                model,
                config,
                sourceLang: ctx.video?.sourceLang,
                targetLang,
                onProgress: (fraction) => tracker.set(fraction),
              });
              notes.push(...ctx.refined.notes);
              job.translationFailed = ctx.refined.translationFailed;

              const passes = enrichmentPassesFor(depth, config.enrichmentPasses);
              if (passes > 0) {
                const enriched = await enrichOutline(ctx.refined.chapters, {
                  model,
                  config,
                  passes,
                  onProgress: (pass, total) => tracker.set(pass / Math.max(1, total)),
                });
                ctx.refined = { ...ctx.refined, chapters: enriched.chapters };
                notes.push(...enriched.notes);
              }
              markStage(job, "REFINE", "done", ctx.refined.notes.join(" ") || "no changes");
              for (const note of ctx.refined.notes) log(note);
            } finally {
              await model.dispose();
            }
          } catch (error) {
            const reason = error instanceof LocalLLMUnavailableError ? error.message : String(error);
            markStage(job, "REFINE", "skipped", reason);
            log(`Local refinement skipped: ${reason}`);
          }
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "EMIT": {
          tracker.begin("EMIT");
          markStage(job, "EMIT", "running");
          await saveJobState(statePath, job);
          const video = await loadVideo();
          const scrubbed = await loadScrubbed();
          const chapters = ctx.refined?.chapters ?? ctx.chapters;
          if (!chapters) throw new Error(
            "[EMIT] No outline in memory: the SEGMENT stage produced nothing → re-run without --resume, or check that the transcript was fetched.",
          );
          const mp = buildMasterpack({
            video,
            scrub: scrubbed,
            outline: chapters,
            depth,
            targetLang,
            passingMentions: ctx.passingMentions,
          });
          // The single-call path still has to respect the hard API cap.
          const fitted = fitMasterpackToBudget(mp, MASTERPACK_TOKEN_BUDGET);
          if (fitted.trimmed) {
            log(
              `Masterpack was trimmed to ${fitted.tokens.toLocaleString()} tokens to stay under the ${MAX_INPUT_TOKENS_PER_CALL.toLocaleString()}-token hard cap.`,
            );
          }
          await writeMasterpack(fitted.masterpack, jobDir);
          job.artifacts.masterpackJson = masterpackJsonPath;
          job.artifacts.masterpackTxt = masterpackTxtPath;
          markStage(job, "EMIT", "done", `~${fitted.masterpack.compression.estimatedTokens} tokens`);
          log(`Masterpack: ${fitted.masterpack.compression.masterpackChars.toLocaleString()} chars (~${fitted.masterpack.compression.estimatedTokens} tokens), ${fitted.masterpack.compression.savings} saved.`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "API": {
          tracker.begin("API");
          markStage(job, "API", "running");
          await saveJobState(statePath, job);
          if (await exists(prosePath)) {
            log("Using existing notes.md (resume).");
            markStage(job, "API", "done", "resume");
            tracker.set(1);
            await saveJobState(statePath, job);
            break;
          }
          const mp = await readMasterpack(masterpackJsonPath);
          const text = await readFile(masterpackTxtPath, "utf8");
          const breakdown = mp.compression.breakdown;
          const table = formatTokenBudgetTable({
            originalTokens: breakdown?.originalTokens ?? mp.compression.originalChars,
            masterpackTokens: breakdown?.masterpackTokens ?? mp.compression.estimatedTokens,
            apiTargetTokens: breakdown?.apiTargetTokens ?? mp.compression.estimatedTokens,
            warnAt: DEFAULT_WARN_TOKENS,
            failAt: DEFAULT_FAIL_TOKENS,
          });
          log(table);
          log("API call (1/1): sending the masterpack for formatting.");
          const result = await formatMasterpack({
            config,
            masterpack: mp,
            text,
            depth,
            targetLang,
            force: options.force,
            onRetry: (attempt, waitMs, reason) =>
              log(`API retry ${attempt} in ${Math.round(waitMs / 1000)}s (${reason})`),
            onLog: log,
          });
          job.languageMismatch = result.languageMismatch;
          if (result.languageMismatch) {
            log(`WARNING: the API output language looks like "${result.detectedLang}" but the target was ${targetLang}.`);
          }
          await writeFile(prosePath, `${result.prose}\n`, "utf8");
          job.artifacts.pdf = undefined;
          markStage(job, "API", "done", `${result.tokens} tokens, ${result.provider}`);
          log(`API returned ${result.prose.length.toLocaleString()} chars.`);
          log(
            `Estimated API cost: ${formatUsd(result.costUsd)} (${result.tokens.toLocaleString()} in / ${result.outputTokens.toLocaleString()} out).`,
          );
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
        case "PDF": {
          tracker.begin("PDF");
          markStage(job, "PDF", "running");
          await saveJobState(statePath, job);
          const mp = await readMasterpack(masterpackJsonPath);
          const prose = (await exists(prosePath)) ? await readFile(prosePath, "utf8") : undefined;
          await mkdir(jobDir, { recursive: true });
          await renderMasterpackPdf({
            masterpack: mp,
            channel: ctx.video?.channel ?? "",
            prose,
            outPath: pdfPath,
          });
          job.artifacts.pdf = pdfPath;
          markStage(job, "PDF", "done", pdfPath);
          log(`PDF written to ${pdfPath}`);
          tracker.set(1);
          await saveJobState(statePath, job);
          break;
        }
      }
    } catch (error) {
      markStage(job, stage, "failed", error instanceof Error ? error.message : String(error));
      job.status = "failed";
      job.error = error instanceof Error ? error.message : String(error);
      await saveJobState(statePath, job);
      throw error;
    }
  }

  tracker.finish();
  return finalise();

  async function finalise(): Promise<PipelineResult> {
    job.status = "done";
    job.currentStage = null;
    await saveJobState(statePath, job);
    const prose = (await exists(prosePath)) ? await readFile(prosePath, "utf8") : undefined;
    return {
      job,
      jobDir,
      masterpackPath: masterpackJsonPath,
      masterpackTextPath: masterpackTxtPath,
      prosePath: prose ? prosePath : undefined,
      pdfPath: job.artifacts.pdf,
      prose,
      notes,
    };
  }
}

export { masterpackToText };
