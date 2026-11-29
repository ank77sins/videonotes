import type { Block } from "../types";

const STOPWORDS = new Set(
  `a an the and or but if then than that this these those of in on at to for from by with as is are was were be been being it its i you he she they we them our your his her their not no so do does did have has had can could would should will just about into over after before more most some such only own same very too also up down out off again further once here there when where why how all any both each few other which who whom what while during between among through against because since until although though however therefore thus hence moreover furthermore also then both either whether within without across around under above about every each another much many lot bit thing things people person time times part parts way ways going said say says know thinks think want wants need needs make makes made get gets got come comes went look looks looking see seen show shows showing tell tells give gives take takes use uses using find finds keep keeps let lets put puts mean means work works try tries ask asks seem seems feel feels leave leaves call calls`.split(
    /\s+/,
  ),
);

export interface BlockEntities {
  blockIdx: number;
  entities: string[];
}

function normalise(word: string): string {
  return word.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

function words(text: string): string[] {
  return text.split(/\s+/).map(normalise).filter(Boolean);
}

interface Candidate {
  term: string;
  freq: number;
  firstBlock: number;
  length: number;
}

export function extractEntities(blocks: Block[], topPerBlock = 6): BlockEntities[] {
  const blockTerms: string[][] = [];
  const freq = new Map<string, Candidate>();

  blocks.forEach((block, blockIdx) => {
    const tokens = words(block.text);
    const terms: string[] = [];

    for (let i = 0; i < tokens.length; i++) {
      if (STOPWORDS.has(tokens[i]) || tokens[i].length < 3) continue;
      for (let size = 1; size <= 3 && i + size <= tokens.length; size++) {
        const slice = tokens.slice(i, i + size);
        if (slice.some((word) => STOPWORDS.has(word) || word.length < 3)) break;
        const term = slice.join(" ");
        terms.push(term);

        const existing = freq.get(term);
        if (existing) {
          existing.freq++;
        } else {
          freq.set(term, { term, freq: 1, firstBlock: blockIdx, length: size });
        }
      }
    }

    blockTerms.push([...new Set(terms)]);
  });

  const scored = new Map<string, number>();
  for (const candidate of freq.values()) {
    if (candidate.freq < 2) continue;
    const lengthBonus = 1 + (candidate.length - 1) * 0.6;
    scored.set(candidate.term, candidate.freq * lengthBonus);
  }

  const results: BlockEntities[] = blockTerms.map((terms, blockIdx) => {
    const ranked = terms
      .filter((term) => scored.has(term))
      .sort((a, b) => (scored.get(b) ?? 0) - (scored.get(a) ?? 0));

    const picked: string[] = [];
    for (const term of ranked) {
      if (picked.length >= topPerBlock) break;
      if (picked.some((existing) => existing.includes(term) || term.includes(existing))) continue;
      picked.push(term);
    }
    return { blockIdx, entities: picked };
  });

  return results;
}

export function extractYears(text: string): string[] {
  return [...new Set(text.match(/\b(?:1[0-9]{3}|20[0-9]{2})\b/g) ?? [])];
}
