import { describe, expect, test } from "bun:test";
import { fitMasterpackToBudget, MASTERPACK_TOKEN_BUDGET } from "../src/core/chunk-fit";
import { clusterOutline } from "../src/core/segment/cluster";
import { extractEntities } from "../src/core/segment/entities";
import { buildMasterpack, masterpackToText } from "../src/core/emit/masterpack";
import { countTokens } from "../src/core/tokens";
import { MAX_INPUT_TOKENS_PER_CALL } from "../src/core/api/inferbase-client";
import type { Chapter, EmbeddedBlock, FetchedVideo, Masterpack } from "../src/core/types";

function makeVideo(segments: FetchedVideo["segments"]): FetchedVideo {
  return {
    videoId: "v",
    url: "https://www.youtube.com/watch?v=v",
    title: "Dense lecture",
    channel: "Test",
    description: "",
    category: null,
    thumbnail: "",
    duration: segments.length * 60,
    chapters: [],
    segments,
    sourceLang: "en",
    sponsorRanges: [],
    sourceCaptionType: "manual",
    contentFlags: [],
  };
}

/**
 * A block of raw ASR text: no punctuation at all, so the whole block would
 * otherwise become one enormous "sentence".
 */
function rawBlock(index: number, words: number): string {
  const parts: string[] = [];
  for (let i = 0; i < words; i++) parts.push(`topic${index} item${i} algebra${index} calculus${index}`);
  return parts.join(" ");
}

function buildDenseMasterpack(blockCount: number, wordsPerBlock: number): Masterpack {
  const segments = Array.from({ length: blockCount }, (_, i) => ({
    start: i * 60,
    dur: 60,
    text: rawBlock(i, wordsPerBlock),
  }));
  const video = makeVideo(segments);
  const blocks: EmbeddedBlock[] = segments.map((segment, i) => ({
    text: segment.text,
    start: segment.start,
    end: segment.start + 60,
    vector: [],
  }));
  const chapters: Chapter[] = [{ title: "Section", start_time: 0, end_time: blockCount * 60 }];
  const entities = extractEntities(blocks, 6);
  const clustered = clusterOutline(chapters, blocks, entities, {
    keyPointsPerSubtopic: 8,
    minMentions: 1,
  });

  return buildMasterpack({
    video,
    scrub: {
      blocks: blocks.map(({ text, start, end }) => ({ text, start, end })),
      text: "",
      stats: { sponsorSegments: 0, fillerWordsRemoved: 0, duplicateLines: 0, promoLines: 0 },
    },
    outline: clustered.chapters,
    depth: "standard",
    targetLang: "en",
    passingMentions: 0,
  });
}

describe("key point length is bounded", () => {
  test("a block without punctuation is split into readable bullets", () => {
    const masterpack = buildDenseMasterpack(12, 60);
    const keyPoints = masterpack.outline.flatMap((chapter) =>
      chapter.subtopics.flatMap((subtopic) => subtopic.keyPoints),
    );

    expect(keyPoints.length).toBeGreaterThan(1);
    for (const point of keyPoints) {
      expect(point.length).toBeLessThanOrEqual(400);
      expect(point.split(/\s+/).length).toBeLessThanOrEqual(45);
    }
  });
});

describe("fitMasterpackToBudget", () => {
  test("an oversized masterpack is trimmed under the budget", () => {
    const masterpack = buildDenseMasterpack(400, 220);
    const before = countTokens(masterpackToText(masterpack));
    expect(before).toBeGreaterThan(MASTERPACK_TOKEN_BUDGET);

    const fitted = fitMasterpackToBudget(masterpack, MASTERPACK_TOKEN_BUDGET);
    expect(fitted.trimmed).toBe(true);
    expect(fitted.tokens).toBeLessThanOrEqual(MASTERPACK_TOKEN_BUDGET);
    expect(fitted.masterpack.outline.length).toBeGreaterThan(0);
  });

  test("a masterpack that already fits is left untouched", () => {
    const masterpack = buildDenseMasterpack(400, 220);
    const fitted = fitMasterpackToBudget(masterpack, 1_000_000);
    expect(fitted.trimmed).toBe(false);
    expect(fitted.tokens).toBe(countTokens(masterpackToText(masterpack)));
  });

  test("the masterpack budget leaves room for the system prompt", () => {
    expect(MASTERPACK_TOKEN_BUDGET).toBeLessThan(MAX_INPUT_TOKENS_PER_CALL);
    expect(MASTERPACK_TOKEN_BUDGET).toBeGreaterThan(MAX_INPUT_TOKENS_PER_CALL * 0.8);
  });
});
