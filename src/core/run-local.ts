import type { Config } from "./config/defaults";
import type { Depth, EmbeddedBlock, FetchedVideo, Masterpack } from "./types";
import { scrub } from "./scrub";
import { embedBlocks } from "./embed/embedder";
import { readCache, writeCache } from "./embed/cache";
import { buildOutline } from "./segment/outline-builder";
import { buildMasterpack, masterpackToText } from "./emit/masterpack";
import { fitMasterpackToBudget, MASTERPACK_TOKEN_BUDGET } from "./chunk-fit";
import { resolveThreads } from "./config/cpu-guard";
import { planChunks, runLocalChunk, combineMasterpacks, type ProducedPart } from "./long-video";

export interface LocalStagesInput {
  video: FetchedVideo;
  config: Config;
  depth: Depth;
  targetLang: string;
  useCache?: boolean;
  onProgress?: (step: string, fraction: number) => void;
}

export interface LocalStagesResult {
  masterpack: Masterpack;
  text: string;
  notes: string[];
  embeddedCount: number;
}

export async function runLocalStages(input: LocalStagesInput): Promise<LocalStagesResult> {
  const { video, config, depth, targetLang } = input;
  const notes: string[] = [];

  input.onProgress?.("Cleaning transcript", 0.1);
  const scrubbed = scrub(video);

  input.onProgress?.("Embedding passages", 0.35);
  let embedded: EmbeddedBlock[] = [];
  if (input.useCache !== false) {
    embedded = readCache(config.cacheDir, video.videoId) ?? [];
  }
  if (!embedded.length) {
    try {
      embedded = await embedBlocks(scrubbed.blocks, {
        batchSize: config.batchSize,
        batchPauseMs: config.batchPauseMs,
        threads: resolveThreads(config),
        modelsDir: config.modelsDir,
      });
      if (input.useCache !== false) writeCache(config.cacheDir, video.videoId, embedded);
    } catch (error) {
      notes.push(
        `Embeddings unavailable (${error instanceof Error ? error.message : String(error)}); using time-based chapters.`,
      );
      embedded = scrubbed.blocks.map((block) => ({ ...block, vector: [] }));
    }
  }

  input.onProgress?.("Finding chapters", 0.7);
  const outline = buildOutline(embedded, video.chapters, depth);

  input.onProgress?.("Assembling masterpack", 0.9);
  const masterpack = buildMasterpack({
    video,
    scrub: scrubbed,
    outline: outline.chapters,
    depth,
    targetLang,
    passingMentions: outline.passingMentions,
  });
  // The masterpack is sent to the API as-is, so it must respect the hard cap.
  const fitted = fitMasterpackToBudget(masterpack, MASTERPACK_TOKEN_BUDGET);

  return {
    masterpack: fitted.masterpack,
    text: fitted.text,
    notes,
    embeddedCount: embedded.filter((block) => block.vector.length > 0).length,
  };
}

export interface ChunkedLocalPart {
  window: ProducedPart["window"];
  masterpack: Masterpack;
  text: string;
}

export interface ChunkedLocalStagesResult {
  chunked: true;
  parts: ChunkedLocalPart[];
  masterpack: Masterpack;
  text: string;
  notes: string[];
  embeddedCount: number;
}

export async function runLocalStagesChunked(input: LocalStagesInput): Promise<ChunkedLocalStagesResult> {
  const { video, config, depth, targetLang } = input;
  const notes: string[] = [];
  const plan = planChunks(video, config);

  const parts: ChunkedLocalPart[] = [];
  for (let i = 0; i < plan.length; i++) {
    const entry = plan[i];
    input.onProgress?.(`Preparing part ${i + 1}/${plan.length} on this device`, (i + 0.5) / plan.length);
    const chunk = await runLocalChunk(entry, {
      video,
      config,
      depth,
      targetLang,
      useCache: input.useCache,
    });
    notes.push(...chunk.notes);
    parts.push({ window: entry.window, masterpack: chunk.masterpack, text: chunk.text });
  }

  const combined = combineMasterpacks(
    parts.map((part) => ({ window: part.window, masterpack: part.masterpack, prose: "" })),
    video,
    depth,
    targetLang,
  );

  return {
    chunked: true,
    parts,
    masterpack: combined,
    text: masterpackToText(combined),
    notes,
    embeddedCount: parts.reduce((sum, part) => sum + part.masterpack.outline.length, 0),
  };
}
