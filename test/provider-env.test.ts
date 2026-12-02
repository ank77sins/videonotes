import { describe, expect, test } from "bun:test";
import { envKeyForProvider, PROVIDER_ENV_KEYS } from "../src/core/config/provider-env";

describe("provider env keys", () => {
  test("nvidia resolves NVIDIA_API_KEY", () => {
    expect(envKeyForProvider("nvidia", { NVIDIA_API_KEY: "nv-123" })).toBe("nv-123");
  });

  test("groq resolves GROQ_API_KEY", () => {
    expect(envKeyForProvider("groq", { GROQ_API_KEY: "gsk-1" })).toBe("gsk-1");
  });

  test("openrouter resolves OPENROUTER_API_KEY", () => {
    expect(envKeyForProvider("openrouter", { OPENROUTER_API_KEY: "sk-or-1" })).toBe("sk-or-1");
  });

  test("gemini falls back from GEMINI_API_KEY to GOOGLE_API_KEY", () => {
    expect(envKeyForProvider("gemini", { GOOGLE_API_KEY: "goog-1" })).toBe("goog-1");
    expect(envKeyForProvider("gemini", { GEMINI_API_KEY: "gem-1", GOOGLE_API_KEY: "goog-1" })).toBe("gem-1");
  });

  test("freellmapi resolves FREELLMAPI_API_KEY", () => {
    expect(envKeyForProvider("freellmapi", { FREELLMAPI_API_KEY: "free-1" })).toBe("free-1");
  });

  test("missing keys resolve to undefined", () => {
    expect(envKeyForProvider("nvidia", {})).toBeUndefined();
    expect(envKeyForProvider("none", { NVIDIA_API_KEY: "x" })).toBeUndefined();
  });

  test("blank values are ignored", () => {
    expect(envKeyForProvider("nvidia", { NVIDIA_API_KEY: "   " })).toBeUndefined();
  });

  test("every cloud provider has at least one env key mapped", () => {
    for (const provider of ["inferbase", "groq", "openrouter", "nvidia", "gemini", "freellmapi"] as const) {
      expect(PROVIDER_ENV_KEYS[provider]?.length ?? 0).toBeGreaterThan(0);
    }
  });
});
