import fs from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import type { EmbeddedBlock } from "../types";

export const MODEL_NAME = "Xenova/all-MiniLM-L6-v2";
export const MODEL_VERSION = "minilm-l6-v2-1";

export function cacheKey(videoId: string): string {
  return crypto.createHash("sha256").update(`${videoId}::${MODEL_NAME}`).digest("hex").slice(0, 32);
}

interface CacheFile {
  blocks: EmbeddedBlock[];
  modelVersion: string;
}

export function readCache(dir: string, videoId: string): EmbeddedBlock[] | null {
  const file = path.join(dir, `${cacheKey(videoId)}.embeddings.json`);
  if (!fs.existsSync(file)) return null;
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8")) as CacheFile;
    if (data.modelVersion !== MODEL_VERSION) return null;
    if (!Array.isArray(data.blocks) || !data.blocks.length) return null;
    return data.blocks;
  } catch {
    return null;
  }
}

export function writeCache(dir: string, videoId: string, blocks: EmbeddedBlock[]): string {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${cacheKey(videoId)}.embeddings.json`);
  const payload: CacheFile = { blocks, modelVersion: MODEL_VERSION };
  fs.writeFileSync(file, JSON.stringify(payload), "utf8");
  return file;
}
