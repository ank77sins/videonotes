import os from "node:os";
import path from "node:path";

export const HOME_DIR = path.join(os.homedir(), ".videonotes");

export function cacheDir(): string {
  return path.join(HOME_DIR, "cache");
}

export function modelsDir(): string {
  return path.join(HOME_DIR, "models");
}

export function jobsDir(): string {
  return path.join(HOME_DIR, "jobs");
}

export function thumbsDir(): string {
  return path.join(cacheDir(), "thumbs");
}

export function configPath(): string {
  return path.join(HOME_DIR, "config.json");
}

export function expandHome(input: string): string {
  if (input.startsWith("~")) return path.join(os.homedir(), input.slice(1));
  return input;
}
