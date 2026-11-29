import path from "node:path";
import pLimit from "p-limit";
import type { Block, EmbeddedBlock } from "../types";
import { sleep } from "../config/cpu-guard";

type Extractor = (
  texts: string[],
  options: { pooling: "mean"; normalize: boolean },
) => Promise<{ tolist: () => number[][] }>;

let extractorPromise: Promise<Extractor> | null = null;

export interface EmbedOptions {
  batchSize: number;
  batchPauseMs: number;
  threads: number;
  modelsDir: string;
  onProgress?: (done: number, total: number) => void;
}

async function loadExtractor(modelsDir: string): Promise<Extractor> {
  if (extractorPromise) return extractorPromise;

  extractorPromise = (async () => {
    const mod = (await import("@huggingface/transformers")) as unknown as {
      pipeline: (task: string, model: string, opts?: Record<string, unknown>) => Promise<Extractor>;
      env: Record<string, unknown>;
    };

    const cacheDir = path.join(modelsDir, "transformers");
    try {
      mod.env.cacheDir = cacheDir;
      mod.env.allowRemoteModels = true;
    } catch {
      // env is best-effort; the default cache dir still works
    }

    return mod.pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2", { dtype: "fp32" });
  })();

  try {
    return await extractorPromise;
  } catch (err) {
    extractorPromise = null;
    throw err;
  }
}

export async function embedBlocks(blocks: Block[], options: EmbedOptions): Promise<EmbeddedBlock[]> {
  if (!blocks.length) return [];

  const extractor = await loadExtractor(options.modelsDir);
  const batchSize = Math.max(1, options.batchSize);
  const limit = pLimit(Math.max(1, options.threads));

  const batches: Block[][] = [];
  for (let i = 0; i < blocks.length; i += batchSize) {
    batches.push(blocks.slice(i, i + batchSize));
  }

  let done = 0;
  const results: EmbeddedBlock[][] = new Array(batches.length);

  await Promise.all(
    batches.map((batch, index) =>
      limit(async () => {
        const output = await extractor(
          batch.map((block) => block.text),
          { pooling: "mean", normalize: true },
        );
        const vectors = output.tolist();
        results[index] = batch.map((block, i) => ({ ...block, vector: vectors[i] ?? [] }));
        done += batch.length;
        options.onProgress?.(Math.min(done, blocks.length), blocks.length);
        if (options.batchPauseMs > 0) await sleep(options.batchPauseMs);
      }),
    ),
  );

  return results.flat().filter((block) => block.vector.length > 0);
}
