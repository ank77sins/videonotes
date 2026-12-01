import type { DraftChapter } from "../segment/cluster";
import type { Config } from "../config/defaults";
import { sleep } from "../config/cpu-guard";
import type { LocalModel } from "./model-loader";

export interface EnrichContext {
  model: LocalModel;
  config: Config;
  passes: number;
  onProgress?: (pass: number, total: number, note?: string) => void;
}

export interface EnrichResult {
  chapters: DraftChapter[];
  passesRun: number;
  notes: string[];
  beforeChars: number;
  afterChars: number;
}

const PASS_INSTRUCTIONS: string[] = [
  [
    "Rewrite each numbered line into clean study-note prose.",
    "Remove all meta-commentary about the video itself (phrases like 'as I mentioned', 'let me show you', 'so here we have', 'next we will look at').",
    "Remove filler and repetition. Preserve every fact, name, date and number.",
  ].join(" "),
  [
    "Improve each numbered line for coherence.",
    "Merge lines that repeat the same idea. Promote important details. Preserve all facts.",
    "Output one line per input line.",
  ].join(" "),
  [
    "Compress each numbered line to cheatsheet density.",
    "Every line must carry a distinct fact. Remove connective tissue. Preserve all entities, dates and numbers.",
  ].join(" "),
];

function truncate(text: string, limit: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1)}…`;
}

function charCount(chapters: DraftChapter[]): number {
  let total = 0;
  for (const chapter of chapters) {
    total += chapter.chapter.length;
    for (const subtopic of chapter.subtopics) {
      total += subtopic.title.length;
      for (const point of subtopic.keyPoints) total += point.length;
    }
  }
  return total;
}

function parseLines(raw: string): Map<number, string> {
  const out = new Map<number, string>();
  for (const line of raw.split("\n")) {
    const match = /^\s*§?\s*(\d+)\s*[|:]\s*(.+)$/.exec(line);
    if (!match) continue;
    const id = Number(match[1]);
    const text = match[2].trim();
    if (Number.isInteger(id) && text) out.set(id, text);
  }
  return out;
}

function cloneChapters(chapters: DraftChapter[]): DraftChapter[] {
  return chapters.map((chapter) => ({
    ...chapter,
    subtopics: chapter.subtopics.map((subtopic) => ({
      ...subtopic,
      keyPoints: [...subtopic.keyPoints],
      allMentions: subtopic.allMentions.map((mention) => ({ ...mention })),
    })),
  }));
}

async function runPass(chapters: DraftChapter[], ctx: EnrichContext, passIndex: number): Promise<number> {
  const instruction = PASS_INSTRUCTIONS[Math.min(passIndex, PASS_INSTRUCTIONS.length - 1)];
  let changed = 0;
  const totalChapters = chapters.length;

  for (let ci = 0; ci < totalChapters; ci++) {
    const chapter = chapters[ci];
    const refs: { sub: number; point: number; text: string }[] = [];
    chapter.subtopics.forEach((subtopic, si) => {
      subtopic.keyPoints.forEach((point, pi) => {
        if (point.trim().length >= 12) refs.push({ sub: si, point: pi, text: point });
      });
    });
    if (!refs.length) continue;

    const prompt = [
      instruction,
      "Keep the exact prefix format §N| on every line. Output one line per input line, in the same order. Do not add notes.",
      "",
      ...refs.map((ref, i) => `§${i}|${truncate(ref.text, 400)}`),
    ].join("\n");

    try {
      const raw = await ctx.model.session.prompt(prompt, {
        maxTokens: Math.min(2048, 60 + refs.reduce((sum, ref) => sum + ref.text.length, 0)),
        temperature: passIndex === 0 ? 0.2 : 0.1,
      });
      const rewritten = parseLines(raw);
      if (rewritten.size >= Math.ceil(refs.length * 0.6)) {
        refs.forEach((ref, i) => {
          const text = rewritten.get(i);
          if (!text || text.length < 3) return;
          chapters[ci].subtopics[ref.sub].keyPoints[ref.point] = text;
          changed++;
        });
      }
    } catch {
      // keep original text on any failure
    }

    ctx.onProgress?.(passIndex + 1, ctx.passes, `pass ${passIndex + 1}/${ctx.passes} chapter ${ci + 1}/${totalChapters}`);
    if (ctx.config.batchPauseMs > 0) await sleep(ctx.config.batchPauseMs);
  }

  return changed;
}

export async function enrichOutline(outline: DraftChapter[], ctx: EnrichContext): Promise<EnrichResult> {
  const chapters = cloneChapters(outline);
  const notes: string[] = [];
  const beforeChars = charCount(chapters);
  const passes = Math.max(0, Math.min(3, Math.floor(ctx.passes)));

  let passesRun = 0;
  for (let pass = 0; pass < passes; pass++) {
    const changed = await runPass(chapters, ctx, pass);
    passesRun++;
    notes.push(`Enrichment pass ${pass + 1}/${passes}: rewrote ${changed} lines.`);
  }

  const afterChars = charCount(chapters);
  return { chapters, passesRun, notes, beforeChars, afterChars };
}
