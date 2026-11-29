import type { Chapter, Depth, EmbeddedBlock } from "../types";
import { extractEntities } from "./entities";
import { clusterOutline, type DraftChapter } from "./cluster";
import { chaptersFromYouTube, textTiling } from "./texttiling";

const DEPTH_SETTINGS: Record<Depth, { keyPoints: number; minMentions: number; maxSubtopics: number }> = {
  brief: { keyPoints: 3, minMentions: 2, maxSubtopics: 6 },
  standard: { keyPoints: 4, minMentions: 1, maxSubtopics: 12 },
  deep: { keyPoints: 6, minMentions: 1, maxSubtopics: 20 },
};

function fallbackChapters(chapters: Chapter[], blocks: EmbeddedBlock[], depth: Depth): DraftChapter[] {
  const settings = DEPTH_SETTINGS[depth];
  return chapters.map((chapter, index) => {
    const inside = blocks.filter(
      (block) => block.start >= chapter.start_time && block.start < chapter.end_time,
    );
    const subtopics = inside.slice(0, settings.maxSubtopics).map((block, i) => ({
      title: `Part ${i + 1}`,
      timeRange: [block.start, block.end] as [number, number],
      keyPoints: block.text.split(/(?<=[.!?])\s+/).slice(0, settings.keyPoints),
      allMentions: [{ t: block.start, gist: "mention" }],
    }));

    return {
      chapter: chapter.title || `Section ${index + 1}`,
      timeRange: [chapter.start_time, chapter.end_time] as [number, number],
      subtopics,
    };
  });
}

export function buildOutline(
  blocks: EmbeddedBlock[],
  videoChapters: Chapter[],
  depth: Depth,
): { chapters: DraftChapter[]; passingMentions: number; usedYouTubeChapters: boolean } {
  const settings = DEPTH_SETTINGS[depth];

  const usedYouTubeChapters = chaptersFromYouTube(videoChapters).length > 0;
  const chapters = usedYouTubeChapters
    ? chaptersFromYouTube(videoChapters)
    : textTiling(blocks);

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

  return {
    chapters: outline,
    passingMentions: clustered.passingMentions,
    usedYouTubeChapters,
  };
}
