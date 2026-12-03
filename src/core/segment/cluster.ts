import type { Chapter, EmbeddedBlock, Mention } from "../types";
import type { BlockEntities } from "./entities";
import { resolveEntities, canonicalMap } from "./fuzzy-match";

export interface DraftSubtopic {
  title: string;
  timeRange: [number, number];
  keyPoints: string[];
  allMentions: Mention[];
}

export interface DraftChapter {
  chapter: string;
  timeRange: [number, number];
  subtopics: DraftSubtopic[];
}

export interface ClusterResult {
  chapters: DraftChapter[];
  passingMentions: number;
}

/**
 * A key point must stay a readable bullet, not a paragraph. Transcripts
 * without sentence punctuation (raw ASR) otherwise produce one enormous
 * "sentence", which blows the per-chunk token budget.
 */
const MAX_KEY_POINT_WORDS = 45;
const MAX_KEY_POINT_CHARS = 400;

function hardSplit(sentence: string): string[] {
  const words = sentence.split(/\s+/).filter(Boolean);
  if (words.length <= MAX_KEY_POINT_WORDS && sentence.length <= MAX_KEY_POINT_CHARS) {
    return [sentence];
  }
  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += MAX_KEY_POINT_WORDS) {
    chunks.push(words.slice(i, i + MAX_KEY_POINT_WORDS).join(" "));
  }
  return chunks;
}


const LEADING_FILLER = /^(?:so|and|but|now|okay|ok|alright|well|then|also|yes|yeah|hmm|uh|um)[,\s]+/i;

/**
 * Sentences that are classroom chatter rather than study content. Raw ASR is
 * full of them, and they used to become the bullets of the final PDF.
 */
const FILLER_SENTENCE =
  /^(?:hello|hey\b|hi\b|good (?:morning|afternoon|evening)|thank|thanks|please|sir\b|everyone\b|brother\b|i hope|i am|i have|i will|i want|i need|we are|we will|we have|you need|you can|you should|you have|let'?s|let us|are you|is it|shall we|can you|could you|do you|did you|will you|watch the video|go and watch|bring|sit\b|keep yourself|write it|come on|look at|नमस्कार|नमस्ते|हैलो|धन्यवाद|कृपया|ठीक है|चलिए|तो चलिए|आज हम|आज हम लोग|सभी को|क्या आप|सुन रहे|आ रही है|कंफर्म)/i;

const FACT_KEYWORDS =
  /\b(act|article|section|battle|dynasty|empire|sultanate|kingdom|built|founded|introduced|defeated|ruled|established|constructed|revenue|tax|policy|reform|treaty|invasion|administration|architecture|temple|mosque|fort|monument|title|post|governor|court|system|law|movement)\b/i;

/**
 * Classroom lectures are often a run of MCQs. The question, its options and its
 * answer must survive as bullets in the order they were spoken, or the model
 * cannot rebuild the question block. These sentences otherwise score low (no
 * year, no "act"/"article" keyword) and were the first thing dropped.
 */
const QUESTION_SENTENCE =
  /(?:\?|क्वेश्चन|प्रश्न|\bquestion\b|ऑप्शन|\boption\b|करेक्ट\s+आंसर|सही\s+उत्तर|correct\s+answer|right\s+answer)/i;

/**
 * Roll-call sentences are short runs of names and numbers ("Jyoti, Nikhil,
 * Ishan Dubey 13, Saurav 12") with no study vocabulary.
 */
function looksLikeRollCall(sentence: string): boolean {
  const tokens = sentence
    .split(/\s+/)
    .map((token) => token.replace(/^[^\p{L}\p{N}\p{M}]+|[^\p{L}\p{N}\p{M}]+$/gu, ""))
    .filter(Boolean);
  if (!tokens.length) return false;
  const shortNumbers = tokens.filter((token) => /^\d{1,2}$/.test(token)).length;
  const hasStudyWord = FACT_KEYWORDS.test(sentence) || /\b(?:1[0-9]{3}|20[0-9]{2})\b/.test(sentence);
  if (shortNumbers >= 2 && shortNumbers / tokens.length >= 0.1 && !hasStudyWord) return true;
  if (shortNumbers >= 3 && tokens.length <= 30 && !hasStudyWord) return true;
  return false;
}

function cleanSentence(sentence: string): string {
  return sentence
    .replace(/^>+\s*/, "")
    .replace(LEADING_FILLER, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Scores a sentence by how much exam-worthy fact it carries. */
function scoreSentence(sentence: string): number {
  let score = 0;
  if (/\d/.test(sentence)) score += 3;
  if (/\b(?:1[0-9]{3}|20[0-9]{2})\b/.test(sentence)) score += 2;
  if (FACT_KEYWORDS.test(sentence)) score += 2;
  // A question, an option list and an answer are the highest-value material a
  // lecture of this kind contains: they are literally the exam questions.
  if (QUESTION_SENTENCE.test(sentence)) score += 8;
  const words = sentence.split(/\s+/);
  const properNouns = words.filter((word, index) => index > 0 && /^[A-Z][a-z]+$/.test(word)).length;
  score += Math.min(3, properNouns);
  if (words.length >= 8 && words.length <= 30) score += 1;
  if (/\b(?:was|were|is|are|had|has|did|built|founded|introduced|defeated)\b/i.test(sentence)) score += 1;
  return score;
}

export function candidateSentences(text: string): string[] {
  // Hindi ASR often ends sentences with the danda (।) and not ".", so both must
  // terminate a sentence or the whole lecture becomes one giant bullet.
  return (text.replace(/>>/g, " ").match(/[^.!?।]+[.!?।]*/g) ?? [text])
    .map(cleanSentence)
    .filter((sentence) => {
      // Questions and their options can be short; ordinary chatter must not be.
      if (QUESTION_SENTENCE.test(sentence)) return sentence.length >= 12 && sentence.split(/\s+/).length >= 2;
      return sentence.length >= 30 && sentence.split(/\s+/).length >= 5;
    })
    .filter((sentence) => !FILLER_SENTENCE.test(sentence))
    .filter((sentence) => !looksLikeRollCall(sentence))
    .flatMap((sentence) => hardSplit(sentence));
}

/**
 * Picks the highest-value facts from a pool while keeping them in the order
 * they were spoken (so timestamps and narrative order stay sane).
 */
export function pickKeyPoints(pool: { text: string; order: number }[], limit: number): string[] {
  const unique: { text: string; order: number }[] = [];
  const seen = new Set<string>();
  for (const item of pool) {
    const key = item.text.toLowerCase().replace(/\s+/g, " ").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return [...unique]
    .sort((a, b) => {
      const diff = scoreSentence(b.text) - scoreSentence(a.text);
      return diff !== 0 ? diff : a.order - b.order;
    })
    .slice(0, limit)
    .sort((a, b) => a.order - b.order)
    .map((item) => item.text);
}

/**
 * Selection for question lectures: every question, option and answer line is
 * kept regardless of the limit, and the remaining slots are filled with the
 * fact-richest sentences. Losing an answer is worse than a slightly longer
 * section, because the answer is the thing the student needs.
 */
export function pickQuestionKeyPoints(
  pool: { text: string; order: number }[],
  limit: number,
): string[] {
  const unique: { text: string; order: number }[] = [];
  const seen = new Set<string>();
  for (const item of pool) {
    const key = item.text.toLowerCase().replace(/\s+/g, " ").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }

  const questionLines = unique.filter((item) => QUESTION_SENTENCE.test(item.text));
  const rest = unique
    .filter((item) => !QUESTION_SENTENCE.test(item.text))
    .sort((a, b) => {
      const diff = scoreSentence(b.text) - scoreSentence(a.text);
      return diff !== 0 ? diff : a.order - b.order;
    })
    .slice(0, Math.max(0, limit - questionLines.length));

  return [...questionLines, ...rest].sort((a, b) => a.order - b.order).map((item) => item.text);
}

function titleCase(value: string): string {
  return value
    .split(" ")
    .map((word) => (word.length > 2 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(" ");
}

function isYearToken(value: string): boolean {
  return /^\d{4}$/.test(value.trim()) || /\b(?:1[0-9]{3}|20[0-9]{2})\b/.test(value);
}

/**
 * Builds a chapter title from its subtopics without ever gluing two unrelated
 * words together ("Proper & Voice"). Prefers a multi-word entity and appends
 * the year found in the chapter, e.g. "Regulating Act 1773".
 */
function deriveChapterTitle(subtopics: DraftSubtopic[], index: number): string {
  const titles = subtopics.map((subtopic) => subtopic.title.trim()).filter(Boolean);
  if (!titles.length) return `Section ${index + 1}`;

  const nameTitle =
    titles.find((title) => !isYearToken(title) && title.split(/\s+/).length >= 2) ??
    titles.find((title) => !isYearToken(title)) ??
    titles[0];

  const year = titles
    .map((title) => /\b(1[0-9]{3}|20[0-9]{2})\b/.exec(title)?.[1])
    .find((value): value is string => Boolean(value));

  let title = titleCase(nameTitle);
  if (year && !title.includes(year)) title = `${title} ${year}`;
  return title;
}

function chapterIndexFor(time: number, chapters: Chapter[]): number {
  for (let i = 0; i < chapters.length; i++) {
    if (time >= chapters[i].start_time && time < chapters[i].end_time) return i;
  }
  return Math.max(0, chapters.length - 1);
}

function gistFor(block: EmbeddedBlock, chapterTitle: string, isFirst: boolean): string {
  if (isFirst) return "introduction";
  const context = chapterTitle ? ` in ${chapterTitle.toLowerCase()}` : "";
  return `revisited${context}`;
}

export function clusterOutline(
  chapters: Chapter[],
  blocks: EmbeddedBlock[],
  entities: BlockEntities[],
  options: { keyPointsPerSubtopic?: number; minMentions?: number } = {},
): ClusterResult {
  const keyPointLimit = options.keyPointsPerSubtopic ?? 4;
  const minMentions = options.minMentions ?? 1;

  const allTerms = entities.flatMap((entry) => entry.entities);
  const groups = resolveEntities(allTerms);
  const canonical = canonicalMap(groups);

  const chapterOfBlock = blocks.map((block) => chapterIndexFor(block.start, chapters));

  const mentionsByEntity = new Map<string, { blockIdx: number; chapterIdx: number }[]>();
  entities.forEach((entry) => {
    const seenInBlock = new Set<string>();
    for (const term of entry.entities) {
      const key = canonical.get(term) ?? term;
      if (seenInBlock.has(key)) continue;
      seenInBlock.add(key);
      const list = mentionsByEntity.get(key) ?? [];
      list.push({ blockIdx: entry.blockIdx, chapterIdx: chapterOfBlock[entry.blockIdx] ?? 0 });
      mentionsByEntity.set(key, list);
    }
  });

  const chapterSubtopics: Map<string, DraftSubtopic>[] = chapters.map(() => new Map());
  const usedPoints = new Set<string>();
  let passingMentions = 0;

  for (const [entity, mentions] of mentionsByEntity) {
    if (mentions.length < minMentions) {
      passingMentions++;
      continue;
    }

    const chapterCounts = new Map<number, number>();
    for (const mention of mentions) {
      chapterCounts.set(mention.chapterIdx, (chapterCounts.get(mention.chapterIdx) ?? 0) + 1);
    }
    const homeChapter = [...chapterCounts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    if (homeChapter === undefined || !chapterSubtopics[homeChapter]) continue;

    const sorted = [...mentions].sort((a, b) => blocks[a.blockIdx].start - blocks[b.blockIdx].start);
    const chapterTitle = chapters[homeChapter]?.title ?? "";

    const allMentions: Mention[] = sorted.map((mention, index) => ({
      t: blocks[mention.blockIdx].start,
      gist: gistFor(blocks[mention.blockIdx], chapterTitle, index === 0),
    }));

    // Collect every candidate sentence from this entity's mentions, then keep
    // the fact-richest ones (not just whichever was spoken first).
    const pool: { text: string; order: number }[] = [];
    let order = 0;
    for (const mention of sorted) {
      for (const sentence of candidateSentences(blocks[mention.blockIdx].text)) {
        const key = sentence.toLowerCase().replace(/\s+/g, " ").trim();
        if (usedPoints.has(key)) continue;
        usedPoints.add(key);
        pool.push({ text: sentence, order: order++ });
      }
    }
    const keyPoints = pickKeyPoints(pool, keyPointLimit);
    if (!keyPoints.length) continue;

    const times = sorted.map((mention) => blocks[mention.blockIdx].start);
    const subtopic: DraftSubtopic = {
      title: titleCase(entity),
      timeRange: [Math.min(...times), Math.max(...times)],
      keyPoints,
      allMentions,
    };

    const map = chapterSubtopics[homeChapter];
    const existing = map.get(entity);
    if (!existing || existing.allMentions.length < allMentions.length) map.set(entity, subtopic);
  }

  const result: DraftChapter[] = chapters.map((chapter, index) => {
    const map = chapterSubtopics[index];
    const subtopics = [...map.values()].sort((a, b) => a.timeRange[0] - b.timeRange[0]);

    let title = chapter.title.trim();
    if (!title) {
      title = deriveChapterTitle(subtopics, index);
    }

    return {
      chapter: title,
      timeRange: [chapter.start_time, chapter.end_time],
      subtopics,
    };
  });

  return {
    chapters: result.filter((chapter) => chapter.subtopics.length > 0),
    passingMentions,
  };
}
