/**
 * End-to-end verification for the 36-hour chunking fix.
 *
 * Builds a synthetic 36-hour transcript, points the pipeline at a local mock
 * OpenAI-compatible endpoint, and asserts:
 *   - one API call per chunk (chunkCount === apiCallCount)
 *   - no API call ever exceeds MAX_INPUT_TOKENS_PER_CALL
 *   - the per-chunk masterpack stays small
 *
 * Run: bun scripts/verify-chunking.ts
 */
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runChunkedPipeline } from "../src/core/chunked";
import { DEFAULT_CONFIG, type Config } from "../src/core/config/defaults";
import { MAX_INPUT_TOKENS_PER_CALL } from "../src/core/api/inferbase-client";
import { countTokens } from "../src/core/tokens";
import { createJobState, saveJobState } from "../src/core/job/state";
import type { FetchedVideo } from "../src/core/types";
import { ProgressTracker } from "../src/core/job/progress";

const HOURS = 36;
const WORDS_PER_MINUTE = 100;

const calls: { tokens: number; model: string }[] = [];

const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => {
    const parsed = JSON.parse(body || "{}") as { messages?: { content: string }[]; model?: string };
    const sent = (parsed.messages ?? []).map((m) => m.content).join("\n");
    calls.push({ tokens: countTokens(sent), model: parsed.model ?? "" });
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { content: "## Chapter 1\n\nA concise English summary of the notes.\n\n- fact one\n- fact two" } }],
      }),
    );
  });
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const port = typeof address === "object" && address ? address.port : 0;
const baseUrl = `http://127.0.0.1:${port}/v1`;

const segments = [];
for (let minute = 0; minute < HOURS * 60; minute++) {
  const words = Array.from(
    { length: WORDS_PER_MINUTE },
    (_, i) => `word${(minute * WORDS_PER_MINUTE + i) % 900} content item ${i}`,
  ).join(" ");
  segments.push({ start: minute * 60, dur: 60, text: words });
}

const video: FetchedVideo = {
  videoId: "synthetic36h",
  url: "https://www.youtube.com/watch?v=synthetic36h",
  title: "Synthetic 36 hour lecture",
  channel: "Test",
  description: "",
  category: "Education",
  thumbnail: "",
  duration: HOURS * 3600,
  chapters: [],
  segments,
  sourceLang: "en",
  sponsorRanges: [],
  sourceCaptionType: "manual",
  contentFlags: [],
};

const workDir = mkdtempSync(join(tmpdir(), "vn-verify-"));
const statePath = join(workDir, "job.json");

const config: Config = {
  ...DEFAULT_CONFIG,
  apiKey: "test-key",
  apiProvider: "inferbase",
  apiBaseUrl: baseUrl,
  apiModel: "mock-model",
  chunkMinutes: 90,
  maxChunks: 60,
  chunkPauseMs: 0,
  cacheDir: join(workDir, "cache"),
  modelsDir: join(workDir, "models"),
  enableLocalLLM: false,
};

const job = createJobState({
  videoId: video.videoId,
  url: video.url,
  depth: "brief",
  targetLang: "en",
});
await saveJobState(statePath, job);

const logs: string[] = [];
const result = await runChunkedPipeline({
  config,
  options: { url: video.url, depth: "brief", targetLang: "en", noRefine: true },
  job,
  statePath,
  jobDir: workDir,
  depth: "brief",
  targetLang: "en",
  tracker: new ProgressTracker({}),
  log: (message) => {
    logs.push(message);
    console.log(`[verify] ${message}`);
  },
  notes: [],
  skipApi: false,
  video,
});

const chunks = result.job.chunks ?? [];
const maxObserved = calls.reduce((max, call) => Math.max(max, call.tokens), 0);

console.log("--- per-chunk breakdown ---");
console.log(
  chunks
    .map(
      (chunk) =>
        `  chunk ${String(chunk.index + 1).padStart(2, "0")}  in ${String(chunk.inputTokens ?? 0).padStart(6)} tok  out ${String(chunk.outputTokens ?? 0).padStart(5)} tok  apiCallMade=${chunk.apiCallMade}`,
    )
    .join("\n"),
);
console.log("--- totals ---");
console.log(`  chunks            : ${chunks.length}`);
console.log(`  API calls made    : ${calls.length}`);
console.log(`  max input tokens  : ${maxObserved}`);
console.log(`  hard cap          : ${MAX_INPUT_TOKENS_PER_CALL}`);

let failures = 0;
function check(label: string, ok: boolean, detail: string): void {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${detail}`);
  if (!ok) failures++;
}

console.log("--- acceptance ---");
check("chunkCount === apiCallCount", chunks.length === calls.length, `${chunks.length} chunks / ${calls.length} calls`);
check(
  "max input tokens <= 14000",
  maxObserved <= MAX_INPUT_TOKENS_PER_CALL,
  `${maxObserved} tokens`,
);
check(
  "every chunk recorded one API call (plus at most one translation retry)",
  chunks.every((chunk) => chunk.apiCallMade === true && (chunk.apiCalls === 1 || (chunk.apiCalls === 2 && chunk.translationRetried === true))),
  `${chunks.filter((chunk) => chunk.apiCallMade).length}/${chunks.length} chunks, ${chunks.reduce((n, chunk) => n + (chunk.translationRetried ? 1 : 0), 0)} retries`,
);
check(
  "per-chunk masterpack stays under the 14000 hard cap",
  chunks.every((chunk) => (chunk.inputTokens ?? 0) <= MAX_INPUT_TOKENS_PER_CALL),
  `max ${Math.max(...chunks.map((chunk) => chunk.inputTokens ?? 0))} tokens`,
);
check(
  "the token budget warning is logged when a chunk exceeds the depth budget",
  logs.some((line) => /above the .* budget of/.test(line)),
  "budget warning present",
);
check(
  "job state exposes the token breakdown",
  chunks.every((chunk) => typeof chunk.inputTokens === "number" && typeof chunk.outputTokens === "number"),
  "inputTokens + outputTokens present",
);

server.close();
rmSync(workDir, { recursive: true, force: true });

if (failures) {
  console.log(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll checks passed.");
process.exit(0);
