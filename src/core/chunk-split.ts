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

export function chaptersForWindow(chapters: Chapter[], start: number, end: number): Chapter[] {  return chapters
    .filter((chapter) => chapter.end_time > start && chapter.start_time < end)
    .map((chapter) => ({
      ...chapter,
      start_time: Math.max(chapter.start_time, start),
      end_time: Math.min(chapter.end_time, end),
    }))
    .filter((chapter) => chapter.end_time > chapter.start_time);
}

export function splitWindowInHalf(window: TimeWindow): [TimeWindow, TimeWindow] | null {
  if (window.segments.length < 2) return null;
  const mid = (window.start + window.end) / 2;
  const left: TranscriptSegment[] = [];
  const right: TranscriptSegment[] = [];
  for (const segment of window.segments) {
    if (segment.start < mid) left.push(segment);
    else right.push(segment);
  }
  if (!left.length || !right.length) {
    const half = Math.ceil(window.segments.length / 2);
    left.length = 0;
    right.length = 0;
    window.segments.slice(0, half).forEach((s) => left.push(s));
    window.segments.slice(half).forEach((s) => right.push(s));
  }
  if (!left.length || !right.length) return null;

  const make = (segments: TranscriptSegment[]): TimeWindow => {
    const start = segments[0].start;
    const end = segments.reduce((max, s) => Math.max(max, s.start + s.dur), start);
    return { start, end, segments };
  };
  return [make(left), make(right)];
}
