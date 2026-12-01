import type { Config } from "./config/defaults";
import type { Depth, EmbeddedBlock, FetchedVideo, Masterpack } from "./types";
import { scrub } from "./scrub";
import { embedBlocks } from "./embed/embedder";
import { readCache, writeCache } from "./embed/cache";
import { buildOutline } from "./segment/outline-builder";
import { buildMasterpack, masterpackToText } from "./emit/masterpack";
import { resolveThreads } from "./config/cpu-guard";
import { splitWindowInHalf, chaptersForWindow, type TimeWindow } from "./chunk-split";
import { countTokens } from "./tokens";
import type { DraftChapter } from "./segment/cluster";

export interface AdaptiveInput {
  video: FetchedVideo;
  config: Config;
  depth: Depth;
  targetLang: string;
  useCache?: boolean;
  onProgress?: (step: string, fraction: number) => void;
  refine?: (chapters: DraftChapter[], window: TimeWindow) => Promise<{ chapters: DraftChapter[]; notes: string[] }>;
}

export interface LeafPart {
  window: TimeWindow;
  masterpack: Masterpack;
  text: string;
  tokens: number;
  notes: string[];
}

const MAX_SPLIT_DEPTH = 2;

function subVideoFor(video: FetchedVideo, window: TimeWindow, label: string): FetchedVideo {
  return {
    ...video,
    title: `${video.title} ${label}`,
    duration: Math.max(1, window.end - window.start),
    segments: window.segments,
    chapters: chaptersForWindow(video.chapters, window.start, window.end),
  };
}

async function buildOne(
  video: FetchedVideo,
  window: TimeWindow,
  input: AdaptiveInput,
  label: string,
): Promise<LeafPart> {
  const subVideo = subVideoFor(video, window, label);
  const notes: string[] = [];
  const scrubbed = scrub(subVideo);

  const cacheId = `${video.videoId}-w${Math.round(window.start)}`;
  let embedded: EmbeddedBlock[] = [];
  if (input.useCache !== false) embedded = readCache(input.config.cacheDir, cacheId) ?? [];
  if (!embedded.length) {
    try {
      embedded = await embedBlocks(scrubbed.blocks, {
        batchSize: input.config.batchSize,
        batchPauseMs: input.config.batchPauseMs,
        threads: resolveThreads(input.config),
        modelsDir: input.config.modelsDir,
      });
      if (input.useCache !== false) writeCache(input.config.cacheDir, cacheId, embedded);
    } catch (error) {
      notes.push(`Embeddings unavailable for ${label} (${error instanceof Error ? error.message : String(error)}); using time-based chapters.`);
      embedded = scrubbed.blocks.map((block) => ({ ...block, vector: [] }));
    }
  }

  const outline = buildOutline(embedded, subVideo.chapters, input.depth);
  let chapters = outline.chapters;
  if (input.refine) {
    try {
      const refined = await input.refine(chapters, window);
      chapters = refined.chapters;
      notes.push(...refined.notes);
    } catch (error) {
      notes.push(`Refinement skipped for ${label} (${error instanceof Error ? error.message : String(error)}).`);
    }
  }

  const masterpack = buildMasterpack({
    video: subVideo,
    scrub: scrubbed,
    outline: chapters,
    depth: input.depth,
    targetLang: input.targetLang,
    passingMentions: outline.passingMentions,
  });
  const text = masterpackToText(masterpack);
  return { window, masterpack, text, tokens: countTokens(text), notes };
}

export async function buildAdaptiveLeaves(
  video: FetchedVideo,
  window: TimeWindow,
  input: AdaptiveInput,
  maxTokens: number,
  depthLevel = 0,
  label = "",
): Promise<LeafPart[]> {
  const part = await buildOne(video, window, input, label || "(part)");
  if (part.tokens <= maxTokens || depthLevel >= MAX_SPLIT_DEPTH) return [part];

  const halves = splitWindowInHalf(window);
  if (!halves) return [part];

  input.onProgress?.(`Splitting an oversized chunk (${part.tokens} > ${maxTokens} tokens)`, 0);
  const leaves: LeafPart[] = [];
  for (let i = 0; i < halves.length; i++) {
    const child = await buildAdaptiveLeaves(video, halves[i], input, maxTokens, depthLevel + 1, `${label}.${i + 1}`);
    leaves.push(...child);
  }
  const total = leaves.reduce((sum, leaf) => sum + leaf.tokens, 0);
  if (total >= part.tokens) return [part];
  return leaves;
}
