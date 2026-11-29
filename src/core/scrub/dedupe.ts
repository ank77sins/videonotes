import type { Block } from "../types";

function tokens(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2);
  return new Set(words);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let intersection = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) if (large.has(token)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

export function dedupeBlocks(blocks: Block[], threshold = 0.85, window = 8): { blocks: Block[]; removed: number } {
  const out: Block[] = [];
  const recent: Set<string>[] = [];
  const seen = new Set<string>();
  let removed = 0;

  for (const block of blocks) {
    const key = block.text.toLowerCase().replace(/\s+/g, " ").trim();
    if (!key) continue;

    if (seen.has(key)) {
      removed++;
      continue;
    }

    const set = tokens(block.text);
    if (set.size >= 6 && recent.some((previous) => jaccard(set, previous) > threshold)) {
      removed++;
      continue;
    }

    seen.add(key);
    recent.push(set);
    if (recent.length > window) recent.shift();
    out.push(block);
  }

  return { blocks: out, removed };
}
