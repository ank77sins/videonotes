/**
 * Reproduces the pathological dense-window case: a window whose masterpack is
 * larger than the hard API cap, and checks that adaptive splitting brings every
 * leaf back under the cap.
 *
 * Run: bun scripts/verify-dense-chunk.ts
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildAdaptiveLeaves } from "../src/core/chunk-adaptive";
import { DEFAULT_CONFIG, type Config } from "../src/core/config/defaults";
import { MAX_INPUT_TOKENS_PER_CALL } from "../src/core/api/inferbase-client";
import { countTokens } from "../src/core/tokens";
import type { FetchedVideo } from "../src/core/types";

const WORDS_PER_MINUTE = 140;
const MINUTES = 60;

const segments = [];
for (let minute = 0; minute < MINUTES; minute++) {
  const words = Array.from(
    { length: WORDS_PER_MINUTE },
    (_, i) => `word${(minute * WORDS_PER_MINUTE + i) % 900} content item ${i}`,
  ).join(" ");
  segments.push({ start: minute * 60, dur: 60, text: words });
}

const video: FetchedVideo = {
  videoId: "dense60m",
  url: "https://www.youtube.com/watch?v=dense60m",
  title: "Synthetic dense lecture",
  channel: "Test",
  description: "",
  category: "Education",
  thumbnail: "",
  duration: MINUTES * 3600 / 60,
  chapters: [],
  segments,
  sourceLang: "en",
  sponsorRanges: [],
  sourceCaptionType: "manual",
  contentFlags: [],
};

const workDir = mkdtempSync(join(tmpdir(), "vn-dense-"));
const config: Config = {
  ...DEFAULT_CONFIG,
  apiKey: "test-key",
  apiProvider: "inferbase",
  apiModel: "mock-model",
  cacheDir: join(workDir, "cache"),
  modelsDir: join(workDir, "models"),
  enableLocalLLM: false,
};

const splitLimit = Math.round(MAX_INPUT_TOKENS_PER_CALL * 0.9);
const leaves = await buildAdaptiveLeaves(
  video,
  { start: 0, end: MINUTES * 60, segments },
  {
    video,
    config,
    depth: "standard",
    targetLang: "en",
    useCache: false,
    onProgress: (step) => console.log(`  [progress] ${step}`),
  },
  splitLimit,
);

console.log(`leaves: ${leaves.length}`);
for (const leaf of leaves) {
  console.log(
    `  ${String(Math.round(leaf.window.start)).padStart(6)}-${String(Math.round(leaf.window.end)).padStart(6)}  ${String(leaf.tokens).padStart(7)} tokens`,
  );
}
const maxLeaf = Math.max(...leaves.map((leaf) => leaf.tokens));
console.log(`cap: ${MAX_INPUT_TOKENS_PER_CALL}, split limit: ${splitLimit}`);
console.log(`max leaf: ${maxLeaf} tokens`);

rmSync(workDir, { recursive: true, force: true });

if (maxLeaf > MAX_INPUT_TOKENS_PER_CALL) {
  console.log("\nFAIL: a leaf exceeds the hard cap.");
  process.exit(1);
}
console.log("\nAll leaves are under the hard cap.");
