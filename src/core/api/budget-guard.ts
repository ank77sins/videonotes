export type BudgetProvider =
  | "inferbase"
  | "nvidia"
  | "groq"
  | "gemini"
  | "openrouter"
  | "freellmapi"
  | "custom";

export interface BudgetCheck {
  totalCalls: number;
  provider: BudgetProvider;
  dailyLimit: number | null;
  safe: boolean;
  warning?: string;
}

const KNOWN_PROVIDERS: readonly BudgetProvider[] = [
  "inferbase",
  "nvidia",
  "groq",
  "gemini",
  "openrouter",
  "freellmapi",
  "custom",
];

function normaliseProvider(provider: string): BudgetProvider {
  const key = provider.toLowerCase();
  return (KNOWN_PROVIDERS as readonly string[]).includes(key)
    ? (key as BudgetProvider)
    : "custom";
}

export function checkApiBudget(totalCalls: number, provider: string): BudgetCheck {
  const limits: Record<BudgetProvider, number | null> = {
    inferbase: 100,
    nvidia: null,
    groq: null,
    gemini: null,
    openrouter: null,
    freellmapi: null,
    custom: null,
  };

  const normalised = normaliseProvider(provider);
  const dailyLimit = limits[normalised];

  if (dailyLimit === null) {
    return { totalCalls, provider: normalised, dailyLimit, safe: true };
  }

  const safe = totalCalls <= dailyLimit;
  return {
    totalCalls,
    provider: normalised,
    dailyLimit,
    safe,
    warning: safe
      ? undefined
      : `This job will make ${totalCalls} API calls, but ${normalised} allows ${dailyLimit}/day on the current plan. Reduce --chunk-minutes or --max-chunks, or use a provider with no daily cap.`,
  };
}
