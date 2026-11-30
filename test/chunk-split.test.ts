import { describe, expect, test } from "bun:test";
import { splitByTime, chaptersForWindow } from "../src/core/chunk-split";
import type { Chapter, TranscriptSegment } from "../src/core/types";

function segments(count: number, stepSeconds: number, durSeconds = 10): TranscriptSegment[] {
  return Array.from({ length: count }, (_, i) => ({
    start: i * stepSeconds,
    dur: durSeconds,
    text: `segment number ${i} with some spoken words`,
  }));
}

describe("splitByTime", () => {
  test("an empty transcript yields no windows", () => {
    expect(splitByTime([], 3600)).toHaveLength(0);
  });

  test("a 30 hour transcript is split into many bounded windows", () => {
    const total = 30 * 3600;
    const segs = segments(Math.floor(total / 30), 30);
    const windows = splitByTime(segs, 90 * 60);

    expect(windows.length).toBeGreaterThan(15);
    expect(windows.length).toBeLessThanOrEqual(21);

    const covered = windows.reduce((sum, window) => sum + window.segments.length, 0);
    expect(covered).toBe(segs.length);

    for (const window of windows) {
      const duration = window.end - window.start;
      expect(duration).toBeLessThanOrEqual(90 * 60 + 60);
    }
  });

  test("no segment is lost or duplicated across windows", () => {
    const segs = segments(50, 120);
    const windows = splitByTime(segs, 600);
    const flattened = windows.flatMap((window) => window.segments.map((segment) => segment.start));
    expect(flattened).toEqual(segs.map((segment) => segment.start));
  });

  test("a tiny trailing window is merged into the previous one", () => {
    const segs: TranscriptSegment[] = [
      ...segments(20, 60),
      { start: 1200, dur: 5, text: "a final short remark" },
    ];
    const windows = splitByTime(segs, 600);
    const last = windows[windows.length - 1];
    expect(last.end).toBe(1205);
    expect(last.segments.length).toBeGreaterThan(1);
  });
});

describe("chaptersForWindow", () => {
  const chapters: Chapter[] = [
    { title: "A", start_time: 0, end_time: 600 },
    { title: "B", start_time: 600, end_time: 1200 },
    { title: "C", start_time: 1200, end_time: 1800 },
  ];

  test("keeps only chapters overlapping the window and clamps their edges", () => {
    const result = chaptersForWindow(chapters, 500, 1300);
    expect(result.map((chapter) => chapter.title)).toEqual(["A", "B", "C"]);
    expect(result[0].start_time).toBe(500);
    expect(result[0].end_time).toBe(600);
    expect(result[2].start_time).toBe(1200);
    expect(result[2].end_time).toBe(1300);
  });

  test("drops chapters entirely outside the window", () => {
    const result = chaptersForWindow(chapters, 700, 1100);
    expect(result.map((chapter) => chapter.title)).toEqual(["B"]);
  });
});
