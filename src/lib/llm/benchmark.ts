import { complete, isOpenAiCompatible, openAiBase, resolveModel } from "./index";
import type { LlmConfig } from "../types";

/**
 * Benchmarks every model a provider serves so the app can pick the one that
 * actually works and answers fastest. This is a UI diagnostic: it is separate
 * from the per-job API-call accounting in core/api.
 */

export interface ModelScore {
  model: string;
  ok: boolean;
  /** 0-100: how good this model looks for this provider/key. */
  score: number;
  /** Human label for the score: "Excellent", "Good", "Fair", "Weak", "Unusable". */
  strength: string;
  latencyMs: number | null;
  reply?: string;
  error?: string;
}

export interface BenchmarkResult {
  ok: boolean;
  provider: string;
  best: string | null;
  results: ModelScore[];
  tested: number;
  error?: string;
}

const MAX_MODELS = 8;
const PROBE_TIMEOUT_MS = 8000;
const CONCURRENCY = 6;

/**
 * Models whose names say they are not chat/completion models (embeddings,
 * rerankers, detectors, PII classifiers, vision/audio encoders). Pinging them
 * wastes time and floods the UI with 404s, so they are skipped up front.
 */
const NON_CHAT_PATTERN =
  /(embed|embedding|rerank|reranker|calibration|detector|detect|pii|guard|moderation|classifier|vision|clip|whisper|audio|tts|speech|ocr|segment|sam|diffusion|stable-diffusion|flux|sdxl|upscal|nemo|parakeet|parse|retriev|bge-|e5-|gte-|arctic-embed|colbert|sentence|coder|starcoder|codestral|code-?llama)/i;

/** Prefer well-known strong chat families so the first few probes are useful. */
const PREFERRED_PATTERN =
  /(gpt-4|gpt-4o|gpt-5|o3|o4|claude|sonnet|opus|gemini-(?:2|1\.5)|llama-?3|llama-?4|qwen2\.5|qwen3|deepseek|mistral-large|mixtral|command-r|70b|72b|405b|instruct|chat)/i;

function preferenceScore(model: string): number {
  let score = 0;
  if (PREFERRED_PATTERN.test(model)) score += 10;
  if (/instruct|chat/i.test(model)) score += 3;
  // Slightly favour larger models for study notes.
  if (/\b(70b|72b|120b|405b)\b/i.test(model)) score += 4;
  if (/\b(1b|1\.5b|2b|3b|4b|7b|8b)\b/i.test(model)) score -= 1;
  return score;
}

/** Only test models that plausibly chat. Keeps the run short and the list useful. */
export function isChatModel(model: string): boolean {
  if (!model.trim()) return false;
  if (NON_CHAT_PATTERN.test(model)) return false;
  return true;
}

async function listModels(cfg: LlmConfig): Promise<string[]> {
  if (cfg.provider === "ollama") {
    const base = (cfg.baseUrl || "http://localhost:11434").replace(/\/$/, "");
    try {
      const res = await fetch(`${base}/api/tags`, {
        method: "GET",
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return [];
      const data = (await res.json()) as { models?: { name?: string }[] };
      return (data.models ?? []).map((m) => m.name ?? "").filter(Boolean);
    } catch {
      return [];
    }
  }

  if (!isOpenAiCompatible(cfg.provider) || cfg.provider === "gemini") {
    // Gemini has no cheap list endpoint in this client; test the configured model.
    return [];
  }

  const base = openAiBase(cfg).replace(/\/$/, "");
  if (!base) return [];
  try {
    const res = await fetch(`${base}/models`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(12000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as { data?: { id?: string }[]; models?: { id?: string; name?: string }[] };
    return [
      ...(data.data ?? []).map((m) => m.id ?? ""),
      ...(data.models ?? []).map((m) => m.id ?? m.name ?? ""),
    ].filter(Boolean);
  } catch {
    return [];
  }
}

export function scoreModel(ok: boolean, latencyMs: number | null, reply: string): number {
  if (!ok) return 0;
  // 40 points for answering at all.
  let score = 40;
  // Up to 40 points for speed (2s or faster is full marks, 10s or slower is 0).
  if (latencyMs !== null) {
    const speed = 1 - Math.min(latencyMs, 10000) / 10000;
    score += Math.round(speed * 40);
  }
  // Up to 20 points for a sane answer.
  const text = reply.trim();
  if (text) score += 5;
  if (/\bready\b/i.test(text)) score += 10;
  if (text.length >= 3 && text.length <= 200) score += 5;
  return Math.max(0, Math.min(100, score));
}

/** Turns a 0-100 score into a plain-language strength tier. */
export function strengthLabel(score: number, ok = true): string {
  if (!ok) return "Unusable";
  if (score >= 90) return "Excellent";
  if (score >= 75) return "Strong";
  if (score >= 60) return "Good";
  if (score >= 40) return "Fair";
  if (score > 0) return "Weak";
  return "Unusable";
}

async function probeOne(cfg: LlmConfig, model: string): Promise<ModelScore> {
  const started = Date.now();
  try {
    const reply = await complete(
      { ...cfg, model, fallbackModels: [] },
      [
        { role: "system", content: "Reply with the single word: ready" },
        { role: "user", content: "ping" },
      ],
      { temperature: 0, maxTokens: 16, timeoutMs: PROBE_TIMEOUT_MS },
    );
    const latencyMs = Date.now() - started;
    if (!reply.trim()) {
      return { model, ok: false, score: 0, strength: "Unusable", latencyMs, error: "empty response" };
    }
    const score = scoreModel(true, latencyMs, reply);
    return {
      model,
      ok: true,
      score,
      strength: strengthLabel(score, true),
      latencyMs,
      reply: reply.trim().slice(0, 80),
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      model,
      ok: false,
      score: 0,
      strength: "Unusable",
      latencyMs: Date.now() - started,
      error: summarizeError(message),
    };
  }
}

/** Turns a long provider error into one short, readable line. */
export function summarizeError(message: string): string {
  if (/\b404\b|not found/i.test(message)) return "Not available for this account";
  if (/\b401\b|unauthori[sz]ed|invalid.*key/i.test(message)) return "Invalid API key";
  if (/\b403\b|forbidden/i.test(message)) return "Access denied for this key";
  if (/\b429\b|rate limit/i.test(message)) return "Rate limited — try again shortly";
  if (/\b5\d\d\b/.test(message)) return "Provider error (server side)";
  if (/timed out|timeout|took longer than/i.test(message)) return "Timed out";
  return message.replace(/\s+/g, " ").slice(0, 90);
}

/** Runs probes in parallel so the whole run finishes in a few seconds. */
async function probeAll(cfg: LlmConfig, models: string[], concurrency = CONCURRENCY): Promise<ModelScore[]> {
  const queue = [...models];
  const results: ModelScore[] = [];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) {
      const model = queue.shift();
      if (!model) break;
      results.push(await probeOne(cfg, model));
    }
  });
  await Promise.all(workers);
  return results;
}

export async function benchmarkModels(cfg: LlmConfig, maxModels = MAX_MODELS): Promise<BenchmarkResult> {
  const primary = resolveModel(cfg);
  const listed = await listModels(cfg);

  // Chat-capable models first (best-looking families first), then the primary
  // even if its name looks unusual (the user may have picked it deliberately).
  const chatModels = listed
    .filter(isChatModel)
    .sort((a, b) => preferenceScore(b) - preferenceScore(a));
  const ordered = [primary, ...chatModels.filter((model) => model !== primary)];

  const candidates: string[] = [];
  for (const model of ordered) {
    if (!model.trim() || candidates.includes(model)) continue;
    candidates.push(model);
    if (candidates.length >= maxModels) break;
  }
  if (!candidates.length) candidates.push(primary);

  const results = await probeAll(cfg, candidates);

  // Rank by connection quality PLUS a quality preference, so a fast coding or
  // tiny model does not beat a strong general chat model just on latency.
  const selectionScore = (result: ModelScore): number =>
    (result.ok ? result.score : -1) + preferenceScore(result.model) * 3;

  results.sort((a, b) => {
    if (a.ok !== b.ok) return a.ok ? -1 : 1;
    const diff = selectionScore(b) - selectionScore(a);
    if (diff !== 0) return diff;
    return (a.latencyMs ?? Infinity) - (b.latencyMs ?? Infinity);
  });

  const best = results.find((result) => result.ok)?.model ?? null;
  const anyOk = results.some((result) => result.ok);

  return {
    ok: anyOk,
    provider: cfg.provider,
    best,
    results,
    tested: results.length,
    error: anyOk
      ? undefined
      : results[0]?.error ??
        "No model answered. The key may be wrong, out of credit, or the provider may be down.",
  };
}
