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

function splitSentences(text: string): string[] {
  return (text.match(/[^.!?]+[.!?]*/g) ?? [text])
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 40)
    .filter((sentence) => sentence.split(/\s+/).length >= 6)
    .flatMap((sentence) => hardSplit(sentence));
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

    const sorted = [...mentions].sort((a, b) => blocks[a.blockIdx].start - blocks[b.blockIdx].start);
    const chapterTitle = chapters[homeChapter]?.title ?? "";

    const allMentions: Mention[] = sorted.map((mention, index) => ({
      t: blocks[mention.blockIdx].start,
      gist: gistFor(blocks[mention.blockIdx], chapterTitle, index === 0),
    }));

    const keyPoints: string[] = [];
    for (const mention of sorted) {
      for (const sentence of splitSentences(blocks[mention.blockIdx].text)) {
        const key = sentence.toLowerCase().replace(/\s+/g, " ").trim();
        if (usedPoints.has(key)) continue;
        usedPoints.add(key);
        keyPoints.push(sentence);
        if (keyPoints.length >= keyPointLimit) break;
      }
      if (keyPoints.length >= keyPointLimit) break;
    }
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
