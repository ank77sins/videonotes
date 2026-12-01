import { complete, isOpenAiCompatible, openAiBase, resolveModel } from "./index";
import type { LlmConfig, LlmProvider } from "../types";

export interface ProbeAttempt {
  model: string;
  ok: boolean;
  error?: string;
}

export interface ProbeResult {
  ok: boolean;
  model: string;
  reply?: string;
  tested: ProbeAttempt[];
  fallbacks: string[];
  error?: string;
}

const MAX_CANDIDATES = 8;

async function listProviderModels(cfg: LlmConfig): Promise<string[]> {
  if (!isOpenAiCompatible(cfg.provider)) return [];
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
    const ids = [
      ...(data.data ?? []).map((m) => m.id ?? ""),
      ...(data.models ?? []).map((m) => m.id ?? m.name ?? ""),
    ].filter(Boolean);
    return [...new Set(ids)].sort();
  } catch {
    return [];
  }
}

const PREFERRED = [
  "gemini-2.0-flash",
  "llama-3.3-70b-versatile",
  "meta/llama-3.3-70b-instruct",
  "google/gemini-2.0-flash-exp:free",
];

export async function probeModels(cfg: LlmConfig): Promise<ProbeResult> {
  const primary = resolveModel(cfg);
  const tested: ProbeAttempt[] = [];
  const fallbacks: string[] = [];
  let firstWorking: string | undefined;
  let firstReply: string | undefined;

  const listed = await listProviderModels(cfg);
  const candidates: string[] = [];
  // The primary model first, then other models this same provider/key serves
  // (so the auto-switch stays inside the same provider), then well-known
  // models as a last resort.
  for (const model of [primary, ...listed, ...PREFERRED]) {
    if (!model.trim() || candidates.includes(model)) continue;
    candidates.push(model);
    if (candidates.length >= MAX_CANDIDATES) break;
  }
  if (!candidates.length) candidates.push(primary);

  for (const model of candidates) {
    try {
      const reply = await complete(
        { ...cfg, model, fallbackModels: [] },
        [
          { role: "system", content: "Reply with the single word: ready" },
          { role: "user", content: "ping" },
        ],
        { temperature: 0, maxTokens: 16 },
      );
      if (!reply.trim()) {
        tested.push({ model, ok: false, error: "empty response" });
        continue;
      }
      tested.push({ model, ok: true });
      fallbacks.push(model);
      if (model === primary) {
        return { ok: true, model, reply: reply.trim().slice(0, 120), tested, fallbacks };
      }
      if (!firstWorking) {
        firstWorking = model;
        firstReply = reply.trim().slice(0, 120);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      tested.push({ model, ok: false, error: message.slice(0, 160) });
    }
  }

  if (firstWorking) {
    return {
      ok: true,
      model: firstWorking,
      reply: firstReply,
      tested,
      fallbacks,
      error: `The model "${primary}" did not answer; "${firstWorking}" did.`,
    };
  }

  const firstError = tested.find((attempt) => !attempt.ok)?.error;
  return {
    ok: false,
    model: primary,
    tested,
    fallbacks,
    error:
      firstError ??
      "No model answered. The key may be wrong, out of credit, or the provider may be down.",
  };
}

export const PROVIDER_LABELS: Partial<Record<LlmProvider, string>> = {
  freellmapi: "FreeLLMAPI",
};
