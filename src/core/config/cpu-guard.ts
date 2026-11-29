import os from "node:os";
import { execFile } from "node:child_process";
import type { Config } from "./defaults";

export function resolveThreads(config: Config): number {
  const cores = os.cpus()?.length ?? 1;
  const auto = Math.max(1, cores - 1);
  if (config.maxThreads && config.maxThreads > 0) {
    return Math.min(config.maxThreads, Math.max(1, cores - 1));
  }
  return auto;
}

export function freeMemoryMB(): number {
  return Math.round(os.freemem() / (1024 * 1024));
}

export function canLoadLocalLLM(config: Config): { ok: boolean; reason?: string } {
  if (!config.enableLocalLLM) {
    return { ok: false, reason: "Local LLM disabled in config." };
  }
  const free = freeMemoryMB();
  if (free < 2048) {
    return { ok: false, reason: `Only ${free} MB RAM free; need 2 GB for the local model.` };
  }
  if (config.maxMemoryMB < 2048) {
    return {
      ok: false,
      reason: `maxMemoryMB is ${config.maxMemoryMB}; the local model needs at least 2048.`,
    };
  }
  return { ok: true };
}

export function isOnBattery(): Promise<boolean> {
  return new Promise((resolve) => {
    const platform = process.platform;
    if (platform === "win32") {
      execFile(
        "wmic",
        ["path", "Win32_Battery", "get", "BatteryStatus"],
        { timeout: 4000 },
        (err, stdout) => {
          if (err || !stdout) return resolve(false);
          const match = stdout.match(/\b(\d+)\b/);
          if (!match) return resolve(false);
          const status = Number(match[1]);
          resolve(status !== 2 && status !== 6 && status !== 7 && status !== 8 && status !== 9);
        },
      );
      return;
    }
    if (platform === "darwin") {
      execFile("pmset", ["-g", "batt"], { timeout: 4000 }, (err, stdout) => {
        if (err || !stdout) return resolve(false);
        resolve(/Battery Power/i.test(stdout));
      });
      return;
    }
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const fs = require("node:fs") as typeof import("node:fs");
      const status = fs.readFileSync("/sys/class/power_supply/AC/online", "utf8").trim();
      resolve(status === "0");
    } catch {
      resolve(false);
    }
  });
}

export async function shouldPauseForBattery(config: Config): Promise<boolean> {
  if (!config.pauseOnBattery) return false;
  return isOnBattery();
}

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
