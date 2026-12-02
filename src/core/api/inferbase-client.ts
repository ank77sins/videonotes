import type { Config } from "../config/defaults";
import type { LlmConfig, LlmProvider } from "../../lib/types";
import { complete, isConfigured } from "../../lib/llm";
import type { Masterpack } from "../types";
import { masterpackToText } from "../emit/masterpack";
import { preflightTokens, type PreflightResult } from "./token-preflight";
import { countTokens } from "../tokens";
import { estimateCost, recordCost } from "./cost";
import { buildMasterPrompt } from "../prompts/master-prompt";
import { REVIEW_PROMPT } from "../notes/review";
import { assessProse, cleanProseMarkdown, stripModelTokens } from "../notes/prose-cleaner";
import { getDepthTier } from "../config/depth-tiers";
import { detectLanguageWithConfidence, normalizeLang } from "../fetch/language-detect";
import { DETECTABLE_LANGUAGES, resolveTargetLanguage } from "../config/languages";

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

export const MAX_INPUT_TOKENS_PER_CALL = 14000;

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
        : provider === "freellmapi"
          ? process.env.FREELLMAPI_BASE_URL || "https://api.freellmapi.com/v1"
          : undefined,
    model: config.apiModel ?? (provider === "freellmapi" ? process.env.FREELLMAPI_MODEL || "default" : undefined),
    fallbackModels: config.apiFallbackModels ?? [],
  };
}

function envKeyFor(name: string): string | undefined {
  switch (name) {
    case "freellmapi":
      return process.env.FREELLMAPI_API_KEY;
    case "inferbase":
      return process.env.INFERBASE_API_KEY;
    case "groq":
      return process.env.GROQ_API_KEY;
    case "openrouter":
      return process.env.OPENROUTER_API_KEY;
    case "nvidia":
      return process.env.NVIDIA_API_KEY;
    case "gemini":
      return process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
    default:
      return undefined;
  }
}

function candidateChain(config: Config): { chain: LlmConfig[]; skipped: string[] } {
  const chain: LlmConfig[] = [];
  const skipped: string[] = [];
  const primary = llmConfigFromConfig(config);
  if (isConfigured(primary) && primary.provider !== "none") chain.push(primary);

  for (const name of config.providerFallback ?? []) {
    if (name === "local-only") break;
    if (name === config.apiProvider) continue;
    const key = envKeyFor(name);
    if (!key) {
      skipped.push(name);
      continue;
    }
    if (name === "freellmapi") {
      chain.push({
        provider: "freellmapi",
        apiKey: key,
        baseUrl: process.env.FREELLMAPI_BASE_URL || "https://api.freellmapi.com/v1",
        model: process.env.FREELLMAPI_MODEL || "default",
      });
    } else if (name === "inferbase") {
      chain.push({
        provider: "custom",
        apiKey: key,
        baseUrl: process.env.INFERBASE_BASE_URL || "https://api.inferbase.ai/v1",
        model: process.env.INFERBASE_MODEL || undefined,
      });
    } else {
      chain.push({ provider: name as LlmProvider, apiKey: key });
    }
  }
  return { chain, skipped };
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
  onLog?: (message: string) => void;
  /** Re-ask the model once when it answers in the wrong language. Default true. */
  enforceTranslation?: boolean;
  /** Subject of the lecture, e.g. "Modern Indian History". */
  subject?: string;
  /** Target level, e.g. "college-exam". */
  level?: string;
  /** Requested output format, e.g. "summary". */
  format?: string;
  /** Extra processing rules the user asked for. */
  rules?: string;
  /** Compact, already-serialized reader brief. */
  briefText?: string;
  /** Capped subject knowledge from Wikipedia / DuckDuckGo. */
  subjectKnowledge?: string;
}

const NON_LATIN_SCRIPT =
  /[\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u0980-\u09FF\u0A00-\u0A7F\u0A80-\u0AFF\u0B00-\u0B7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F\u0E00-\u0E7F\u0E80-\u0EFF\u1000-\u109F\u10A0-\u10FF\u1100-\u11FF\u1780-\u17FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/g;

/** Languages written with the Latin alphabet: any other script in the output is residue. */
const LATIN_TARGET_LANGS = new Set([
  "en", "es", "fr", "de", "pt", "it", "nl", "id", "ms", "tr", "vi", "pl",
  "ro", "cs", "sv", "da", "no", "fi", "hu", "hr", "sk", "sl", "et", "lv",
  "lt", "sw", "tl", "fil", "af", "ca", "gl", "eu", "cy", "ga", "is", "sq",
  "az", "uz", "ha", "yo", "ig", "zu",
]);

export function foreignScriptCount(text: string): number {
  return (text.match(NON_LATIN_SCRIPT) ?? []).length;
}

/** Joins every markdown heading so language detection also covers headings. */
export function headingSample(text: string): string {
  return text
    .split("\n")
    .filter((line) => /^\s*#{1,6}\s+/.test(line))
    .map((line) => line.replace(/^\s*#{1,6}\s+/, ""))
    .join(" ");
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
  detectedLang: string;
  languageMismatch: boolean;
  translationRetried: boolean;
  overBudget: boolean;
}

export async function formatMasterpack(options: FormatOptions): Promise<FormatResult> {
  const { config, masterpack, depth, targetLang } = options;
  const text = options.text ?? masterpackToText(masterpack);

  const resolvedTarget = resolveTargetLanguage(targetLang);
  const targetLabel = resolvedTarget.label;
  const targetCode = resolvedTarget.code;
  const targetDetectable = targetCode !== null && DETECTABLE_LANGUAGES.has(targetCode);

  const system = buildMasterPrompt({
    depth,
    targetLang: targetLabel,
    title: masterpack.title,
    sourceCaptionType: masterpack.sourceCaptionType,
    contentFlags: masterpack.contentFlags,
    subject: options.subject,
    level: options.level,
    format: options.format,
    rules: options.rules,
    briefText: options.briefText,
    subjectKnowledge: options.subjectKnowledge,
  });

  // The hard cap covers the whole request: system prompt + masterpack.
  // --force never bypasses it.
  const systemTokens = countTokens(system);
  const preflight = preflightTokens(text, { force: options.force });
  const requestTokens = preflight.tokens + systemTokens;
  if (requestTokens > MAX_INPUT_TOKENS_PER_CALL) {
    throw new TokenBudgetError(
      `[API] Chunk exceeds token budget: ${requestTokens} tokens (${systemTokens} prompt + ${preflight.tokens} masterpack) > ${MAX_INPUT_TOKENS_PER_CALL} limit. ` +
        `This means chunking failed. Video duration / chunk count produced an oversized masterpack. ` +
        `Reduce --chunk-minutes or increase compression level.`,
      preflight,
    );
  }

  const tier = getDepthTier(depth as Masterpack["depth"]);
  const overBudget = requestTokens > tier.apiTokenBudget;
  if (overBudget) {
    options.onLog?.(
      `[API] Request is ~${requestTokens} tokens, above the ${depth} budget of ${tier.apiTokenBudget}; still under the hard ${MAX_INPUT_TOKENS_PER_CALL} cap.`,
    );
  }

  const { chain, skipped } = candidateChain(config);
  if (!chain.length) {
    throw new ApiCallError(
      "[API] No cloud API key: the one formatting call needs a key → run `videonotes config set apiKey <key>` or set INFERBASE_API_KEY, NVIDIA_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY, or FREELLMAPI_API_KEY.",
    );
  }
  if (skipped.length) {
    options.onLog?.(`[API] Provider fallback skipped (no key): ${skipped.join(", ")}`);
  }

  const messages = [
    { role: "system" as const, content: system },
    { role: "user" as const, content: text },
  ];

  const maxTokens = Math.min(8000, Math.max(1200, Math.round(masterpack.compression.estimatedTokens * 0.9)));
  const retries = options.retries ?? 3;
  const chunkIndex = options.chunkIndex ?? 0;
  // registerApiCall enforces the per-unit and per-job cap; its return value is
  // the running job total, so count this chunk's own calls separately.
  registerApiCall(`${masterpack.videoId}:${depth}:chunk:${chunkIndex}`);
  const outputTokens = maxTokens;
  const costUsd = estimateCost(requestTokens, outputTokens);
  const targetBase = targetCode ?? "und";

  let attempts = 0;
  let lastError = "";
  for (let ci = 0; ci < chain.length; ci++) {
    const llm = chain[ci];
    if (ci > 0) {
      options.onLog?.(
        `[API] Primary provider failed (${lastError.slice(0, 120)}); falling back to ${llm.provider}.`,
      );
    }
    for (let attempt = 0; attempt <= retries; attempt++) {
      attempts = attempt + 1;
      try {
        const prose = await complete(llm, messages, { temperature: 0.2, maxTokens });
        if (!prose.trim()) throw new ApiCallError("[API] The model returned an empty response → retry the job, or pick a different model.");

        // Strip leaked control tokens ("<|channel>thought <channel|>") BEFORE
        // any language detection or quality check, otherwise the token soup
        // corrupts the language sample and hides the real problem.
        const deTokened = stripModelTokens(prose);
        if (!deTokened.trim()) {
          throw new ApiCallError("[API] The model returned only control tokens and no notes.");
        }

        const isWrongLanguage = (text: string): { wrong: boolean; lang: string } => {
          if (!targetDetectable || targetBase === "und") return { wrong: false, lang: "und" };
          // Headings are where untranslated source-script text usually survives,
          // so include them in the sample and scan the whole document for
          // foreign-script residue instead of only the first 800 characters.
          const clean = stripModelTokens(text);
          const sample = `${headingSample(clean)} ${clean}`.slice(0, 4000);
          const g = detectLanguageWithConfidence(sample);
          let wrong = normalizeLang(g.lang) !== targetBase && g.confidence >= 0.45;
          if (!wrong && LATIN_TARGET_LANGS.has(targetBase) && foreignScriptCount(clean) >= 3) {
            wrong = true;
          }
          return { wrong, lang: g.lang };
        };

        let finalProse = deTokened;
        let { wrong: languageMismatch, lang: detectedLang } = isWrongLanguage(deTokened);
        let translationRetried = false;
        let extraCalls = 0;
        let retryInputTokens = 0;
        let retryOutputTokens = 0;
        let retryCostUsd = 0;

        if (languageMismatch && options.enforceTranslation !== false) {
          // Send a COMPACT, self-contained translation request. Appending the
          // excerpt to the original messages re-sends the whole ~12k masterpack
          // and blows the 14k cap, which is why translation was being skipped
          // and the notes shipped in the wrong language.
          const excerpt = deTokened.slice(0, 7000);
          const instruction =
            `Translate the following study notes into ${targetLabel}. ` +
            `Translate every sentence and every heading. Do not transliterate, do not summarise, ` +
            `do not add commentary, and do not leave source-script words. Keep the Markdown structure and timestamps exactly. ` +
            `Output only the translated Markdown.\n\n` +
            excerpt;
          const retryTokens = countTokens(instruction);
          if (retryTokens > MAX_INPUT_TOKENS_PER_CALL) {
            options.onLog?.(
              `[API] Output looks like "${detectedLang}" but the target is "${targetLabel}"; even a compact translation request needs ~${retryTokens} tokens (over the ${MAX_INPUT_TOKENS_PER_CALL} cap), so it was skipped.`,
            );
          } else {
            options.onLog?.(
              `[API] Output looks like "${detectedLang}" but the target is "${targetLabel}" — re-asking the model to translate.`,
            );
            try {
              const retried = await complete(
                llm,
                [
                  {
                    role: "system" as const,
                    content: `You translate study notes into ${targetLabel}. Output only the translated Markdown.`,
                  },
                  { role: "user" as const, content: instruction },
                ],
                { temperature: 0.1, maxTokens },
              );
              extraCalls = 1;
              translationRetried = true;
              retryInputTokens = retryTokens;
              retryOutputTokens = outputTokens;
              retryCostUsd = estimateCost(retryInputTokens, retryOutputTokens);
              const retriedClean = stripModelTokens(retried);
              if (retriedClean.trim()) {
                finalProse = retriedClean;
                const second = isWrongLanguage(retriedClean);
                languageMismatch = second.wrong;
                detectedLang = second.lang;
              }
            } catch (retryError) {
              options.onLog?.(
                `[API] Translation retry failed (${retryError instanceof Error ? retryError.message.slice(0, 120) : "error"}); keeping the first answer.`,
              );
            }
          }
        }

        if (languageMismatch) {
          // If it is STILL the wrong language after a retry, this output is not
          // usable. Fail the attempt so a different model is tried, and
          // ultimately fall back to clean local notes instead of shipping
          // untranslated text.
          throw new ApiCallError(
            `[API] Output is in "${detectedLang}" but the target is "${targetLabel}" and translation did not fix it.`,
          );
        }

        const totalCostUsd = costUsd + retryCostUsd;
        const totalOutputTokens = outputTokens + retryOutputTokens;
        const cleanedProse = cleanProseMarkdown(finalProse);
        const quality = assessProse(cleanedProse, {
          targetIsLatin: LATIN_TARGET_LANGS.has(targetBase),
          raw: finalProse,
        });
        if (!quality.ok) {
          // Unusable output (control tokens, echoed masterpack, no readable
          // text). Treat it as a failed attempt so the caller can move to the
          // next model, and ultimately fall back to the clean local notes.
          throw new ApiCallError(
            `[API] The model returned unusable output: ${quality.reason ?? "unknown"}.`,
          );
        }

        const result: FormatResult = {
          prose: cleanedProse,
          tokens: requestTokens,
          model: llm.model ?? "default",
          provider: llm.provider,
          preflight,
          attempts,
          outputTokens,
          costUsd: totalCostUsd,
          apiCalls: 1 + extraCalls,
          detectedLang,
          languageMismatch,
          translationRetried,
          overBudget,
        };
        recordCost({
          at: new Date().toISOString(),
          videoId: masterpack.videoId,
          depth,
          inputTokens: requestTokens + retryInputTokens,
          outputTokens: totalOutputTokens,
          costUsd: totalCostUsd,
          provider: llm.provider,
          model: llm.model ?? "default",
        });
        return result;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        lastError = message;
        const canRetry = attempt < retries && RETRYABLE.test(message);
        if (!canRetry) break;
        const waitMs = 2000 * Math.pow(2, attempt);
        options.onRetry?.(attempt + 1, waitMs, message.slice(0, 120));
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  }

  throw new ApiCallError(
    `[API] Formatting failed on every provider (${lastError.slice(0, 160)}) → check your API key, model name and network, then re-run with --resume.`,
  );
}

export interface ReviewChunkOptions {
  config: Config;
  /** The markdown part to review. */
  text: string;
  videoId: string;
  chunkIndex: number;
  title: string;
  targetLang: string;
  depth: string;
  /** Web evidence (Wikipedia/DuckDuckGo snippets) to verify facts against. */
  evidence?: string;
  retries?: number;
  onRetry?: (attempt: number, waitMs: number, reason: string) => void;
  onLog?: (message: string) => void;
}

export interface ReviewChunkResult {
  text: string;
  tokens: number;
  outputTokens: number;
  costUsd: number;
  apiCalls: number;
  model: string;
  provider: string;
}

/**
 * Runs one review chunk through the model. Kept separate from
 * formatMasterpack so the review stage has its own call accounting and cap.
 */
export async function reviewChunk(options: ReviewChunkOptions): Promise<ReviewChunkResult> {
  const { config, text, targetLang, depth, title } = options;

  const system = [
    REVIEW_PROMPT,
    `DOCUMENT LANGUAGE: keep the notes in ${targetLang}. Do not translate them.`,
    `DEPTH: ${depth}. Do not expand the document beyond this depth except for exam tips.`,
    `DOCUMENT TITLE: ${title}`,
    options.evidence?.trim()
      ? `EVIDENCE (live web search — use to confirm or correct facts; if it contradicts a bullet, fix the bullet; if a fact stays unconfirmed, append " [verify]"):\n${options.evidence.trim()}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const systemTokens = countTokens(system);
  const textTokens = countTokens(text);
  const requestTokens = systemTokens + textTokens;
  if (requestTokens > MAX_INPUT_TOKENS_PER_CALL) {
    throw new TokenBudgetError(
      `[REVIEW] Review part exceeds the token budget: ${requestTokens} tokens > ${MAX_INPUT_TOKENS_PER_CALL}. ` +
        `This means review chunking failed.`,
      {
        tokens: textTokens,
        warnAt: MAX_INPUT_TOKENS_PER_CALL,
        failAt: MAX_INPUT_TOKENS_PER_CALL,
        warned: true,
        blocked: true,
        message: `Review part is ${requestTokens} tokens.`,
      },
    );
  }

  const { chain, skipped } = candidateChain(config);
  if (!chain.length) {
    throw new ApiCallError("[API] No cloud API key available for the review pass.");
  }
  if (skipped.length) {
    options.onLog?.(`[REVIEW] Provider fallback skipped (no key): ${skipped.join(", ")}`);
  }

  const messages = [
    { role: "system" as const, content: system },
    { role: "user" as const, content: text },
  ];
  const maxTokens = Math.min(8000, Math.max(1500, Math.round(textTokens * 1.1)));
  const retries = options.retries ?? 2;
  const outputTokens = maxTokens;
  const costUsd = estimateCost(requestTokens, outputTokens);

  registerApiCall(`${options.videoId}:review:${options.chunkIndex}`);

  let lastError = "";
  for (let ci = 0; ci < chain.length; ci++) {
    const llm = chain[ci];
    if (ci > 0) {
      options.onLog?.(
        `[REVIEW] Primary provider failed (${lastError.slice(0, 120)}); falling back to ${llm.provider}.`,
      );
    }
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        const prose = await complete(llm, messages, { temperature: 0.15, maxTokens });
        if (!prose.trim()) throw new ApiCallError("[REVIEW] The model returned an empty response.");

        const cleaned = stripModelTokens(prose);
        const quality = assessProse(cleaned, { targetIsLatin: true, raw: prose });
        if (!quality.ok) {
          throw new ApiCallError(
            `[REVIEW] The model returned unusable output: ${quality.reason ?? "unknown"}.`,
          );
        }

        recordCost({
          at: new Date().toISOString(),
          videoId: options.videoId,
          depth: `${depth}-review`,
          inputTokens: requestTokens,
          outputTokens,
          costUsd,
          provider: llm.provider,
          model: llm.model ?? "default",
        });

        return {
          text: cleaned,
          tokens: requestTokens,
          outputTokens,
          costUsd,
          apiCalls: 1,
          model: llm.model ?? "default",
          provider: llm.provider,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        lastError = message;
        const canRetry = attempt < retries && RETRYABLE.test(message);
        if (!canRetry) break;
        const waitMs = 2000 * Math.pow(2, attempt);
        options.onRetry?.(attempt + 1, waitMs, message.slice(0, 120));
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  }

  throw new ApiCallError(`[REVIEW] Review failed on every provider (${lastError.slice(0, 160)}).`);
}
