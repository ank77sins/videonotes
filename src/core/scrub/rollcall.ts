import type { Block } from "../types";

/**
 * Drops classroom roll-call and attendance chatter. In live-class recordings the
 * teacher reads out names with roll numbers ("Sharma ji, Jyoti, Nikhil, 13,
 * Ishan Dubey 13, Saurav 12") and this noise otherwise becomes a "topic" in the
 * notes. A block is treated as roll-call when a large share of its tokens are
 * short standalone numbers and it carries no study vocabulary.
 */

const STUDY_WORDS =
  /\b(?:act|article|section|battle|dynasty|empire|sultanate|kingdom|built|founded|introduced|defeated|ruled|established|constructed|revenue|tax|policy|reform|treaty|invasion|administration|architecture|temple|mosque|fort|monument|title|post|governor|court|system|law|movement|constitution|parliament|president|minister|question|answer|option|exam|chapter)\b/i;

function tokenStats(text: string): { total: number; shortNumbers: number } {
  // Split on whitespace first so Devanagari combining marks (\p{M}) do not
  // fragment words, then trim surrounding punctuation from each token.
  const tokens = text
    .split(/\s+/)
    .map((token) => token.replace(/^[^\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]+$/gu, ""))
    .filter(Boolean);
  const shortNumbers = tokens.filter((token) => /^\d{1,2}$/.test(token)).length;
  return { total: tokens.length, shortNumbers };
}

export function isRollCallBlock(block: Block): boolean {
  const { total, shortNumbers } = tokenStats(block.text);
  if (total < 6) return false;
  // Roll-call is short and number-dense.
  if (shortNumbers >= 4 && shortNumbers / total >= 0.12) return true;
  // A long stretch of names with numbers and no study vocabulary at all.
  if (shortNumbers >= 3 && total <= 40 && !STUDY_WORDS.test(block.text)) {
    const words = block.text.split(/\s+/).filter(Boolean).length;
    if (words > 0 && shortNumbers / words >= 0.1) return true;
  }
  return false;
}

export function dropRollCall(blocks: Block[]): { blocks: Block[]; removed: number } {
  const kept: Block[] = [];
  let removed = 0;
  for (const block of blocks) {
    if (isRollCallBlock(block)) {
      removed++;
      continue;
    }
    kept.push(block);
  }
  return { blocks: kept, removed };
}
