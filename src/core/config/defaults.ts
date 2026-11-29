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
  cacheDir: string;
  modelsDir: string;
  pauseOnBattery: boolean;
  maxMemoryMB: number;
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
  cacheDir: cacheDir(),
  modelsDir: modelsDir(),
  pauseOnBattery: false,
  maxMemoryMB: 2048,
};
