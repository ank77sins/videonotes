import type { LlmConfig, LlmProvider } from "../types";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

const DEFAULT_MODELS: Record<LlmProvider, string> = {
  gemini: "gemini-2.0-flash",
  groq: "llama-3.3-70b-versatile",
  openrouter: "google/gemini-2.0-flash-exp:free",
  nvidia: "meta/llama-3.3-70b-instruct",
  freellmapi: "default",
  custom: "",
  ollama: "llama3.2:3b",
  none: "",
};

const OPENAI_COMPATIBLE_BASE: Partial<Record<LlmProvider, string>> = {
  groq: "https://api.groq.com/openai/v1",
  openrouter: "https://openrouter.ai/api/v1",
  nvidia: "https://integrate.api.nvidia.com/v1",
  freellmapi: process.env.FREELLMAPI_BASE_URL || "https://api.freellmapi.com/v1",
};

const OPENAI_COMPATIBLE: LlmProvider[] = ["groq", "openrouter", "nvidia", "freellmapi", "custom"];

export function isOpenAiCompatible(provider: LlmProvider): boolean {
  return OPENAI_COMPATIBLE.includes(provider);
}

export function openAiBase(cfg: LlmConfig): string {
  const configured = cfg.baseUrl?.trim().replace(/\/$/, "");
  if (configured) return configured.replace(/\/chat\/completions$/, "");
  return OPENAI_COMPATIBLE_BASE[cfg.provider] ?? "";
}

export function isConfigured(cfg: LlmConfig | undefined): boolean {
  if (!cfg || cfg.provider === "none") return false;
  if (cfg.provider === "ollama") return true;
  if (cfg.provider === "custom") return Boolean(cfg.baseUrl?.trim());
  return Boolean(cfg.apiKey);
}

export function resolveModel(cfg: LlmConfig): string {
  return cfg.model?.trim() || DEFAULT_MODELS[cfg.provider];
}

function assertConfigured(cfg: LlmConfig) {
  if (!isConfigured(cfg)) {
    throw new Error("No LLM provider configured.");
  }
  if (cfg.provider === "custom" && !cfg.baseUrl?.trim()) {
    throw new Error("Paste your provider's base URL (for Inferbase: https://api.inferbase.ai/v1).");
  }
  if (cfg.provider === "custom" && !cfg.model?.trim()) {
    throw new Error("Pick a model: click \"Load models\" or type a model name.");
  }
  if (cfg.provider !== "ollama" && cfg.provider !== "custom" && !cfg.apiKey) {
    throw new Error(`Missing API key for ${cfg.provider}.`);
  }
}

const DEFAULT_TIMEOUT_MS = 600_000;

async function postJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  timeoutMs = DEFAULT_TIMEOUT_MS,
) {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      throw new Error(
        `The model took longer than ${Math.round(timeoutMs / 1000)}s to respond. ` +
          `Try a smaller model or a shorter video.`,
      );
    }
    throw new Error(
      `Could not reach the model server. Is it running? (${err instanceof Error ? err.message : "network error"})`,
    );
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    if (res.status === 429) {
      const retryAfter = Number(res.headers.get("retry-after") ?? "");
      const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? ` Retry after ${Math.round(retryAfter)}s.` : "";
      throw new Error(
        `Rate limited by the provider (429): too many requests.${wait} ` +
          `The app will back off and retry automatically.`,
      );
    }
    throw new Error(`LLM request failed (${res.status}): ${text.slice(0, 300)}`);
  }
  return res.json();
}

function timeoutFor(cfg: LlmConfig, maxTokens: number): number {
  if (cfg.provider === "ollama") {
    return Math.max(600_000, maxTokens * 120);
  }
  return DEFAULT_TIMEOUT_MS;
}

export async function complete(
  cfg: LlmConfig,
  messages: ChatMessage[],
  opts: { temperature?: number; maxTokens?: number; timeoutMs?: number } = {},
): Promise<string> {
  assertConfigured(cfg);
  const primary = resolveModel(cfg);
  const temperature = opts.temperature ?? 0.3;
  const maxTokens = opts.maxTokens ?? 4096;
  const timeoutMs = opts.timeoutMs ?? timeoutFor(cfg, maxTokens);

  const candidates = [primary, ...(cfg.fallbackModels ?? []).filter((m) => m.trim() && m.trim() !== primary)].slice(0, 6);
  let lastError: unknown;
  for (const model of candidates) {
    try {
      return await completeWithModel(cfg, model, messages, { temperature, maxTokens }, timeoutMs);
    } catch (err) {
      lastError = err;
      const message = err instanceof Error ? err.message : String(err);
      const canSwitch = /404|model|429|rate limit|timed out|timeout|503|502|504|ECONNRESET|ETIMEDOUT|empty|no available/i.test(message);
      if (!canSwitch) break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Request failed.");
}

async function completeWithModel(
  cfg: LlmConfig,
  model: string,
  messages: ChatMessage[],
  opts: { temperature: number; maxTokens: number },
  timeoutMs: number,
): Promise<string> {
  const { temperature, maxTokens } = opts;

  if (cfg.provider === "gemini") {
    const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const contents = messages
      .filter((m) => m.role !== "system")
      .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
    const data = await postJson(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${cfg.apiKey}`,
      {},
      {
        systemInstruction: system ? { parts: [{ text: system }] } : undefined,
        contents,
        generationConfig: { temperature, maxOutputTokens: maxTokens },
      },
      timeoutMs,
    );
    return (
      data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? ""
    ).trim();
  }

  if (isOpenAiCompatible(cfg.provider)) {
    const base = openAiBase(cfg);
    if (!base) throw new Error(`No API base URL configured for ${cfg.provider}.`);
    const data = await postJson(
      `${base}/chat/completions`,
      { Authorization: `Bearer ${cfg.apiKey}` },
      { model, messages, temperature, max_tokens: maxTokens },
      timeoutMs,
    );
    return (data?.choices?.[0]?.message?.content ?? "").trim();
  }

  if (cfg.provider === "ollama") {
   const base = (cfg.baseUrl || "http://127.0.0.1:11434").replace(/\/$/, "").replace("://localhost:", "://127.0.0.1:");

    let ollamaModel = model;
    if (!cfg.model?.trim()) {
      const installed = await listOllamaModels(base).catch(() => [] as string[]);
      if (installed.length) ollamaModel = installed[0];
    }

    let data: any;
    try {
      data = await postJson(
        `${base}/api/chat`,
        {},
        {
          model: ollamaModel,
          messages,
          stream: false,
          options: { temperature, num_predict: maxTokens },
        },
        timeoutMs,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (/not found/i.test(msg)) {
        const installed = await listOllamaModels(base).catch(() => [] as string[]);
        const hint = installed.length
          ? `Installed models: ${installed.join(", ")}. Set one of these as the model in Settings.`
          : "No models are installed yet. Run `ollama pull llama3.2:3b`.";
        throw new Error(`Ollama doesn't have the model "${ollamaModel}". ${hint}`);
      }
      throw err;
    }
    return (data?.message?.content ?? "").trim();
  }

  throw new Error(`Unsupported provider: ${cfg.provider}`);
}

async function listOllamaModels(base: string): Promise<string[]> {
  const res = await fetch(`${base}/api/tags`, { method: "GET" });
  if (!res.ok) return [];
  const data = (await res.json()) as { models?: { name?: string }[] };
  return (data.models ?? []).map((m) => m.name ?? "").filter(Boolean);
}

export async function testProvider(cfg: LlmConfig): Promise<string> {
  const reply = await complete(
    cfg,
    [
      { role: "system", content: "Reply with the single word: ready" },
      { role: "user", content: "ping" },
    ],
    { temperature: 0, maxTokens: 16 },
  );
  return reply.trim().slice(0, 120);
}

export async function vision(
  cfg: LlmConfig,
  imageBase64: string,
  mime: string,
  prompt: string,
): Promise<string> {
  assertConfigured(cfg);
  const model = resolveModel(cfg);

  if (cfg.provider === "gemini") {
    const data = await postJson(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${cfg.apiKey}`,
      {},
      {
        contents: [
          {
            role: "user",
            parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: imageBase64 } }],
          },
        ],
        generationConfig: { temperature: 0.2, maxOutputTokens: 512 },
      },
      120_000,
    );
    return (
      data?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? "").join("") ?? ""
    ).trim();
  }

  if (isOpenAiCompatible(cfg.provider)) {
    const base = openAiBase(cfg);
    if (!base) throw new Error(`No API base URL configured for ${cfg.provider}.`);
    const data = await postJson(
      `${base}/chat/completions`,
      { Authorization: `Bearer ${cfg.apiKey}` },
      {
        model,
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: `data:${mime};base64,${imageBase64}` } },
            ],
          },
        ],
        max_tokens: 512,
      },
      120_000,
    );
    return (data?.choices?.[0]?.message?.content ?? "").trim();
  }

  if (cfg.provider === "ollama") {
    const base = (cfg.baseUrl || "http://localhost:11434").replace(/\/$/, "");
    const data = await postJson(
      `${base}/api/chat`,
      {},
      {
        model,
        stream: false,
        messages: [{ role: "user", content: prompt, images: [imageBase64] }],
        options: { temperature: 0.2 },
      },
      120_000,
    );
    return (data?.message?.content ?? "").trim();
  }

  throw new Error(`Vision not supported for provider: ${cfg.provider}`);
}
