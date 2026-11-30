export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;

  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[b.length];
}

import { isAmbiguous } from "./stoplist";

export function sameEntity(a: string, b: string): boolean {
  const left = a.trim().toLowerCase();
  const right = b.trim().toLowerCase();
  if (!left || !right) return false;
  if (left === right) return true;

  // Ambiguous entities (person vs battle/place/thing, e.g. "Hastings") must
  // only merge on an exact match. Substring/Levenshtein merging here would
  // collapse "Warren Hastings" and "Battle of Hastings" into one subtopic.
  if (isAmbiguous(left) || isAmbiguous(right)) return false;

  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;

  if (shorter.length >= 4 && longer.includes(shorter)) {
    const boundaryStart = longer.startsWith(shorter) || longer.includes(` ${shorter}`);
    const boundaryEnd = longer.endsWith(shorter) || longer.includes(`${shorter} `);
    if (boundaryStart && boundaryEnd) return true;
  }

  const distance = levenshtein(left, right);
  const tolerance = shorter.length <= 8 ? 2 : 3;
  return distance <= tolerance && distance / longer.length < 0.34;
}

export interface EntityGroup {
  canonical: string;
  variants: string[];
}

export function resolveEntities(terms: string[], maxTerms = 400): EntityGroup[] {
  const unique = [...new Set(terms.map((term) => term.trim().toLowerCase()).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
    .slice(0, maxTerms);

  const groups: EntityGroup[] = [];

  for (const term of unique) {
    const existing = groups.find((group) => sameEntity(group.canonical, term));
    if (existing) {
      if (!existing.variants.includes(term)) existing.variants.push(term);
      continue;
    }
    groups.push({ canonical: term, variants: [term] });
  }

  return groups;
}

export function canonicalMap(groups: EntityGroup[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const group of groups) {
    for (const variant of group.variants) map.set(variant, group.canonical);
  }
  return map;
}
