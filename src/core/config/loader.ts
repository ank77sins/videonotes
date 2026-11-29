import fs from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG, type Config } from "./defaults";
import { configPath, HOME_DIR, expandHome } from "./paths";

export function ensureHome(): void {
  for (const dir of [HOME_DIR, path.join(HOME_DIR, "cache"), path.join(HOME_DIR, "models"), path.join(HOME_DIR, "jobs")]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  ensureHome();
  let stored: Partial<Config> = {};
  const file = configPath();
  if (fs.existsSync(file)) {
    try {
      stored = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Config>;
    } catch {
      // corrupt config: fall back to defaults, do not overwrite the user's file
    }
  }

  const merged: Config = { ...DEFAULT_CONFIG, ...stored, ...overrides };
  merged.cacheDir = expandHome(merged.cacheDir);
  merged.modelsDir = expandHome(merged.modelsDir);
  if (merged.maxThreads !== null) {
    merged.maxThreads = Math.max(1, Math.floor(merged.maxThreads));
  }
  return merged;
}

export function writeDefaultConfig(): string {
  ensureHome();
  const file = configPath();
  if (!fs.existsSync(file)) {
    fs.writeFileSync(file, `${JSON.stringify(DEFAULT_CONFIG, null, 2)}\n`, "utf8");
  }
  return file;
}
