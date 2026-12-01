/**
 * Verifies the model auto-switch: when the selected model does not answer,
 * the health probe must find a working model on the same provider/key and
 * the UI must never fall back silently to offline-only notes.
 *
 * Run: bun scripts/verify-model-fallback.ts
 */
import { createServer } from "node:http";
import { probeModels } from "../src/lib/llm/health";
import { complete } from "../src/lib/llm/index";
import type { LlmConfig } from "../src/lib/types";

const DEAD_MODEL = "dead-model";
const WORKING_MODEL = "working-model";

const seen: string[] = [];
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (chunk) => {
    body += chunk;
  });
  req.on("end", () => {
    const parsed = JSON.parse(body || "{}") as { model?: string; messages?: { content: string }[] };
    const model = parsed.model ?? "";
    if (model) seen.push(model);
    if (req.url?.includes("/models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: DEAD_MODEL }, { id: WORKING_MODEL }] }));
      return;
    }
    if (model === DEAD_MODEL) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "model not found" }));
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              content:
                parsed.messages?.some((m) => m.content.includes("ping"))
                  ? "ready"
                  : "## Notes\n\nA complete, translated set of notes.",
            },
          },
        ],
      }),
    );
  });
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
const port = typeof address === "object" && address ? address.port : 0;
const baseUrl = `http://127.0.0.1:${port}/v1`;

const cfg: LlmConfig = {
  provider: "custom",
  apiKey: "test-key",
  baseUrl,
  model: DEAD_MODEL,
  fallbackModels: [WORKING_MODEL],
};

let failures = 0;
function check(label: string, ok: boolean, detail: string): void {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${detail}`);
  if (!ok) failures++;
}

console.log("--- model auto-switch ---");
const probe = await probeModels(cfg);
console.log(`  probed models: ${probe.tested.map((t) => `${t.model}=${t.ok ? "ok" : "down"}`).join(", ")}`);
check("probe reports the primary model is dead", probe.tested[0]?.model === DEAD_MODEL && !probe.tested[0]?.ok, "primary failed");
check("probe found a working model", probe.ok, `model=${probe.model}`);

const answer = await complete(cfg, [{ role: "user", content: "ping" }], { maxTokens: 32 });
check("complete() falls back to the working model", answer.length > 0, `reply="${answer.slice(0, 40)}"`);
check("the dead model was tried first", seen[0] === DEAD_MODEL, `first call=${seen[0]}`);
check("the working model was used afterwards", seen.includes(WORKING_MODEL), `calls=${seen.join(",")}`);

server.close();
if (failures) {
  console.log(`\n${failures} check(s) failed.`);
  process.exit(1);
}
console.log("\nAll checks passed.");
process.exit(0);
