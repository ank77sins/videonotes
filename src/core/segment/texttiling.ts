import type { Chapter, EmbeddedBlock } from "../types";

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

function smooth(values: number[], radius = 2): number[] {
  return values.map((_, i) => {
    let sum = 0;
    let count = 0;
    for (let j = Math.max(0, i - radius); j <= Math.min(values.length - 1, i + radius); j++) {
      sum += values[j];
      count++;
    }
    return sum / Math.max(1, count);
  });
}

export const MIN_CHAPTER_SECONDS = 30;

export function textTiling(blocks: EmbeddedBlock[], maxChapters = 24): Chapter[] {
  if (blocks.length < 3) {
    return [
      {
        title: "",
        start_time: blocks[0]?.start ?? 0,
        end_time: blocks[blocks.length - 1]?.end ?? 0,
      },
    ];
  }

  const sims: number[] = [];
  for (let i = 0; i < blocks.length - 1; i++) sims.push(cosine(blocks[i].vector, blocks[i + 1].vector));
  const smoothed = smooth(sims);

  const mean = smoothed.reduce((a, b) => a + b, 0) / smoothed.length;
  const variance = smoothed.reduce((a, b) => a + (b - mean) ** 2, 0) / smoothed.length;
  const threshold = mean - Math.sqrt(variance) * 0.45;

  const boundaries: number[] = [];
  for (let i = 0; i < smoothed.length; i++) {
    if (smoothed[i] > threshold) continue;
    const left = smoothed[i - 1] ?? Number.POSITIVE_INFINITY;
    const right = smoothed[i + 1] ?? Number.POSITIVE_INFINITY;
    if (smoothed[i] <= left && smoothed[i] <= right) boundaries.push(i);
  }

  const cuts: number[] = [];
  let lastTime = blocks[0].start;
  for (const boundary of boundaries) {
    const time = blocks[boundary + 1].start;
    if (time - lastTime < MIN_CHAPTER_SECONDS) continue;
    cuts.push(boundary);
    lastTime = time;
  }

  while (cuts.length + 1 > maxChapters) {
    cuts.pop();
  }

  const chapters: Chapter[] = [];
  let startIndex = 0;
  for (const cut of cuts) {
    chapters.push({
      title: "",
      start_time: blocks[startIndex].start,
      end_time: blocks[cut].end,
    });
    startIndex = cut + 1;
  }
  chapters.push({
    title: "",
    start_time: blocks[startIndex].start,
    end_time: blocks[blocks.length - 1].end,
  });

  return chapters.filter((chapter) => chapter.end_time > chapter.start_time);
}

export function chaptersFromYouTube(chapters: Chapter[]): Chapter[] {
  return chapters
    .filter((chapter) => chapter.title && chapter.end_time > chapter.start_time)
    .map((chapter) => ({ ...chapter }));
}

export function timeChapters(blocks: EmbeddedBlock[], maxChapters = 12): Chapter[] {
  if (!blocks.length) return [];
  const start = blocks[0].start;
  const end = blocks[blocks.length - 1].end;
  const span = Math.max(1, end - start);
  const targetCount = Math.min(maxChapters, Math.max(1, Math.round(span / 360)));
  const chunk = span / targetCount;

  const chapters: Chapter[] = [];
  for (let i = 0; i < targetCount; i++) {
    const from = start + i * chunk;
    const to = i === targetCount - 1 ? end : start + (i + 1) * chunk;
    const inside = blocks.filter((block) => block.start >= from && block.start < to);
    if (!inside.length) continue;
    chapters.push({ title: "", start_time: inside[0].start, end_time: inside[inside.length - 1].end });
  }
  return chapters.length ? chapters : [{ title: "", start_time: start, end_time: end }];
}
