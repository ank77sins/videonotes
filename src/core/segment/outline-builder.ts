import type { Chapter, Depth, EmbeddedBlock } from "../types";
import { extractEntities } from "./entities";
import { clusterOutline, candidateSentences, pickKeyPoints, type DraftChapter } from "./cluster";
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
