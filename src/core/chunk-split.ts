import type { Chapter, TranscriptSegment } from "./types";

export interface TimeWindow {
  start: number;
  end: number;
  segments: TranscriptSegment[];
}

function mergeTinyWindows(windows: TimeWindow[], chunkSeconds: number): TimeWindow[] {
  const minDuration = Math.min(180, Math.max(60, chunkSeconds / 6));
  const merged: TimeWindow[] = [];
  for (const window of windows) {
    const duration = window.end - window.start;
    const previous = merged[merged.length - 1];
    if (previous && duration < minDuration) {
      previous.end = Math.max(previous.end, window.end);
      previous.segments = previous.segments.concat(window.segments);
      continue;
    }
    merged.push({ start: window.start, end: window.end, segments: [...window.segments] });
  }
  return merged;
}

export function splitByTime(segments: TranscriptSegment[], chunkSeconds: number): TimeWindow[] {
  if (!segments.length) return [];
  const span = chunkSeconds > 0 ? chunkSeconds : Number.POSITIVE_INFINITY;

  const windows: TimeWindow[] = [];
  let current: TranscriptSegment[] = [];
  let start = 0;
  let end = 0;

  for (const segment of segments) {
    if (current.length && segment.start - start >= span) {
      windows.push({ start, end, segments: current });
      current = [];
    }
    if (!current.length) {
      start = segment.start;
      end = segment.start + segment.dur;
    } else {
      end = Math.max(end, segment.start + segment.dur);
    }
    current.push(segment);
  }
  if (current.length) windows.push({ start, end, segments: current });

  return mergeTinyWindows(windows, span);
}

export function chaptersForWindow(chapters: Chapter[], start: number, end: number): Chapter[] {
  return chapters
    .filter((chapter) => chapter.end_time > start && chapter.start_time < end)
    .map((chapter) => ({
      ...chapter,
      start_time: Math.max(chapter.start_time, start),
      end_time: Math.min(chapter.end_time, end),
    }))
    .filter((chapter) => chapter.end_time > chapter.start_time);
}
