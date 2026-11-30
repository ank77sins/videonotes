import type { Config } from "../config/defaults";
import type { LlmConfig, LlmProvider } from "../../lib/types";
import { complete } from "../../lib/llm";
import type { Masterpack } from "../types";
import { masterpackToText } from "../emit/masterpack";
import { preflightTokens, type PreflightResult } from "./token-preflight";
import { estimateCost, recordCost } from "./cost";
import { buildMasterPrompt } from "../prompts/master-prompt";

export class TokenBudgetError extends Error {
  constructor(message: string, readonly preflight: PreflightResult) {
    super(message);
    this.name = "TokenBudgetError";
  }
}

export class ApiCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApiCallError";
  }
}

const RETRYABLE = /(429|rate limit|timed out|timeout|ECONNRESET|ETIMEDOUT|502|503|504)/i;

let apiCallCount = 0;
let apiCallCap = Number.POSITIVE_INFINITY;
const perKeyCount = new Map<string, number>();

export function resetApiCallCount(maxCallsPerJob = Number.POSITIVE_INFINITY): void {
  apiCallCount = 0;
  apiCallCap = maxCallsPerJob;
  perKeyCount.clear();
}

export function getApiCallCount(): number {
  return apiCallCount;
}

export function registerApiCall(key: string): number {
  const keyed = (perKeyCount.get(key) ?? 0) + 1;
  perKeyCount.set(key, keyed);
  if (keyed > 1) {
    throw new ApiCallError(
      `[API] Refusing a second API call for ${key}: each unit of work allows exactly one call → reuse the first response instead of calling again.`,
    );
  }
  apiCallCount++;
  if (apiCallCount > apiCallCap) {
    throw new ApiCallError(
      `[API] Refusing API call ${apiCallCount}: it exceeds this job's cap of ${apiCallCap} calls → raise maxChunks or chunkMinutes, or split the video manually.`,
    );
  }
  return apiCallCount;
}

function providerFor(config: Config): LlmProvider {
  if (!config.apiKey) return "none";
  if (config.apiProvider === "inferbase") return "custom";
  return config.apiProvider as LlmProvider;
}

export function llmConfigFromConfig(config: Config): LlmConfig {
  const provider = providerFor(config);
  return {
    provider,
    apiKey: config.apiKey ?? undefined,
    baseUrl:
      provider === "custom"
        ? config.apiBaseUrl ?? "https://api.inferbase.ai/v1"
        : undefined,
    model: config.apiModel ?? undefined,
  };
}

export interface FormatOptions {
  config: Config;
  masterpack: Masterpack;
  text?: string;
  depth: string;
  targetLang: string;
  force?: boolean;
  retries?: number;
  chunkIndex?: number;
  onRetry?: (attempt: number, waitMs: number, reason: string) => void;
}

export interface FormatResult {
  prose: string;
  tokens: number;
  model: string;
  provider: string;
  preflight: PreflightResult;
  attempts: number;
  outputTokens: number;
  costUsd: number;
  apiCalls: number;
}

export async function formatMasterpack(options: FormatOptions): Promise<FormatResult> {
  const { config, masterpack, depth, targetLang } = options;
  const text = options.text ?? masterpackToText(masterpack);

  const preflight = preflightTokens(text, { force: options.force });
  if (preflight.blocked) {
    throw new TokenBudgetError(preflight.message, preflight);
  }

  const llm = llmConfigFromConfig(config);
  if (llm.provider === "none" || !llm.apiKey) {
    throw new ApiCallError(
      "[API] No cloud API key: the one formatting call needs a key → run `videonotes config set apiKey <key>` or set INFERBASE_API_KEY.",
    );
  }
  if ((llm.provider === "custom" || llm.provider === "gemini") && !llm.model?.trim()) {
    throw new ApiCallError(
      "[API] No model chosen: the provider needs a model name → run `videonotes config set apiModel <model-name>` or set INFERBASE_MODEL.",
    );
  }

  const system = buildMasterPrompt({
    depth,
    targetLang,
    title: masterpack.title,
    sourceCaptionType: masterpack.sourceCaptionType,
    contentFlags: masterpack.contentFlags,
  });

  const messages = [
    { role: "system" as const, content: system },
    { role: "user" as const, content: text },
  ];

  const maxTokens = Math.min(8000, Math.max(1200, Math.round(masterpack.compression.estimatedTokens * 0.9)));
  const retries = options.retries ?? 3;
  const chunkIndex = options.chunkIndex ?? 0;
  const apiCalls = registerApiCall(`${masterpack.videoId}:${depth}:chunk:${chunkIndex}`);
  const outputTokens = maxTokens;
  const costUsd = estimateCost(preflight.tokens, outputTokens);

  let attempts = 0;
  for (let attempt = 0; attempt <= retries; attempt++) {
    attempts = attempt + 1;
    try {
      const prose = await complete(llm, messages, { temperature: 0.2, maxTokens });
      if (!prose.trim()) throw new ApiCallError("[API] The model returned an empty response → retry the job, or pick a different model.");
      const result: FormatResult = {
        prose,
        tokens: preflight.tokens,
        model: llm.model ?? "default",
        provider: llm.provider,
        preflight,
        attempts,
        outputTokens,
        costUsd,
        apiCalls,
      };
      recordCost({
        at: new Date().toISOString(),
        videoId: masterpack.videoId,
        depth,
        inputTokens: preflight.tokens,
        outputTokens,
        costUsd,
        provider: llm.provider,
        model: llm.model ?? "default",
      });
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const canRetry = attempt < retries && RETRYABLE.test(message);
      if (!canRetry) throw new ApiCallError(`[API] Formatting failed: ${message} → check your API key, model name and network, then re-run with --resume.`);
      const waitMs = 2000 * Math.pow(2, attempt);
      options.onRetry?.(attempt + 1, waitMs, message.slice(0, 120));
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  throw new ApiCallError("[API] Formatting failed after retries → check your provider status and re-run with --resume.");
}
