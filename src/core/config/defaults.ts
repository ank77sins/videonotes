import type { Depth } from "../types";
import { cacheDir, modelsDir } from "./paths";

export interface Config {
  maxThreads: number | null;
  batchSize: number;
  batchPauseMs: number;
  enableLocalLLM: boolean;
  localModel: string;
  defaultDepth: Depth;
  defaultTargetLang: string;
  apiKey: string | null;
  apiProvider: "inferbase" | "custom" | "groq" | "openrouter" | "nvidia" | "gemini" | "freellmapi" | "none";
  apiBaseUrl: string | null;
  apiModel: string | null;
  apiFallbackModels: string[];
  providerFallback: string[];
  sourceLangFallback: string;
  enrichmentPasses: number | null;
  cacheDir: string;
  modelsDir: string;
  pauseOnBattery: boolean;
  maxMemoryMB: number;
  maxVideoMinutes: number;
  chunkMinutes: number;
  maxChunks: number;
  chunkPauseMs: number;
}

export const DEFAULT_CONFIG: Config = {
  maxThreads: null,
  batchSize: 32,
  batchPauseMs: 10,
  enableLocalLLM: true,
  localModel: "qwen2-1.5b-instruct-q4_k_m",
  defaultDepth: "standard",
  defaultTargetLang: "en",
  apiKey: null,
  apiProvider: "inferbase",
  apiBaseUrl: "https://api.inferbase.ai/v1",
  apiModel: null,
  apiFallbackModels: [],
  providerFallback: ["freellmapi", "inferbase", "local-only"],
  sourceLangFallback: "en",
  enrichmentPasses: null,
  cacheDir: cacheDir(),
  modelsDir: modelsDir(),
  pauseOnBattery: false,
  maxMemoryMB: 2048,
  maxVideoMinutes: 180,
  chunkMinutes: 90,
  maxChunks: 60,
  chunkPauseMs: 1500,
};
