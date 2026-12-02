import { describe, expect, test } from "bun:test";
import { shouldChunk, planChunks, autoScaleChunkMinutes, combineMasterpacks, combineProse } from "../src/core/long-video";
import { DEFAULT_CONFIG } from "../src/core/config/defaults";
import type { FetchedVideo, Masterpack } from "../src/core/types";

function makeVideo(durationSeconds: number): FetchedVideo {
  const segments = Array.from({ length: Math.floor(durationSeconds / 30) }, (_, i) => ({
    start: i * 30,
    dur: 25,
    text: `segment ${i} with several spoken words for the transcript`,
  }));
  return {
    videoId: "vid00000001",
    url: "https://www.youtube.com/watch?v=vid00000001",
    title: "Test",
    channel: "C",
    description: "",
    category: "Education",
    thumbnail: "",
    duration: durationSeconds,
    chapters: [],
    segments,
    sourceLang: "en",
    sponsorRanges: [],
    sourceCaptionType: "manual",
    contentFlags: [],
  };
}

describe("shouldChunk", () => {
  test("a short video is not chunked", () => {
    expect(shouldChunk(makeVideo(30 * 60), DEFAULT_CONFIG)).toBe(false);
  });

  test("a 36 hour video is chunked", () => {
    expect(shouldChunk(makeVideo(36 * 3600), DEFAULT_CONFIG)).toBe(true);
  });

  test("--allow-long forces a single call", () => {
    expect(shouldChunk(makeVideo(36 * 3600), DEFAULT_CONFIG, true)).toBe(false);
  });

  test("chunkMinutes 0 disables chunking", () => {
    expect(shouldChunk(makeVideo(36 * 3600), { ...DEFAULT_CONFIG, chunkMinutes: 0 })).toBe(false);
  });
});

describe("autoScaleChunkMinutes", () => {
  test("leaves a 36 hour video at the default chunk length", () => {
    expect(autoScaleChunkMinutes(36 * 3600, 90, 60)).toBe(90);
  });

  test("widens chunks for a video that would exceed maxChunks", () => {
    // 200h at 90 min would need 134 chunks, over the 60 cap.
    const minutes = autoScaleChunkMinutes(200 * 3600, 90, 60);
    expect(minutes).toBeGreaterThan(90);
    expect(Math.ceil((200 * 3600) / (minutes * 60))).toBeLessThanOrEqual(60);
  });

  test("does nothing when chunking is disabled or inputs are empty", () => {
    expect(autoScaleChunkMinutes(200 * 3600, 0, 60)).toBe(0);
    expect(autoScaleChunkMinutes(0, 90, 60)).toBe(90);
    expect(autoScaleChunkMinutes(200 * 3600, 90, 0)).toBe(90);
  });
});

describe("planChunks", () => {
  test("a 36 hour video becomes bounded chunks under the default cap", () => {
    const plan = planChunks(makeVideo(36 * 3600), DEFAULT_CONFIG);
    expect(plan.length).toBeGreaterThan(15);
    expect(plan.length).toBeLessThanOrEqual(DEFAULT_CONFIG.maxChunks);
    for (const entry of plan) {
      expect(entry.window.end - entry.window.start).toBeLessThanOrEqual(90 * 60 + 60);
      expect(entry.subVideo.title).toContain(`Part ${entry.index + 1}/${plan.length}`);
    }
  });

  test("exceeding maxChunks throws a clear error", () => {
    expect(() => planChunks(makeVideo(36 * 3600), { ...DEFAULT_CONFIG, maxChunks: 3 })).toThrow();
  });
});

describe("combine helpers", () => {
  const fakeMp = (title: string): Masterpack => ({
    videoId: "vid00000001",
    title,
    duration: 100,
    sourceLang: "en",
    targetLang: "en",
    depth: "brief",
    compression: {
      originalChars: 1000,
      masterpackChars: 500,
      estimatedTokens: 100,
      savings: "50%",
      breakdown: { originalTokens: 200, masterpackTokens: 100, savingsPct: 50, apiTargetTokens: 1500 },
    },
    outline: [{ chapter: "C1", timeRange: [0, 100], subtopics: [] }],
    droppedFluff: { sponsorSegments: 1, fillerWordsRemoved: 2, duplicateLines: 0, passingMentions: 3 },
  });

  test("combineMasterpacks sums fluff and prefixes parts", () => {
    const video = makeVideo(600);
    const combined = combineMasterpacks(
      [
        { window: { start: 0, end: 300, segments: [] }, prose: "", masterpack: fakeMp("A") },
        { window: { start: 300, end: 600, segments: [] }, prose: "", masterpack: fakeMp("B") },
      ],
      video,
      "brief",
      "en",
    );
    expect(combined.outline.length).toBe(2);
    expect(combined.outline[0].chapter).toContain("Part 1");
    expect(combined.droppedFluff.sponsorSegments).toBe(2);
    expect(combined.compression.originalChars).toBe(2000);
  });

  test("combineProse merges parts without synthetic part headings", () => {
    const prose = combineProse(
      [
        { window: { start: 0, end: 300, segments: [] }, prose: "# A\n\nbody a", masterpack: fakeMp("A") },
        { window: { start: 300, end: 600, segments: [] }, prose: "body b", masterpack: fakeMp("B") },
      ],
      makeVideo(600),
    );
    expect(prose).not.toContain("## Part");
    expect(prose).toContain("body a");
    expect(prose).toContain("body b");
  });
});
