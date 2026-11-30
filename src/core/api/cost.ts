import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { HOME_DIR } from "../config/paths";

export const PRICING = {
  inputPerMillion: 0.2,
  outputPerMillion: 0.6,
};

export interface CostEntry {
  at: string;
  videoId: string;
  depth: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  provider: string;
  model: string;
}

export function costsPath(): string {
  return join(HOME_DIR, "costs.json");
}

export function estimateCost(inputTokens: number, outputTokens: number): number {
  return (
    (inputTokens / 1_000_000) * PRICING.inputPerMillion +
    (outputTokens / 1_000_000) * PRICING.outputPerMillion
  );
}

export function formatUsd(value: number): string {
  if (value < 0.01) return `$${value.toFixed(5)}`;
  return `$${value.toFixed(4)}`;
}

export function readCosts(): CostEntry[] {
  const file = costsPath();
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return Array.isArray(parsed) ? (parsed as CostEntry[]) : [];
  } catch {
    return [];
  }
}

export function recordCost(entry: CostEntry): void {
  const file = costsPath();
  try {
    mkdirSync(dirname(file), { recursive: true });
    const existing = readCosts();
    existing.push(entry);
    writeFileSync(file, `${JSON.stringify(existing, null, 2)}\n`, "utf8");
  } catch {
    // cost logging is best-effort; never fail a job because of it
  }
}

export function summarizeCosts(entries = readCosts()): string {
  if (!entries.length) {
    return "No API calls recorded yet. Run a job without --dry-run first.";
  }
  const total = entries.reduce((sum, entry) => sum + entry.costUsd, 0);
  const tokens = entries.reduce((sum, entry) => sum + entry.inputTokens, 0);
  const lines = [
    `Recorded API calls: ${entries.length}`,
    `Total input tokens: ${tokens.toLocaleString()}`,
    `Total estimated cost: ${formatUsd(total)}`,
    `Average per job: ${formatUsd(total / entries.length)}`,
    "",
    "Recent jobs:",
    ...entries
      .slice(-10)
      .reverse()
      .map(
        (entry) =>
          `  ${entry.at.slice(0, 10)}  ${entry.videoId}  ${entry.depth.padEnd(8)}  ${entry.inputTokens.toLocaleString().padStart(8)} tok  ${formatUsd(entry.costUsd)}`,
      ),
  ];
  return lines.join("\n");
}
