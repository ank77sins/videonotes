import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildAdaptiveLeaves, type AdaptiveInput } from "../src/core/chunk-adaptive";
import { MASTERPACK_TOKEN_BUDGET } from "../src/core/chunk-fit";
import { DEFAULT_CONFIG } from "../src/core/config/defaults";
import type { FetchedVideo } from "../src/core/types";

function denseVideo(durationSeconds: number, wordsPerSegment: number): FetchedVideo {
  const segments = Array.from({ length: Math.floor(durationSeconds / 30) }, (_, i) => {
    const parts: string[] = [];
    for (let w = 0; w < wordsPerSegment; w++) parts.push(`topic${i} concept${w} fact${i}${w}`);
    return { start: i * 30, dur: 29, text: parts.join(" ") };
  });
  return {
    videoId: "adaptive0001",
    url: "https://www.youtube.com/watch?v=adaptive0001",
    title: "Long dense lecture",
    channel: "Test",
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

/** Deterministic stand-in for the on-device embedding model (no downloads). */
async function stubEmbed(blocks: { text: string; start: number; end: number }[]) {
  return blocks.map((block) => ({ ...block, vector: [] as number[] }));
}

function inputFor(video: FetchedVideo): AdaptiveInput {
  const dir = mkdtempSync(join(tmpdir(), "adaptive-"));
  return {
    video,
    config: { ...DEFAULT_CONFIG, modelsDir: dir, cacheDir: dir },
    depth: "standard",
    targetLang: "English",
    useCache: false,
    embed: stubEmbed,
  };
}

async function leavesFor(video: FetchedVideo) {
  return buildAdaptiveLeaves(
    video,
    { start: video.segments[0].start, end: video.duration, segments: video.segments },
    inputFor(video),
    MASTERPACK_TOKEN_BUDGET,
  );
}

describe("buildAdaptiveLeaves", () => {
  test("a long dense video is split into several budget-sized leaves", async () => {
    const leaves = await leavesFor(denseVideo(130 * 60, 120));

    expect(leaves.length).toBeGreaterThan(1);
    for (const leaf of leaves) {
      expect(leaf.tokens).toBeLessThanOrEqual(MASTERPACK_TOKEN_BUDGET);
    }
  });

  test("the leaves together cover the whole video", async () => {
    const video = denseVideo(130 * 60, 120);
    const leaves = await leavesFor(video);

    const firstStart = Math.min(...leaves.map((leaf) => leaf.window.start));
    const lastEnd = Math.max(...leaves.map((leaf) => leaf.window.end));
    expect(firstStart).toBeLessThanOrEqual(video.segments[0].start);
    expect(lastEnd).toBeGreaterThanOrEqual(video.duration - 60);
  });
});
