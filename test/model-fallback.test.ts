import { describe, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { probeModels } from "../src/lib/llm/health";
import { complete } from "../src/lib/llm/index";
import type { LlmConfig } from "../src/lib/types";

interface Mock {
  server: Server;
  baseUrl: string;
  calls: string[];
  close: () => Promise<void>;
}

async function startMock(): Promise<Mock> {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
    });
    req.on("end", () => {
      if (req.url?.includes("/models")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "dead-model" }, { id: "working-model" }] }));
        return;
      }
      const parsed = JSON.parse(body || "{}") as { model?: string };
      const model = parsed.model ?? "";
      calls.push(model);
      if (model === "dead-model") {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "model not found" }));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "ready" } }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  return {
    server,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    calls,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("model auto-switch", () => {
  test("the probe skips a dead model and picks one that answers", async () => {
    const mock = await startMock();
    try {
      const cfg: LlmConfig = {
        provider: "custom",
        apiKey: "test-key",
        baseUrl: mock.baseUrl,
        model: "dead-model",
        fallbackModels: ["working-model"],
      };
      const probe = await probeModels(cfg);
      expect(probe.ok).toBe(true);
      expect(probe.model).toBe("working-model");
      expect(probe.tested[0]?.model).toBe("dead-model");
      expect(probe.tested[0]?.ok).toBe(false);
    } finally {
      await mock.close();
    }
  });

  test("complete() falls back to a working model instead of failing", async () => {
    const mock = await startMock();
    try {
      const cfg: LlmConfig = {
        provider: "custom",
        apiKey: "test-key",
        baseUrl: mock.baseUrl,
        model: "dead-model",
        fallbackModels: ["working-model"],
      };
      const reply = await complete(cfg, [{ role: "user", content: "ping" }], { maxTokens: 16 });
      expect(reply).toBe("ready");
      expect(mock.calls[0]).toBe("dead-model");
      expect(mock.calls.includes("working-model")).toBe(true);
    } finally {
      await mock.close();
    }
  });
});
