import type { Fidelity, TranscriptSegment } from "../types";
import { formatTimestamp } from "../youtube/url";

export type { Fidelity };

export interface FidelityProfile {
  label: string;
  hint: string;
  maxTopics: number;
  pointsPerTopic: number;
  factsPerTopic: number;
  takeaways: number;
  digestChars: number;
}

export const FIDELITY: Record<Fidelity, FidelityProfile> = {
  turbo: {
    label: "Turbo",
    hint: "Fastest and cheapest. One API call. Best for very long videos and free API tiers.",
    maxTopics: 20,
    pointsPerTopic: 5,
    factsPerTopic: 6,
    takeaways: 5,
    digestChars: 45_000,
  },
  balanced: {
    label: "Balanced",
    hint: "Default. Keeps most detail while staying safe on free tiers.",
    maxTopics: 45,
    pointsPerTopic: 8,
    factsPerTopic: 10,
    takeaways: 6,
    digestChars: 120_000,
  },
  max: {
    label: "Max detail",
    hint: "Most faithful. Uses more tokens and time, still a fraction of the raw transcript.",
    maxTopics: 90,
    pointsPerTopic: 12,
    factsPerTopic: 14,
    takeaways: 8,
    digestChars: 260_000,
  },
};

export function isFidelity(value: unknown): value is Fidelity {
  return value === "turbo" || value === "balanced" || value === "max";
}

const STOPWORDS = new Set(
  `a an the and or but if then than that this these those of in on at to for from by with as is are was were be been being it its it's i you he she they we them our your his her their not no so do does did have has had can could would should will just about into over after before more most some such only own same very too also up down out off again further once here there when where why how all any both each few other example examples number numbers point points value values time times thing things stuff video videos part parts lot bit way people going said say know mean right okay actually basically sort kind percent percentage`.split(
    /\s+/,
  ),
);

const FILLER_PATTERNS: RegExp[] = [
  /\b(?:um+|uh+|erm+|ah+|hmm+|mhm+|eh)\b/gi,
  /\byou know(?: what i mean)?\b/gi,
  /\bi mean\b/gi,
  /\bsort of\b/gi,
  /\bkind of\b/gi,
  /\bbasically\b/gi,
  /\bliterally\b/gi,
  /\bright\?/gi,
];

const SPONSOR_PATTERNS: RegExp[] = [
  /\b(?:like|smash|hit)(?: and)?(?: that)? (?:like|subscribe)\b/i,
  /\bsubscribe (?:to|for)\b/i,
  /\b(?:sponsor|sponsored|sponsorship)\b/i,
  /\bbrought to you by\b/i,
  /\bpromo code\b/i,
  /\bdiscount code\b/i,
  /\bpatreon\b/i,
  /\blink in the description\b/i,
  /\bcheck out (?:my|our) (?:course|channel|website|patreon)\b/i,
  /\bthis (?:video|episode) is (?:sponsored|brought)\b/i,
];

const NOISE_TAGS: RegExp[] = [
  /\[(?:music|applause|laughter|silence|inaudible|foreign)\]/gi,
  /\((?:music|applause|laughter|inaudible)\)/gi,
  /\[(?:\d{1,2}:)?\d{1,2}:\d{2}\]/g,
  /\[\d{1,2}:\d{2}(?::\d{2})?\]/g,
];

const FACT_PATTERNS: { label: string; re: RegExp }[] = [
  { label: "url", re: /\bhttps?:\/\/[^\s)"']+/gi },
  { label: "url", re: /\bwww\.[^\s)"']+/gi },
  { label: "percent", re: /\b\d+(?:\.\d+)?\s?%/g },
  { label: "money", re: /(?:[$₹€£])\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:million|billion|trillion|thousand|k|lakh|crore))?/gi },
  { label: "year", re: /\b(?:1[0-9]{3}|20[0-9]{2})\b/g },
  { label: "date", re: /\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{4}\b/gi },
  { label: "ref", re: /\b(?:article|section|rule|clause|amendment|act)\s+\d+[a-z]?\b/gi },
  { label: "quantity", re: /\b\d+(?:\.\d+)?\s?(?:million|billion|trillion|thousand|kg|km|cm|mm|gb|mb|tb|hz|khz|mhz|ghz|ms|hours?|hrs?|minutes?|mins?|days?|weeks?|months?|years?)\b/gi },
  { label: "acronym", re: /\b[A-Z]{2,6}\b/g },
];

export interface CompressedTopic {
  start: number;
  end: number;
  heading: string;
  points: string[];
  keywords: string[];
  facts: string[];
}

export interface CompressedTranscript {
  topics: CompressedTopic[];
  takeaways: string[];
  facts: string[];
  stats: {
    segments: number;
    originalChars: number;
    cleanChars: number;
    digestChars: number;
    sentences: number;
    removedFiller: number;
    removedDuplicates: number;
    removedSponsor: number;
    topics: number;
    ms: number;
  };
}

interface Sentence {
  text: string;
  start: number;
  tokens: string[];
  set: Set<string>;
  score: number;
}

function normaliseKey(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function stripNoise(text: string): string {
  let out = text;
  for (const re of NOISE_TAGS) out = out.replace(re, " ");
  return out;
}

function stripFiller(text: string): { text: string; removed: number } {
  let removed = 0;
  let out = text;
  for (const re of FILLER_PATTERNS) {
    out = out.replace(re, () => {
      removed++;
      return " ";
    });
  }
  out = out
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[\s,.;:!?–-]+/, "")
    .trim();
  return { text: out, removed };
}

function isSponsor(text: string): boolean {
  return SPONSOR_PATTERNS.some((re) => re.test(text));
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w) && !/^\d+$/.test(w));
}

function splitIntoSentences(text: string): string[] {
  const cleaned = text.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];
  const parts = cleaned.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) ?? [cleaned];
  const out: string[] = [];
  for (const raw of parts) {
    const part = raw.trim();
    if (!part) continue;
    if (part.length <= 320) {
      out.push(part);
      continue;
    }
    const words = part.split(" ");
    let buf = "";
    for (const word of words) {
      if (buf.length + word.length + 1 > 220 && buf) {
        out.push(buf.trim());
        buf = "";
      }
      buf += `${buf ? " " : ""}${word}`;
    }
    if (buf.trim()) out.push(buf.trim());
  }
  return out.filter((s) => s.length >= 12);
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const token of small) if (large.has(token)) inter++;
  return inter / (a.size + b.size - inter);
}

function extractFacts(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const { label, re } of FACT_PATTERNS) {
    const matches = text.match(re);
    if (!matches) continue;
    for (const match of matches) {
      const value = match.trim();
      if (value.length < 2) continue;
      if (label === "acronym" && value.length < 2) continue;
      const key = value.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(value);
      if (out.length >= 80) return out;
    }
  }
  return out;
}

function titleCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function buildSentences(segments: TranscriptSegment[]): {
  sentences: Sentence[];
  acronyms: Set<string>;
  originalChars: number;
  cleanChars: number;
  removedFiller: number;
  removedDuplicates: number;
  removedSponsor: number;
} {
  const originalChars = segments.reduce((sum, s) => sum + s.text.length, 0);
  const acronyms = new Set<string>();
  const sentences: Sentence[] = [];
  const seen = new Set<string>();
  const recent: Set<string>[] = [];
  let cleanChars = 0;
  let removedFiller = 0;
  let removedDuplicates = 0;
  let removedSponsor = 0;

  for (const segment of segments) {
    const base = stripNoise(segment.text);
    if (!base.trim()) continue;
    const parts = splitIntoSentences(base);
    for (const part of parts) {
      if (isSponsor(part)) {
        removedSponsor++;
        continue;
      }
      const { text, removed } = stripFiller(part);
      removedFiller += removed;
      if (text.length < 12) continue;

      const key = normaliseKey(text);
      if (!key) continue;
      if (seen.has(key)) {
        removedDuplicates++;
        continue;
      }

      const tokens = tokenize(text);
      if (!tokens.length) continue;
      const numbers = text.match(/\b\d+(?:[.,]\d+)?\b/g) ?? [];
      const set = new Set([...tokens, ...numbers]);

      let nearDuplicate = false;
      for (const prev of recent) {
        if (jaccard(set, prev) > 0.85) {
          nearDuplicate = true;
          break;
        }
      }
      if (nearDuplicate) {
        removedDuplicates++;
        continue;
      }

      seen.add(key);
      recent.push(set);
      if (recent.length > 32) recent.shift();

      for (const word of text.match(/\b[A-Z]{2,6}\b/g) ?? []) acronyms.add(word.toLowerCase());

      cleanChars += text.length;
      sentences.push({ text, start: segment.start, tokens, set, score: 0 });
    }
  }

  return {
    sentences,
    acronyms,
    originalChars,
    cleanChars,
    removedFiller,
    removedDuplicates,
    removedSponsor,
  };
}

function scoreSentences(sentences: Sentence[]): Map<string, number> {
  const df = new Map<string, number>();
  for (const sentence of sentences) {
    for (const token of sentence.set) df.set(token, (df.get(token) ?? 0) + 1);
  }
  const total = Math.max(1, sentences.length);
  const idf = new Map<string, number>();
  for (const [token, count] of df) idf.set(token, Math.log(1 + total / (1 + count)));

  for (const sentence of sentences) {
    const counts = new Map<string, number>();
    for (const token of sentence.tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    let score = 0;
    for (const [token, count] of counts) {
      const weight = idf.get(token) ?? 0;
      score += weight * (count / sentence.tokens.length);
    }
    score *= Math.sqrt(Math.min(sentence.tokens.length, 40)) / 4;
    if (/\d/.test(sentence.text)) score *= 1.18;
    if (/%|[$₹€£]/.test(sentence.text)) score *= 1.12;
    if (/\b(?:because|therefore|result|means|important|key|reason|cause|effect|step)\b/i.test(sentence.text))
      score *= 1.1;
    sentence.score = score;
  }
  return idf;
}

interface Block {
  first: number;
  last: number;
  start: number;
  vec: Map<string, number>;
}

function buildBlocks(sentences: Sentence[], targetChars = 700): Block[] {
  const blocks: Block[] = [];
  let first = 0;
  let chars = 0;
  let vec = new Map<string, number>();

  const push = (last: number) => {
    if (last >= first) {
      blocks.push({ first, last, start: sentences[first]?.start ?? 0, vec });
    }
  };

  for (let i = 0; i < sentences.length; i++) {
    const sentence = sentences[i];
    chars += sentence.text.length;
    for (const token of sentence.tokens) vec.set(token, (vec.get(token) ?? 0) + 1);
    if (chars >= targetChars) {
      push(i);
      first = i + 1;
      chars = 0;
      vec = new Map();
    }
  }
  if (first < sentences.length) push(sentences.length - 1);
  return blocks;
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  if (!a.size || !b.size) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (const value of a.values()) na += value * value;
  for (const value of b.values()) nb += value * value;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const [token, value] of small) {
    const other = large.get(token);
    if (other) dot += value * other;
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function segmentTopics(blocks: Block[], sentences: Sentence[]): { first: number; last: number }[] {
  if (!blocks.length) return [];
  if (blocks.length < 3) return [{ first: 0, last: sentences.length - 1 }];

  const sims: number[] = [];
  for (let i = 0; i < blocks.length - 1; i++) sims.push(cosine(blocks[i].vec, blocks[i + 1].vec));

  const smooth = sims.map((value, i) => {
    const prev = sims[i - 1] ?? value;
    const next = sims[i + 1] ?? value;
    return (prev + value + next) / 3;
  });

  const mean = smooth.reduce((a, b) => a + b, 0) / Math.max(1, smooth.length);
  const variance = smooth.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, smooth.length);
  const threshold = Math.max(0.05, mean - Math.sqrt(variance) * 0.45);

  const boundaries: number[] = [];
  for (let i = 0; i < smooth.length; i++) {
    const value = smooth[i];
    if (value > threshold) continue;
    const left = smooth[i - 1] ?? Number.POSITIVE_INFINITY;
    const right = smooth[i + 1] ?? Number.POSITIVE_INFINITY;
    if (value <= left && value <= right) boundaries.push(i);
  }

  const groups: { first: number; last: number }[] = [];
  let startBlock = 0;
  for (const boundary of boundaries) {
    groups.push({ first: blocks[startBlock].first, last: blocks[boundary].last });
    startBlock = boundary + 1;
  }
  groups.push({ first: blocks[startBlock].first, last: sentences.length - 1 });

  return groups.filter((group) => group.last >= group.first);
}

function mergeSmallTopics(
  groups: { first: number; last: number }[],
  sentences: Sentence[],
  minSentences = 4,
): { first: number; last: number }[] {
  if (groups.length <= 1) return groups;
  const out: { first: number; last: number }[] = [];
  for (const group of groups) {
    const size = group.last - group.first + 1;
    if (out.length && size < minSentences) {
      out[out.length - 1].last = group.last;
    } else {
      out.push({ ...group });
    }
  }
  if (out.length > 1 && out[0].last - out[0].first + 1 < minSentences) {
    out[1].first = out[0].first;
    out.shift();
  }
  return out;
}

function capTopics(
  groups: { first: number; last: number }[],
  sentences: Sentence[],
  maxTopics: number,
): { first: number; last: number }[] {
  if (groups.length <= maxTopics) return groups;
  const out = groups.map((g) => ({ ...g }));
  while (out.length > maxTopics) {
    let bestIndex = 0;
    let bestSize = Number.POSITIVE_INFINITY;
    for (let i = 0; i < out.length - 1; i++) {
      const size = out[i].last - out[i].first + 1 + (out[i + 1].last - out[i + 1].first + 1);
      if (size < bestSize) {
        bestSize = size;
        bestIndex = i;
      }
    }
    out[bestIndex].last = out[bestIndex + 1].last;
    out.splice(bestIndex + 1, 1);
  }
  return out;
}

function topicKeywords(
  range: { first: number; last: number },
  sentences: Sentence[],
  idf: Map<string, number>,
  acronyms: Set<string>,
  limit: number,
): string[] {
  const tf = new Map<string, number>();
  for (let i = range.first; i <= range.last; i++) {
    for (const token of sentences[i].tokens) tf.set(token, (tf.get(token) ?? 0) + 1);
  }
  return [...tf.entries()]
    .map(([token, count]) => ({ token, score: count * (idf.get(token) ?? 1) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => (acronyms.has(entry.token) ? entry.token.toUpperCase() : titleCase(entry.token)));
}

function pickPoints(
  range: { first: number; last: number },
  sentences: Sentence[],
  limit: number,
): string[] {
  const picked: { index: number; text: string }[] = [];
  const seen = new Set<string>();
  for (let i = range.first; i <= range.last; i++) {
    const sentence = sentences[i];
    if (sentence.text.length < 40) continue;
    const key = normaliseKey(sentence.text);
    if (seen.has(key)) continue;
    picked.push({ index: i, text: sentence.text });
    seen.add(key);
  }
  return picked
    .sort((a, b) => sentences[b.index].score - sentences[a.index].score)
    .slice(0, limit)
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.text);
}

function dedupeFacts(facts: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const fact of facts) {
    const key = fact.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(fact);
  }
  return out;
}

export function compressTranscript(
  segments: TranscriptSegment[],
  options: { fidelity?: Fidelity } = {},
): CompressedTranscript {
  const started = Date.now();
  const profile = FIDELITY[options.fidelity ?? "balanced"];
  const {
    sentences,
    acronyms,
    originalChars,
    cleanChars,
    removedFiller,
    removedDuplicates,
    removedSponsor,
  } = buildSentences(segments);

  if (!sentences.length) {
    return {
      topics: [],
      takeaways: [],
      facts: [],
      stats: {
        segments: segments.length,
        originalChars,
        cleanChars: 0,
        digestChars: 0,
        sentences: 0,
        removedFiller,
        removedDuplicates,
        removedSponsor,
        topics: 0,
        ms: Date.now() - started,
      },
    };
  }

  const idf = scoreSentences(sentences);
  const blocks = buildBlocks(sentences);
  let groups = segmentTopics(blocks, sentences);
  groups = mergeSmallTopics(groups, sentences);
  groups = capTopics(groups, sentences, profile.maxTopics);
  if (!groups.length) groups = [{ first: 0, last: sentences.length - 1 }];

  const topics: CompressedTopic[] = groups.map((group) => {
    const firstSentence = sentences[group.first];
    const lastSentence = sentences[group.last];
    const keywords = topicKeywords(group, sentences, idf, acronyms, 4);
    const points = pickPoints(group, sentences, profile.pointsPerTopic);
    const text = sentences
      .slice(group.first, group.last + 1)
      .map((s) => s.text)
      .join(" ");
    const facts = dedupeFacts(extractFacts(text)).slice(0, profile.factsPerTopic);
    return {
      start: firstSentence?.start ?? 0,
      end: lastSentence?.start ?? 0,
      heading: keywords.slice(0, 3).join(" · ") || `Segment at ${formatTimestamp(firstSentence?.start ?? 0)}`,
      points,
      keywords,
      facts,
    };
  });

  const topicOf = new Map<number, number>();
  groups.forEach((group, index) => {
    for (let i = group.first; i <= group.last; i++) topicOf.set(i, index);
  });

  const ranked = sentences
    .map((sentence, index) => ({ sentence, index }))
    .sort((a, b) => b.sentence.score - a.sentence.score);

  const takeaways: string[] = [];
  const perTopic = new Map<number, number>();
  for (const entry of ranked) {
    if (takeaways.length >= profile.takeaways) break;
    if (entry.sentence.text.length < 40) continue;
    const topicIndex = topicOf.get(entry.index) ?? 0;
    const used = perTopic.get(topicIndex) ?? 0;
    if (used >= 2) continue;
    perTopic.set(topicIndex, used + 1);
    takeaways.push(entry.sentence.text);
  }

  const allFacts = dedupeFacts(topics.flatMap((topic) => topic.facts)).slice(0, 60);

  const result: CompressedTranscript = {
    topics,
    takeaways,
    facts: allFacts,
    stats: {
      segments: segments.length,
      originalChars,
      cleanChars,
      digestChars: 0,
      sentences: sentences.length,
      removedFiller,
      removedDuplicates,
      removedSponsor,
      topics: topics.length,
      ms: Date.now() - started,
    },
  };
  result.stats.digestChars = renderDigest(result, options.fidelity ?? "balanced").length;
  result.stats.ms = Date.now() - started;
  return result;
}

export function renderDigest(compressed: CompressedTranscript, fidelity: Fidelity): string {
  const profile = FIDELITY[fidelity];
  const lines: string[] = [];
  const stats = compressed.stats;

  lines.push(
    `LOCAL DIGEST — cleaned on device from ${stats.segments} transcript segments. ` +
      `Original transcript: ${stats.originalChars.toLocaleString()} chars. ` +
      `Kept ${stats.sentences.toLocaleString()} key sentences across ${compressed.topics.length} topics ` +
      `(removed ${stats.removedFiller} filler words, ${stats.removedDuplicates} repeated lines, ${stats.removedSponsor} promo lines).`,
  );
  lines.push("");

  const cap = profile.digestChars;
  let used = lines.join("\n").length;

  const push = (block: string[]): boolean => {
    const size = block.join("\n").length + 1;
    if (used + size > cap) return false;
    lines.push(...block);
    used += size;
    return true;
  };

  for (let index = 0; index < compressed.topics.length; index++) {
    const topic = compressed.topics[index];
    const block: string[] = [
      `## TOPIC ${index + 1} [${formatTimestamp(topic.start)}–${formatTimestamp(topic.end)}] ${topic.heading}`,
    ];
    if (topic.keywords.length) block.push(`Keywords: ${topic.keywords.join(", ")}`);
    if (topic.facts.length) block.push(`Facts: ${topic.facts.slice(0, profile.factsPerTopic).join(" | ")}`);
    for (const point of topic.points.slice(0, profile.pointsPerTopic)) block.push(`- ${point}`);
    block.push("");
    if (!push(block)) break;
  }

  if (compressed.takeaways.length) {
    const block = ["## CANDIDATE TAKEAWAYS"];
    for (const takeaway of compressed.takeaways.slice(0, profile.takeaways)) block.push(`- ${takeaway}`);
    block.push("");
    push(block);
  }

  if (compressed.facts.length) {
    push([
      "## EXTRACTED FACTS (numbers, names, dates, references, links)",
      compressed.facts.slice(0, profile.factsPerTopic * 3).join(" | "),
    ]);
  }

  return lines.join("\n").trim();
}
