import type { Chapter, Depth, EmbeddedBlock } from "../types";
import { extractEntities, type BlockEntities } from "./entities";
import { extractQuestions, questionToLine } from "./question-bank";
import {
  clusterOutline,
  candidateSentences,
  pickKeyPoints,
  pickQuestionKeyPoints,
  type DraftChapter,
  type DraftSubtopic,
} from "./cluster";
import { chaptersFromYouTube, textTiling, timeChapters } from "./texttiling";

const DEPTH_SETTINGS: Record<
  Depth,
  { keyPoints: number; minMentions: number; maxSubtopics: number; sentenceKeep: number }
> = {
  cheatsheet: { keyPoints: 2, minMentions: 3, maxSubtopics: 4, sentenceKeep: 0.1 },
  brief: { keyPoints: 3, minMentions: 2, maxSubtopics: 8, sentenceKeep: 0.3 },
  standard: { keyPoints: 5, minMentions: 1, maxSubtopics: 16, sentenceKeep: 0.55 },
  deep: { keyPoints: 7, minMentions: 1, maxSubtopics: 24, sentenceKeep: 0.8 },
  exhaustive: { keyPoints: 9, minMentions: 1, maxSubtopics: 32, sentenceKeep: 0.92 },
};

function applyBudget(chapters: DraftChapter[], budget: number): DraftChapter[] {
  let remaining = budget;
  const seen = new Set<string>();

  return chapters.map((chapter) => {
    const subtopics = chapter.subtopics.map((subtopic) => {
      const keyPoints: string[] = [];
      for (const point of subtopic.keyPoints) {
        if (remaining <= 0) break;
        const key = point.toLowerCase().replace(/\s+/g, " ").trim();
        if (seen.has(key)) continue;
        seen.add(key);
        keyPoints.push(point);
        remaining--;
      }
      return { ...subtopic, keyPoints };
    });
    return { ...chapter, subtopics: subtopics.filter((subtopic) => subtopic.keyPoints.length > 0) };
  }).filter((chapter) => chapter.subtopics.length > 0);
}

function fallbackChapters(chapters: Chapter[], blocks: EmbeddedBlock[], depth: Depth): DraftChapter[] {
  const settings = DEPTH_SETTINGS[depth];
  return chapters.map((chapter, index) => {
    const inside = blocks.filter(
      (block) => block.start >= chapter.start_time && block.start < chapter.end_time,
    );
    const subtopics = inside.slice(0, settings.maxSubtopics).map((block, i) => {
      const pool = candidateSentences(block.text).map((text, order) => ({ text, order }));
      const keyPoints = pickKeyPoints(pool, settings.keyPoints);
      return {
        title: `Part ${i + 1}`,
        timeRange: [block.start, block.end] as [number, number],
        keyPoints,
        allMentions: [{ t: block.start, gist: "mention" }],
      };
    }).filter((subtopic) => subtopic.keyPoints.length > 0);

    return {
      chapter: chapter.title || `Section ${index + 1}`,
      timeRange: [chapter.start_time, chapter.end_time] as [number, number],
      subtopics,
    };
  }).filter((chapter) => chapter.subtopics.length > 0);
}

/**
 * A lecture that is mostly questions. Entity clustering is the wrong shape for
 * these: it files each sentence under the entity it mentions, so a question,
 * its options and its answer land in three different subtopics and the model
 * never sees them together. Such lectures must keep their spoken order.
 */
export function looksLikeQuestionLecture(blocks: EmbeddedBlock[]): boolean {
  if (!blocks.length) return false;
  let questions = 0;
  let marks = 0;
  for (const block of blocks) {
    questions += (block.text.match(/\?/g) ?? []).length;
    marks += (block.text.match(/क्वेश्चन|प्रश्न|\bquestion\b/gi) ?? []).length;
  }
  return questions >= 8 && (questions + marks) / blocks.length >= 0.15;
}

/** Words that are never a topic name, even when they look like English terms. */
const TITLE_NOISE = new Set([
  "telegram", "pdf", "whatsapp", "youtube", "video", "screen", "paper", "exam",
  "batch", "class", "channel", "subscribe", "like", "share", "comment", "group",
  "pdfs", "notes", "lecture", "session", "topic", "question", "questions",
]);

/** Picks the most specific entity in a chapter as its topic name. */
function titleFromEntities(
  chapter: DraftChapter,
  blocks: EmbeddedBlock[],
  entities: BlockEntities[],
  index: number,
): string {
  const inside = new Set<number>();
  blocks.forEach((block, index) => {
    if (block.start >= chapter.timeRange[0] && block.start < chapter.timeRange[1]) inside.add(index);
  });
  const counts = new Map<string, number>();
  for (const entry of entities) {
    if (!inside.has(entry.blockIdx)) continue;
    for (const term of entry.entities) {
      if (TITLE_NOISE.has(term.toLowerCase())) continue;
      if (term.split(/\s+/).length === 1 && term.length < 4) continue;
      counts.set(term, (counts.get(term) ?? 0) + 1);
    }
  }

  const ranked = [...counts.entries()].sort((a, b) => {
    const wordDiff = b[0].split(/\s+/).length - a[0].split(/\s+/).length;
    return wordDiff !== 0 ? wordDiff : b[1] - a[1];
  });

  // English technical terms ("Concurrent List", "Fundamental Rights") are the
  // reliable topic names in a Hinglish lecture; Devanagari entity extraction
  // often yields fragments like "मैंन आपक बताय". Prefer a Latin-script term,
  // and fall back to a neutral title rather than a transcript fragment.
  const latin = ranked.find(([term]) => /[A-Za-z]{3,}/.test(term) && term.length >= 4);
  if (latin) return latin[0];
  // Devanagari entity extraction on ASR text yields fragments ("मैंन आपक बताय"),
  // which are worse than a neutral title. Number them so review never merges
  // two unrelated chapters under the same "Topic" heading.
  return `Topic ${index + 1}`;
}

/**
 * Chronological outline for question lectures: every block in order, its
 * sentences kept verbatim, so a question and its answer stay adjacent.
 */
function chronologicalChapters(
  chapters: Chapter[],
  blocks: EmbeddedBlock[],
  entities: BlockEntities[],
  depth: Depth,
): DraftChapter[] {
  const settings = DEPTH_SETTINGS[depth];
  // One question can take three lines (question, options, answer).
  const keyPoints = Math.max(settings.keyPoints, 8);
  // ~8 transcript blocks is roughly four minutes: a question and its answer
  // stay inside the same section, and sections remain readable.
  const GROUP = 8;

  return chapters
    .map((chapter, index) => {
      const inside = blocks.filter(
        (block) => block.start >= chapter.start_time && block.start < chapter.end_time,
      );

      const subtopics: DraftSubtopic[] = [];
      for (let i = 0; i < inside.length; i += GROUP) {
        const chunk = inside.slice(i, i + GROUP);
        const pool: { text: string; order: number }[] = [];
        let order = 0;
        for (const block of chunk) {
          for (const sentence of candidateSentences(block.text)) {
            pool.push({ text: sentence, order: order++ });
          }
        }
        const points = pickQuestionKeyPoints(pool, keyPoints);
        if (!points.length) continue;
        subtopics.push({
          title: "Part",
          timeRange: [chunk[0].start, chunk[chunk.length - 1].end] as [number, number],
          keyPoints: points,
          allMentions: [{ t: chunk[0].start, gist: "mention" }],
        });
      }

      return {
        chapter: chapter.title || `Section ${index + 1}`,
        timeRange: [chapter.start_time, chapter.end_time] as [number, number],
        subtopics,
      };
    })
    .filter((chapter) => chapter.subtopics.length > 0)
    .map((chapter, index) => ({
      ...chapter,
      chapter: titleFromEntities(chapter, blocks, entities, index),
    }));
}

export function buildOutline(
  blocks: EmbeddedBlock[],
  videoChapters: Chapter[],
  depth: Depth,
): { chapters: DraftChapter[]; passingMentions: number; usedYouTubeChapters: boolean } {
  const settings = DEPTH_SETTINGS[depth];

  const usedYouTubeChapters = chaptersFromYouTube(videoChapters).length > 0;
  const hasVectors = blocks.some((block) => block.vector.length > 0);
  const chapters = usedYouTubeChapters
    ? chaptersFromYouTube(videoChapters)
    : hasVectors
      ? textTiling(blocks)
      : timeChapters(blocks);

  const entities = extractEntities(blocks, depth === "deep" ? 8 : 6);

  if (looksLikeQuestionLecture(blocks)) {
    // Keep the spoken order so every question stays next to its options and
    // answer. Entity clustering would scatter the three across subtopics.
    let outline = chronologicalChapters(chapters, blocks, entities, depth);
    const budget = Math.max(24, Math.round(blocks.length * Math.max(settings.sentenceKeep, 0.9)));
    outline = applyBudget(outline, budget);

    // Lead with a deterministic question bank. The model is asked to expand
    // these lines into question blocks, so no question can be lost even if the
    // model overlooks one. Each subtopic is one question, kept as a single
    // line so the question, its options and its answer cannot be split apart.
    const questions = extractQuestions(blocks);
    if (questions.length) {
      const bank: DraftChapter = {
        chapter: "Question Bank",
        timeRange: [questions[0].start, questions[questions.length - 1].start],
        subtopics: questions.map((question, index) => ({
          title: `Q${index + 1}`,
          timeRange: [question.start, question.start] as [number, number],
          keyPoints: [questionToLine(question)],
          allMentions: [{ t: question.start, gist: "mention" }],
        })),
      };
      outline = [bank, ...outline];
    }
    return { chapters: outline, passingMentions: 0, usedYouTubeChapters };
  }

  const clustered = clusterOutline(chapters, blocks, entities, {
    keyPointsPerSubtopic: settings.keyPoints,
    minMentions: settings.minMentions,
  });

  let outline = clustered.chapters.map((chapter) => ({
    ...chapter,
    subtopics: chapter.subtopics.slice(0, settings.maxSubtopics),
  }));

  if (!outline.length) {
    outline = fallbackChapters(chapters, blocks, depth);
  }

  const budget = Math.max(12, Math.round(blocks.length * settings.sentenceKeep));
  outline = applyBudget(outline, budget);

  return {
    chapters: outline,
    passingMentions: clustered.passingMentions,
    usedYouTubeChapters,
  };
}
