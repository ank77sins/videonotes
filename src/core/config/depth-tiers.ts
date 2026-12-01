import type { Depth } from "../types";

export interface DepthTier {
  name: Depth;
  description: string;
  keepRatio: number;
  targetPages: string;
  apiTokenBudget: number;
  enrichmentPasses: number;
  estimatedMinutesPerHour: string;
  estimatedCostPerHour: string;
}

export const DEPTH_TIERS: Record<Depth, DepthTier> = {
  cheatsheet: {
    name: "cheatsheet",
    description: "1-page fact sheet. Formulas, dates, names only. No prose.",
    keepRatio: 0.1,
    targetPages: "1 page",
    apiTokenBudget: 1000,
    enrichmentPasses: 2,
    estimatedMinutesPerHour: "~2 min/hr",
    estimatedCostPerHour: "$0.001/hr",
  },
  brief: {
    name: "brief",
    description: "Quick revision. Key points, no elaboration.",
    keepRatio: 0.25,
    targetPages: "1-2 pages",
    apiTokenBudget: 1500,
    enrichmentPasses: 1,
    estimatedMinutesPerHour: "~3 min/hr",
    estimatedCostPerHour: "$0.002/hr",
  },
  standard: {
    name: "standard",
    description: "Study notes. Chapters, subtopics, examples.",
    keepRatio: 0.45,
    targetPages: "3-6 pages",
    apiTokenBudget: 4000,
    enrichmentPasses: 2,
    estimatedMinutesPerHour: "~5 min/hr",
    estimatedCostPerHour: "$0.004/hr",
  },
  deep: {
    name: "deep",
    description: "Complete. Every concept explained.",
    keepRatio: 0.7,
    targetPages: "8-15 pages",
    apiTokenBudget: 8000,
    enrichmentPasses: 3,
    estimatedMinutesPerHour: "~8 min/hr",
    estimatedCostPerHour: "$0.010/hr",
  },
  exhaustive: {
    name: "exhaustive",
    description: "Near-transcript. For intensive exam prep.",
    keepRatio: 0.9,
    targetPages: "20+ pages",
    apiTokenBudget: 12000,
    enrichmentPasses: 3,
    estimatedMinutesPerHour: "~12 min/hr",
    estimatedCostPerHour: "$0.015/hr",
  },
};

export const DEPTH_ORDER: Depth[] = ["cheatsheet", "brief", "standard", "deep", "exhaustive"];

export function getDepthTier(depth: Depth): DepthTier {
  return DEPTH_TIERS[depth] ?? DEPTH_TIERS.standard;
}

export function enrichmentPassesFor(depth: Depth, override?: number | null): number {
  const base = getDepthTier(depth).enrichmentPasses;
  if (typeof override === "number" && Number.isFinite(override) && override >= 0) {
    return Math.min(3, Math.max(0, Math.floor(override)));
  }
  return Math.min(3, base);
}

export function formatDepthTable(depth: Depth, durationSeconds: number): string {
  const tier = getDepthTier(depth);
  const hours = durationSeconds > 0 ? durationSeconds / 3600 : 0;
  const lines = [
    `Depth: ${tier.name} (${tier.description})`,
    `  Keep ratio:        ${Math.round(tier.keepRatio * 100)}% of transcript`,
    `  Target pages:      ${tier.targetPages}`,
    `  API budget:        ${tier.apiTokenBudget.toLocaleString()} tokens per chunk`,
    `  Enrichment passes: ${tier.enrichmentPasses} local pass${tier.enrichmentPasses === 1 ? "" : "es"}`,
  ];
  if (hours > 0) {
    const minutesPerHour = Number((tier.estimatedMinutesPerHour.match(/\d+/) ?? ["0"])[0]);
    const costPerHour = Number((tier.estimatedCostPerHour.match(/[\d.]+/) ?? ["0"])[0]);
    lines.push(`  For a ${hours.toFixed(1)}-hour video:`);
    lines.push(`    Estimated local time: ~${Math.round(minutesPerHour * hours)} min`);
    lines.push(`    Estimated API cost:   ~$${(costPerHour * hours).toFixed(3)}`);
  }
  return lines.join("\n");
}
