import { createWriteStream } from "node:fs";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Config } from "../config/defaults";
import { resolveThreads } from "../config/cpu-guard";

export const MODEL_FILE = "qwen2-1.5b-instruct-q4_k_m.gguf";
export const MODEL_URL =
  "https://huggingface.co/Qwen/Qwen2-1.5B-Instruct-GGUF/resolve/main/qwen2-1_5b-instruct-q4_k_m.gguf";
const MIN_BYTES = 400 * 1024 * 1024;

export class LocalLLMUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocalLLMUnavailableError";
  }
}

export type DownloadProgress = (receivedBytes: number, totalBytes: number | null) => void;

export function modelPath(config: Config): string {
  return join(config.modelsDir, MODEL_FILE);
}

async function fileSize(path: string): Promise<number> {
  try {
    const info = await stat(path);
    return info.size;
  } catch {
    return 0;
  }
}

export async function ensureModel(
  config: Config,
  onProgress?: DownloadProgress,
): Promise<string> {
  await mkdir(config.modelsDir, { recursive: true });
  const target = modelPath(config);

  const existing = await fileSize(target);
  if (existing >= MIN_BYTES) return target;

  const partial = `${target}.part`;
  const response = await fetch(MODEL_URL, { redirect: "follow" });
  if (!response.ok || !response.body) {
    throw new LocalLLMUnavailableError(
      `[REFINE] Could not download the local model (HTTP ${response.status}): no connection to the model host → check your network and re-run, or pass --no-refine.`,
    );
  }

  const totalHeader = response.headers.get("content-length");
  const totalBytes = totalHeader ? Number(totalHeader) : null;
  let received = 0;

  const body = Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]);
  body.on("data", (chunk: Buffer) => {
    received += chunk.length;
    onProgress?.(received, totalBytes);
  });

  try {
    await pipeline(body, createWriteStream(partial));
    await rename(partial, target);
  } catch (error) {
    await unlink(partial).catch(() => undefined);
    throw new LocalLLMUnavailableError(
      `[REFINE] Model download failed: ${error instanceof Error ? error.message : String(error)} → delete ~/.videonotes/models/*.part and retry, or pass --no-refine.`,
    );
  }

  const size = await fileSize(target);
  if (size < MIN_BYTES) {
    throw new LocalLLMUnavailableError("Downloaded model looks incomplete: the file is smaller than expected → delete it from ~/.videonotes/models and re-run.");
  }
  return target;
}

export interface LocalModel {
  session: {
    prompt: (
      text: string,
      options?: { maxTokens?: number; temperature?: number },
    ) => Promise<string>;
  };
  dispose: () => Promise<void>;
}

export async function loadLocalModel(config: Config, path: string): Promise<LocalModel> {
  const threads = resolveThreads(config);

  let mod: typeof import("node-llama-cpp");
  try {
    mod = await import("node-llama-cpp");
  } catch (error) {
    throw new LocalLLMUnavailableError(
      `[REFINE] node-llama-cpp could not be loaded (${error instanceof Error ? error.message : String(error)}): the optional refinement step is unavailable → run 'bun install' again, or pass --no-refine.`,
    );
  }

  try {
    const llama = await mod.getLlama({ gpu: false });
    const model = await llama.loadModel({ modelPath: path });
    const context = await model.createContext({ contextSize: 4096, threads });
    const sequence = context.getSequence();
    const chat = new mod.LlamaChatSession({ contextSequence: sequence });

    return {
      session: {
        prompt: async (text, options) => {
          const result = await chat.prompt(text, {
            maxTokens: options?.maxTokens ?? 512,
            temperature: options?.temperature ?? 0.2,
          });
          return typeof result === "string" ? result : String(result);
        },
      },
      dispose: async () => {
        await context.dispose();
        await model.dispose();
      },
    };
  } catch (error) {
    throw new LocalLLMUnavailableError(
      `[REFINE] Could not start the local model: ${error instanceof Error ? error.message : String(error)} → check free memory, or pass --no-refine.`,
    );
  }
}
