import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "./config/defaults";
import type { Depth, FetchedVideo, Masterpack, MasterpackChapter } from "./types";
import { DEPTHS } from "./types";
import { fetchVideo } from "./fetch";
import { scrub } from "./scrub";
import { embedBlocks } from "./embed/embedder";
import { readCache, writeCache } from "./embed/cache";
import { buildOutline } from "./segment/outline-builder";
import { buildMasterpack, masterpackToText, writeMasterpack } from "./emit/masterpack";
import { formatMasterpack, resetApiCallCount } from "./api/inferbase-client";
import { estimateCost, formatUsd } from "./api/cost";
import { renderMasterpackPdf } from "./pdf/renderer";
import { canLoadLocalLLM, resolveThreads, sleep } from "./config/cpu-guard";
import { ensureModel, loadLocalModel, LocalLLMUnavailableError, type LocalModel } from "./local-llm/model-loader";
import { refineOutline } from "./local-llm/refiner";
import { markStage, saveJobState, type ChunkState } from "./job/state";
import type { ProgressTracker } from "./job/progress";
import { splitByTime, chaptersForWindow, type TimeWindow } from "./chunk-split";
import { formatTimestamp } from "../lib/youtube/url";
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

interface ProducedPart {
  window: TimeWindow;
  prose: string;
  masterpack: Masterpack;
}

function combineProse(parts: ProducedPart[], video: FetchedVideo): string {
  const lines: string[] = [`# ${video.title}`];
  parts.forEach((part, index) => {
    const body = part.prose.trim().replace(/^#{1,6}\s+.*\n+/, "").trim();
    lines.push(`## Part ${index + 1} — ${formatTimestamp(part.window.start)}–${formatTimestamp(part.window.end)}`);
    if (body) lines.push(body);
  });
  return `${lines.join("\n\n")}\n`;
}

function combineMasterpacks(
  parts: ProducedPart[],
  video: FetchedVideo,
  depth: Depth,
  targetLang: string,
): Masterpack {
  const outline: MasterpackChapter[] = [];
  parts.forEach((part, index) => {
    for (const chapter of part.masterpack.outline) {
      outline.push({
        ...chapter,
        chapter: parts.length > 1 ? `Part ${index + 1}: ${chapter.chapter}` : chapter.chapter,
      });
    }
  });

  const sum = (pick: (mp: Masterpack) => number): number =>
    parts.reduce((total, part) => total + pick(part.masterpack), 0);

  const originalChars = sum((mp) => mp.compression.originalChars);
  const masterpackChars = sum((mp) => mp.compression.masterpackChars);
  const estimatedTokens = sum((mp) => mp.compression.estimatedTokens);
  const originalTokens = sum((mp) => mp.compression.breakdown?.originalTokens ?? 0);
  const masterpackTokens = sum((mp) => mp.compression.breakdown?.masterpackTokens ?? 0);
  const savingsPct = originalChars > 0 ? Math.max(0, Math.round((1 - masterpackChars / originalChars) * 100)) : 0;

  return {
    videoId: video.videoId,
    title: video.title,
    duration: video.duration,
    sourceLang: video.sourceLang,
    targetLang,
    depth,
    sourceCaptionType: video.sourceCaptionType,
    contentFlags: video.contentFlags ?? [],
    compression: {
      originalChars,
      masterpackChars,
      estimatedTokens,
      savings: `${savingsPct}%`,
      breakdown: {
        originalTokens,
        masterpackTokens,
        savingsPct,
        apiTargetTokens: DEPTHS[depth].apiTargetTokens,
      },
    },
    outline,
    droppedFluff: {
      sponsorSegments: sum((mp) => mp.droppedFluff.sponsorSegments),
      fillerWordsRemoved: sum((mp) => mp.droppedFluff.fillerWordsRemoved),
      duplicateLines: sum((mp) => mp.droppedFluff.duplicateLines),
      passingMentions: sum((mp) => mp.droppedFluff.passingMentions),
    },
  };
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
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
    });
  }
  markStage(job, "FETCH", "done", `${video.segments.length} segments, ${video.sourceLang}`);
  await saveJobState(statePath, job);

  const chunkMinutes = config.chunkMinutes > 0 ? config.chunkMinutes : 90;
  const chunkSeconds = chunkMinutes * 60;
  const windows = splitByTime(video.segments, chunkSeconds);
  if (!windows.length) {
    throw new Error(
      "[CHUNK] No transcript segments to split: the transcript came back empty → retry the video, or pick one with working captions.",
    );
  }
  if (windows.length > config.maxChunks) {
    const hours = (video.duration / 3600).toFixed(1);
    throw new Error(
      `[CHUNK] Video is ${hours} h → ${windows.length} chunks of ${chunkMinutes} min, over the maxChunks cap of ${config.maxChunks} → raise maxChunks or chunkMinutes in config, or split the video manually.`,
    );
  }

  const previousChunks = job.chunks ?? [];
  const chunks: ChunkState[] = windows.map((window, index) => {
    const previous = previousChunks[index];
    const done = previous?.status === "done";
    return {
      index,
      start: window.start,
      end: window.end,
      status: done ? "done" : "pending",
      prosePath: done ? previous?.prosePath : undefined,
      apiTokens: done ? previous?.apiTokens : undefined,
      costUsd: done ? previous?.costUsd : undefined,
    };
  });
  job.chunks = chunks;
  await saveJobState(statePath, job);

  const perChunkInput = Math.round(chunkMinutes * 120) + 900;
  const perChunkOutput = DEPTHS[depth].apiTargetTokens;
  const estimatedTotal = estimateCost(perChunkInput, perChunkOutput) * windows.length;
  log(
    `Long video (${formatTimestamp(video.duration)}) → ${windows.length} chunks of ~${chunkMinutes} min, one API call per chunk (cap ${config.maxChunks}).`,
  );
  log(
    `Rough API cost for ${windows.length} chunks: ~${formatUsd(estimatedTotal)} (≈${formatUsd(estimateCost(perChunkInput, perChunkOutput))}/chunk, shown before any call).`,
  );

  resetApiCallCount(windows.length);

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

  const chunkDir = join(jobDir, "chunks");
  await mkdir(chunkDir, { recursive: true });

  const produced: ProducedPart[] = [];
  let totalCost = 0;
  let totalInputTokens = 0;

  tracker.begin("SEGMENT");

  try {
    for (let index = 0; index < windows.length; index++) {
      const window = windows[index];
      const label = `Chunk ${index + 1}/${windows.length}`;
      const chunkPath = join(chunkDir, String(index + 1).padStart(2, "0"));
      const proseFile = join(chunkPath, "notes.md");
      const mpFile = join(chunkPath, "masterpack.json");
      const txtFile = join(chunkPath, "masterpack.txt");

      if (chunks[index].status === "done") {
        const prose = await readText(proseFile);
        const mp = await readJson<Masterpack>(mpFile);
        if (prose !== null && mp) {
          produced.push({ window, prose, masterpack: mp });
          totalCost += chunks[index].costUsd ?? 0;
          totalInputTokens += chunks[index].apiTokens ?? 0;
          log(`${label}: reused from previous run.`);
          tracker.set((index + 1) / windows.length);
          continue;
        }
        chunks[index].status = "pending";
      }

      await mkdir(chunkPath, { recursive: true });

      const subVideo: FetchedVideo = {
        ...video,
        title: `${video.title} (Part ${index + 1}/${windows.length})`,
        duration: Math.max(1, window.end - window.start),
        segments: window.segments,
        chapters: chaptersForWindow(video.chapters, window.start, window.end),
      };

      const scrubbed = scrub(subVideo);
      if (!scrubbed.blocks.length) {
        log(`${label}: no speech, skipping.`);
        chunks[index].status = "done";
        chunks[index].apiTokens = 0;
        chunks[index].costUsd = 0;
        await saveJobState(statePath, job);
        continue;
      }

      const cacheId = `${video.videoId}-chunk${index + 1}`;
      let embedded = readCache(config.cacheDir, cacheId) ?? [];
      if (!embedded.length) {
        embedded = await embedBlocks(scrubbed.blocks, {
          batchSize: config.batchSize,
          batchPauseMs: config.batchPauseMs,
          threads: resolveThreads(config),
          modelsDir: config.modelsDir,
          onProgress: (done, total) => tracker.set((index + done / Math.max(1, total)) / windows.length),
        });
        writeCache(config.cacheDir, cacheId, embedded);
      }

      const outline = buildOutline(embedded, subVideo.chapters, depth);
      let chapters = outline.chapters;
      if (model) {
        try {
          const refined = await refineOutline(chapters, {
            model,
            config,
            sourceLang: video.sourceLang,
            targetLang,
          });
          chapters = refined.chapters;
          notes.push(...refined.notes);
        } catch (error) {
          log(`${label}: refinement skipped (${error instanceof Error ? error.message : String(error)}).`);
        }
      }

      const mp = buildMasterpack({
        video: subVideo,
        scrub: scrubbed,
        outline: chapters,
        depth,
        targetLang,
        passingMentions: outline.passingMentions,
      });
      const text = masterpackToText(mp);
      await writeFile(mpFile, `${JSON.stringify(mp, null, 2)}\n`, "utf8");
      await writeFile(txtFile, text, "utf8");

      let prose: string;
      if (skipApi) {
        prose = `# ${subVideo.title}\n\n(${label}: API skipped in --dry-run.)\n`;
        chunks[index].apiTokens = 0;
        chunks[index].costUsd = 0;
      } else {
        const result = await formatMasterpack({
          config,
          masterpack: mp,
          text,
          depth,
          targetLang,
          force: options.force,
          chunkIndex: index,
          onRetry: (attempt, waitMs, reason) =>
            log(`${label}: API retry ${attempt} in ${Math.round(waitMs / 1000)}s (${reason})`),
        });
        prose = result.prose;
        chunks[index].apiTokens = result.tokens;
        chunks[index].costUsd = result.costUsd;
        totalInputTokens += result.tokens;
        totalCost += result.costUsd;
        log(
          `${label}: API ok, ${result.tokens.toLocaleString()} in / ${result.outputTokens.toLocaleString()} out, ~${formatUsd(result.costUsd)}.`,
        );
      }

      await writeFile(proseFile, `${prose}\n`, "utf8");
      chunks[index].status = "done";
      chunks[index].prosePath = proseFile;
      await saveJobState(statePath, job);

      produced.push({ window, prose, masterpack: mp });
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

  markStage(job, "SCRUB", "done", "per-chunk");
  markStage(job, "EMBED", "done", "per-chunk");
  markStage(job, "REFINE", model ? "done" : "skipped", model ? "per-chunk" : "local model unavailable");
  markStage(job, "SEGMENT", "done", `${windows.length} chunks`);
  markStage(job, "EMIT", "done", `${produced.length} parts`);
  markStage(job, "API", skipApi ? "skipped" : "done", skipApi ? "--dry-run" : `${windows.length} chunk calls`);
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
      `Done: ${windows.length} chunks, ${windows.length} API calls, ${totalInputTokens.toLocaleString()} input tokens, ~${formatUsd(totalCost)} total.`,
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
