import type { Config } from "../config/defaults";
import type { LlmConfig, LlmProvider } from "../../lib/types";
import { complete } from "../../lib/llm";
import type { Masterpack } from "../types";
import { masterpackToText } from "../emit/masterpack";
import { preflightTokens, type PreflightResult } from "./token-preflight";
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
  onRetry?: (attempt: number, waitMs: number, reason: string) => void;
}

export interface FormatResult {
  prose: string;
  tokens: number;
  model: string;
  provider: string;
  preflight: PreflightResult;
  attempts: number;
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
      "No cloud API key configured. Run `videonotes config set apiKey <key>` or set INFERBASE_API_KEY.",
    );
  }
  if ((llm.provider === "custom" || llm.provider === "gemini") && !llm.model?.trim()) {
    throw new ApiCallError(
      "No model chosen. Run `videonotes config set apiModel <model-name>` or set INFERBASE_MODEL.",
    );
  }

  const system = buildMasterPrompt({
    depth,
    targetLang,
    title: masterpack.title,
  });

  const messages = [
    { role: "system" as const, content: system },
    { role: "user" as const, content: text },
  ];

  const maxTokens = Math.min(8000, Math.max(1200, Math.round(masterpack.compression.estimatedTokens * 0.9)));
  const retries = options.retries ?? 2;

  let attempts = 0;
  for (let attempt = 0; attempt <= retries; attempt++) {
    attempts = attempt + 1;
    try {
      const prose = await complete(llm, messages, { temperature: 0.2, maxTokens });
      if (!prose.trim()) throw new ApiCallError("The API returned an empty response.");
      return {
        prose,
        tokens: preflight.tokens,
        model: llm.model ?? "default",
        provider: llm.provider,
        preflight,
        attempts,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const canRetry = attempt < retries && RETRYABLE.test(message);
      if (!canRetry) throw new ApiCallError(message);
      const waitMs = 2000 * Math.pow(2, attempt);
      options.onRetry?.(attempt + 1, waitMs, message.slice(0, 120));
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  throw new ApiCallError("API call failed after retries.");
}
