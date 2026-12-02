import type { Config } from "./config/defaults";
import type { Block, Depth, EmbeddedBlock, FetchedVideo, Masterpack } from "./types";
import { scrub } from "./scrub";
import { embedBlocks } from "./embed/embedder";
import { readCache, writeCache } from "./embed/cache";
import { buildOutline } from "./segment/outline-builder";
import { buildMasterpack, masterpackToText } from "./emit/masterpack";
import { resolveThreads } from "./config/cpu-guard";
import { splitWindowInHalf, chaptersForWindow, type TimeWindow } from "./chunk-split";
import { fitMasterpackToBudget } from "./chunk-fit";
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
  /**
   * Override for the embedding stage. Production leaves this undefined so the
   * on-device model runs; tests inject a deterministic stub to avoid downloads.
   */
  embed?: (blocks: Block[], config: Config) => Promise<EmbeddedBlock[]>;
}

export interface LeafPart {
  window: TimeWindow;
  masterpack: Masterpack;
  text: string;
  tokens: number;
  notes: string[];
}

const MAX_SPLIT_DEPTH = 3;

/** Headroom kept for the local refinement, which can change the size a little. */
const REFINE_HEADROOM = 0.95;

function subVideoFor(video: FetchedVideo, window: TimeWindow, label: string): FetchedVideo {
  return {
    ...video,
    title: `${video.title} ${label}`,
    duration: Math.max(1, window.end - window.start),
    segments: window.segments,
    chapters: chaptersForWindow(video.chapters, window.start, window.end),
  };
}

interface Prepared {
  video: FetchedVideo;
  scrubbed: ReturnType<typeof scrub>;
  outline: ReturnType<typeof buildOutline>;
  notes: string[];
}

/**
 * Runs the local pipeline (scrub → embed → segment) for one window.
 * The refinement (translation + enrichment) is deliberately *not* run here, so
 * the size of a window is known before paying for the local LLM.
 */
async function prepare(video: FetchedVideo, window: TimeWindow, input: AdaptiveInput, label: string): Promise<Prepared> {
  const subVideo = subVideoFor(video, window, label);
  const notes: string[] = [];
  const scrubbed = scrub(subVideo);

  const cacheId = `${video.videoId}-w${Math.round(window.start)}`;
  let embedded: EmbeddedBlock[] = [];
  if (input.useCache !== false) embedded = readCache(input.config.cacheDir, cacheId) ?? [];
  if (!embedded.length) {
    try {
      embedded = input.embed
        ? await input.embed(scrubbed.blocks, input.config)
        : await embedBlocks(scrubbed.blocks, {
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
  return { video: subVideo, scrubbed, outline, notes };
}

function assemble(prepared: Prepared, chapters: DraftChapter[], input: AdaptiveInput): { masterpack: Masterpack; text: string; tokens: number } {
  const masterpack = buildMasterpack({
    video: prepared.video,
    scrub: prepared.scrubbed,
    outline: chapters,
    depth: input.depth,
    targetLang: input.targetLang,
    passingMentions: prepared.outline.passingMentions,
  });
  const text = masterpackToText(masterpack);
  return { masterpack, text, tokens: countTokens(text) };
}
/**
 * Builds the leaves for one time window.
 *
 * A window whose masterpack would go over the token cap is split in half and
 * each half is measured on its own. The local refinement only runs on the
 * final leaves, so nothing is wasted on a window that ends up being split.
 */
export async function buildAdaptiveLeaves(
  video: FetchedVideo,
  window: TimeWindow,
  input: AdaptiveInput,
  maxTokens: number,
  depthLevel = 0,
  label = "",
): Promise<LeafPart[]> {
  const prepared = await prepare(video, window, input, label || "(part)");
  const unrefined = assemble(prepared, prepared.outline.chapters, input);

  const fits = unrefined.tokens <= Math.round(maxTokens * REFINE_HEADROOM);
  if (!fits && depthLevel < MAX_SPLIT_DEPTH) {
    const halves = splitWindowInHalf(window);
    if (halves) {
      input.onProgress?.(`Splitting an oversized chunk (${unrefined.tokens} > ${maxTokens} tokens)`, 0);
      const leaves: LeafPart[] = [];
      for (let i = 0; i < halves.length; i++) {
        const child = await buildAdaptiveLeaves(video, halves[i], input, maxTokens, depthLevel + 1, `${label}.${i + 1}`);
        leaves.push(...child);
      }
      // Splitting is only worth it when it shrinks the largest single request.
      // (The sum of the leaves is not comparable: every leaf repeats the shared
      // header, so the sum can be larger than the parent even when the split
      // worked.)
      const largest = Math.max(...leaves.map((leaf) => leaf.tokens));
      if (largest < unrefined.tokens) return leaves;
    }
  }

  // This window is a final leaf: refine it exactly once.
  const notes = [...prepared.notes];
  let chapters = prepared.outline.chapters;
  if (input.refine) {
    try {
      const refined = await input.refine(chapters, window);
      chapters = refined.chapters;
      notes.push(...refined.notes);
    } catch (error) {
      notes.push(`Refinement skipped for ${label || "(part)"} (${error instanceof Error ? error.message : String(error)}).`);
    }
  }
  const final = assemble(prepared, chapters, input);

  // Structural guarantee: a leaf may never exceed the API cap. When the
  // content is still too big (very dense transcripts, or a window that could
  // not be split any further), the least important parts are dropped instead of
  // sending an oversized request.
  const fitted = fitMasterpackToBudget(final.masterpack, maxTokens);
  if (fitted.trimmed) {
    notes.push(
      `Chunk ${label || "(part)"} exceeded ${maxTokens} tokens and was trimmed to ${fitted.tokens} tokens to stay under the hard API limit.`,
    );
    input.onProgress?.(`Trimmed an oversized chunk down to ${fitted.tokens} tokens`, 0);
  }

  return [
    {
      window,
      masterpack: fitted.masterpack,
      text: fitted.text,
      tokens: fitted.tokens,
      notes,
    },
  ];
}
