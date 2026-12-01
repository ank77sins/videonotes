export const FREELMAPI_CONFIG = {
  name: "freellmapi",
  baseUrl: process.env.FREELLMAPI_BASE_URL || "https://api.freellmapi.com/v1",
  apiKeyEnv: "FREELLMAPI_API_KEY",
  model: process.env.FREELLMAPI_MODEL || "default",
  maxInputTokens: 14000,
  supportsStreaming: false,
};

export function freeLlmApiKey(): string | undefined {
  return process.env[FREELMAPI_CONFIG.apiKeyEnv]?.trim() || undefined;
}
