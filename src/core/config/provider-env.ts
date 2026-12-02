import type { Config } from "./defaults";

export type ApiProvider = Config["apiProvider"];

export const PROVIDER_ENV_KEYS: Partial<Record<ApiProvider, string[]>> = {
  inferbase: ["INFERBASE_API_KEY"],
  custom: ["CUSTOM_API_KEY"],
  groq: ["GROQ_API_KEY"],
  openrouter: ["OPENROUTER_API_KEY"],
  nvidia: ["NVIDIA_API_KEY"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
  freellmapi: ["FREELLMAPI_API_KEY"],
};

export function envKeyForProvider(
  provider: ApiProvider,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  for (const name of PROVIDER_ENV_KEYS[provider] ?? []) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}
