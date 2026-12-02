import type { Config } from "./config/defaults";
import type { Depth, EmbeddedBlock, FetchedVideo, Masterpack, MasterpackChapter } from "./types";
import { DEPTHS } from "./types";
import { scrub } from "./scrub";
import { embedBlocks } from "./embed/embedder";
import { readCache, writeCache } from "./embed/cache";
import { buildOutline } from "./segment/outline-builder";
import { buildMasterpack, masterpackToText } from "./emit/masterpack";
import { fitMasterpackToBudget, MASTERPACK_TOKEN_BUDGET } from "./chunk-fit";
import { resolveThreads } from "./config/cpu-guard";
import { splitByTime, chaptersForWindow, type TimeWindow } from "./chunk-split";
import { formatTimestamp } from "../lib/youtube/url";

export interface ProducedPart {
  window: TimeWindow;
  prose: string;
  masterpack: Masterpack;
}

export function combineProse(parts: ProducedPart[], video: FetchedVideo): string {
  const lines: string[] = [`# ${video.title}`];
  parts.forEach((part, index) => {
    const body = part.prose.trim().replace(/^#{1,6}\s+.*\n+/, "").trim();
    lines.push(`## Part ${index + 1} — ${formatTimestamp(part.window.start)}–${formatTimestamp(part.window.end)}`);
    if (body) lines.push(body);
  });
  return `${lines.join("\n\n")}\n`;
}

export function combineMasterpacks(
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

/**
 * Picks a chunk length that keeps the chunk count within `maxChunks`.
 * Very long videos (100h+) otherwise exceed the cap and fail outright; widening
 * the window keeps them inside the same one-call-per-chunk budget.
 */
export function autoScaleChunkMinutes(
  durationSeconds: number,
  chunkMinutes: number,
  maxChunks: number,
): number {
  if (chunkMinutes <= 0 || maxChunks <= 0 || durationSeconds <= 0) return chunkMinutes;
  const needed = Math.ceil(durationSeconds / (chunkMinutes * 60));
  if (needed <= maxChunks) return chunkMinutes;
  return Math.ceil(durationSeconds / maxChunks / 60);
}

export function shouldChunk(video: FetchedVideo, config: Config, forceSingleCall = false): boolean {
  if (forceSingleCall) return false;
  if (config.chunkMinutes <= 0) return false;
  return video.duration > config.maxVideoMinutes * 60;
}

export interface ChunkPlanPart {
  index: number;
  window: TimeWindow;
  subVideo: FetchedVideo;
}

export function planChunks(video: FetchedVideo, config: Config): ChunkPlanPart[] {
  const chunkMinutes = config.chunkMinutes > 0 ? config.chunkMinutes : 90;
  const windows = splitByTime(video.segments, chunkMinutes * 60);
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
  return windows.map((window, index) => ({
    index,
    window,
    subVideo: {
      ...video,
      title: `${video.title} (Part ${index + 1}/${windows.length})`,
      duration: Math.max(1, window.end - window.start),
      segments: window.segments,
      chapters: chaptersForWindow(video.chapters, window.start, window.end),
    },
  }));
}

export interface LocalChunkResult {
  parts: Array<{ window: TimeWindow; masterpack: Masterpack; text: string }>;
  notes: string[];
}

export interface RunLocalChunkInput {
  video: FetchedVideo;
  config: Config;
  depth: Depth;
  targetLang: string;
  useCache?: boolean;
  onProgress?: (step: string, fraction: number) => void;
}

export async function runLocalChunk(
  part: ChunkPlanPart,
  input: RunLocalChunkInput,
): Promise<{ masterpack: Masterpack; text: string; notes: string[] }> {
  const { config, depth, targetLang } = input;
  const notes: string[] = [];
  const subVideo = part.subVideo;

  const scrubbed = scrub(subVideo);
  const cacheId = `${input.video.videoId}-chunk${part.index + 1}`;
  let embedded: EmbeddedBlock[] = [];
  if (input.useCache !== false) embedded = readCache(config.cacheDir, cacheId) ?? [];
  if (!embedded.length) {
    try {
      embedded = await embedBlocks(scrubbed.blocks, {
        batchSize: config.batchSize,
        batchPauseMs: config.batchPauseMs,
        threads: resolveThreads(config),
        modelsDir: config.modelsDir,
      });
      if (input.useCache !== false) writeCache(config.cacheDir, cacheId, embedded);
    } catch (error) {
      notes.push(
        `Embeddings unavailable for part ${part.index + 1} (${error instanceof Error ? error.message : String(error)}); using time-based chapters.`,
      );
      embedded = scrubbed.blocks.map((block) => ({ ...block, vector: [] }));
    }
  }

  const outline = buildOutline(embedded, subVideo.chapters, depth);
  const masterpack = buildMasterpack({
    video: subVideo,
    scrub: scrubbed,
    outline: outline.chapters,
    depth,
    targetLang,
    passingMentions: outline.passingMentions,
  });
  // A local-only chunk is written to disk and can be sent later, so it must
  // respect the same hard cap.
  const fitted = fitMasterpackToBudget(masterpack, MASTERPACK_TOKEN_BUDGET);

  return { masterpack: fitted.masterpack, text: fitted.text, notes };
}
