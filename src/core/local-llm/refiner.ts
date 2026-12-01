import type { DraftChapter } from "../segment/cluster";
import type { Config } from "../config/defaults";
import { sleep } from "../config/cpu-guard";
import { detectLanguageWithConfidence, normalizeLang } from "../fetch/language-detect";
import type { LocalModel } from "./model-loader";

export interface RefineContext {
  model: LocalModel;
  config: Config;
  targetLang?: string;
  sourceLang?: string;
  onProgress?: (fraction: number, note?: string) => void;
}

export interface RefineResult {
  chapters: DraftChapter[];
  refined: boolean;
  translated: boolean;
  translationFailed: boolean;
  notes: string[];
}

const GENERIC_TITLE = /^(part|section|chapter)\s+\d+$/i;
const MAX_CHAPTERS = 20;
const MAX_TITLE_WORDS = 7;

function truncate(text: string, limit: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length <= limit ? clean : `${clean.slice(0, limit - 1)}…`;
}

function cleanTitle(raw: string): string | null {
  const line = raw
    .replace(/^[\s\d.)\-*#"']+/, "")
    .replace(/["'`]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!line || line.length < 3 || line.length > 80) return null;
  const words = line.split(" ").slice(0, MAX_TITLE_WORDS).join(" ");
  return words;
}

function genericTitleCount(chapters: DraftChapter[]): number {
  let count = 0;
  for (const chapter of chapters) {
    if (GENERIC_TITLE.test(chapter.chapter.trim())) count++;
    for (const subtopic of chapter.subtopics) {
      if (GENERIC_TITLE.test(subtopic.title.trim())) count++;
    }
  }
  return count;
}

async function improveTitles(chapters: DraftChapter[], ctx: RefineContext): Promise<{ chapters: DraftChapter[]; changed: number }> {
  let changed = 0;
  const total = Math.min(chapters.length, MAX_CHAPTERS);

  for (let index = 0; index < total; index++) {
    const chapter = chapters[index];
    const generic = chapter.subtopics.filter((subtopic) => GENERIC_TITLE.test(subtopic.title.trim()));
    const chapterGeneric = GENERIC_TITLE.test(chapter.chapter.trim());
    if (!generic.length && !chapterGeneric) {
      ctx.onProgress?.((index + 1) / total, "titles already specific");
      continue;
    }

    const items = [
      ...(chapterGeneric ? [{ kind: "chapter" as const, text: chapter.chapter }] : []),
      ...generic.map((subtopic) => ({ kind: "subtopic" as const, text: subtopic.title })),
    ];

    const prompt = [
      "You write short, specific section titles for study notes.",
      "For each numbered input, reply with a title of at most 6 words.",
      "Reply with one title per line, in the same order, no numbering, no quotes.",
      "",
      ...items.map((item, i) => `${i + 1}. ${item.text}`),
    ].join("\n");

    try {
      const raw = await ctx.model.session.prompt(prompt, { maxTokens: 60 * items.length + 40, temperature: 0.3 });
      const lines = raw
        .split("\n")
        .map((line) => cleanTitle(line))
        .filter((line): line is string => Boolean(line));

      if (lines.length >= items.length) {
        let cursor = 0;
        if (chapterGeneric) {
          const title = lines[cursor++];
          if (title) {
            chapters[index] = { ...chapters[index], chapter: title };
            changed++;
          }
        }
        const nextSubtopics = chapter.subtopics.map((subtopic) => {
          if (!GENERIC_TITLE.test(subtopic.title.trim())) return subtopic;
          const title = lines[cursor++];
          if (!title) return subtopic;
          changed++;
          return { ...subtopic, title };
        });
        chapters[index] = { ...chapters[index], subtopics: nextSubtopics };
      }
    } catch {
      // keep original titles on any failure
    }

    ctx.onProgress?.((index + 1) / total, "titles");
    if (ctx.config.batchPauseMs > 0) await sleep(ctx.config.batchPauseMs);
  }

  return { chapters, changed };
}

interface LineRef {
  kind: "chapter" | "subtopic" | "point";
  chapterIdx: number;
  subIdx?: number;
  pointIdx?: number;
  text: string;
}

function collectLines(chapters: DraftChapter[]): LineRef[] {
  const lines: LineRef[] = [];
  chapters.forEach((chapter, chapterIdx) => {
    lines.push({ kind: "chapter", chapterIdx, text: chapter.chapter });
    chapter.subtopics.forEach((subtopic, subIdx) => {
      lines.push({ kind: "subtopic", chapterIdx, subIdx, text: subtopic.title });
      subtopic.keyPoints.forEach((point, pointIdx) => {
        lines.push({ kind: "point", chapterIdx, subIdx, pointIdx, text: point });
      });
    });
  });
  return lines;
}

function applyTranslated(chapters: DraftChapter[], refs: LineRef[], translated: Map<number, string>): number {
  let applied = 0;
  refs.forEach((ref, index) => {
    const text = translated.get(index);
    if (!text) return;
    const chapter = chapters[ref.chapterIdx];
    if (ref.kind === "chapter") {
      chapters[ref.chapterIdx] = { ...chapter, chapter: text };
    } else if (ref.kind === "subtopic" && ref.subIdx !== undefined) {
      const subtopics = chapter.subtopics.map((subtopic, i) => (i === ref.subIdx ? { ...subtopic, title: text } : subtopic));
      chapters[ref.chapterIdx] = { ...chapter, subtopics };
    } else if (ref.kind === "point" && ref.subIdx !== undefined && ref.pointIdx !== undefined) {
      const subtopics = chapter.subtopics.map((subtopic, i) =>
        i === ref.subIdx
          ? { ...subtopic, keyPoints: subtopic.keyPoints.map((point, j) => (j === ref.pointIdx ? text : point)) }
          : subtopic,
      );
      chapters[ref.chapterIdx] = { ...chapter, subtopics };
    }
    applied++;
  });
  return applied;
}

async function translateChapters(
  chapters: DraftChapter[],
  ctx: RefineContext,
  targetLang: string,
  strict = false,
): Promise<number> {
  let appliedTotal = 0;
  const total = Math.min(chapters.length, MAX_CHAPTERS);

  for (let index = 0; index < total; index++) {
    const refs = collectLines([chapters[index]]).map((ref) => ({ ...ref, chapterIdx: 0 }));
    if (!refs.length) continue;

    const header = strict
      ? `You are translating the following from ${ctx.sourceLang ?? "the source language"} to ${targetLang}. Every sentence in your output must be in ${targetLang}. Preserve proper nouns. Translate each numbered line into ${targetLang}.`
      : `Translate each numbered line into ${targetLang}.`;
    const prompt = [
      header,
      "Keep the exact prefix format §N| on every line.",
      "Output one line per input line, in the same order. Do not add notes.",
      "",
      ...refs.map((ref, i) => `§${i}|${truncate(ref.text, 400)}`),
    ].join("\n");

    try {
      const raw = await ctx.model.session.prompt(prompt, {
        maxTokens: Math.min(2048, 60 + refs.reduce((sum, ref) => sum + ref.text.length, 0)),
        temperature: 0.1,
      });

      const translated = new Map<number, string>();
      for (const line of raw.split("\n")) {
        const match = /^\s*§?\s*(\d+)\s*[|:]\s*(.+)$/.exec(line);
        if (!match) continue;
        const id = Number(match[1]);
        const text = match[2].trim();
        if (Number.isInteger(id) && text) translated.set(id, text);
      }

      if (translated.size >= Math.ceil(refs.length * 0.6)) {
        appliedTotal += applyTranslated([chapters[index]], refs, translated);
      }
    } catch {
      // keep source text on failure
    }

    ctx.onProgress?.((index + 1) / total, "translating");
    if (ctx.config.batchPauseMs > 0) await sleep(ctx.config.batchPauseMs);
  }

  return appliedTotal;
}

export async function refineOutline(outline: DraftChapter[], ctx: RefineContext): Promise<RefineResult> {
  const chapters = outline.map((chapter) => ({
    ...chapter,
    subtopics: chapter.subtopics.map((subtopic) => ({ ...subtopic, keyPoints: [...subtopic.keyPoints] })),
  }));
  const notes: string[] = [];
  let refined = false;
  let translated = false;
  let translationFailed = false;

  const targetLang = ctx.targetLang?.trim();
  const needsTranslation =
    Boolean(targetLang) && Boolean(ctx.sourceLang) && normalizeLang(targetLang!) !== normalizeLang(ctx.sourceLang!);

  const sampleText = (): string =>
    chapters
      .flatMap((chapter) => [chapter.chapter, ...chapter.subtopics.flatMap((s) => [s.title, ...s.keyPoints])])
      .join(" ");

  if (needsTranslation && targetLang) {
    const applied = await translateChapters(chapters, ctx, targetLang);
    if (applied > 0) {
      translated = true;
      notes.push(`Translated ${applied} lines to ${targetLang}.`);
    } else {
      notes.push("Translation pass produced nothing usable; kept source text.");
    }

    const guess = detectLanguageWithConfidence(sampleText());
    if (normalizeLang(guess.lang) !== normalizeLang(targetLang) && guess.confidence >= 0.3) {
      notes.push(`Translation check found "${guess.lang}"; retrying with a stricter prompt.`);
      const retryApplied = await translateChapters(chapters, ctx, targetLang, true);
      if (retryApplied > 0) {
        translated = true;
        notes.push(`Stricter retry rewrote ${retryApplied} lines.`);
      }
      const second = detectLanguageWithConfidence(sampleText());
      if (normalizeLang(second.lang) !== normalizeLang(targetLang) && second.confidence >= 0.3) {
        translationFailed = true;
        notes.push(`Translation still looks like "${second.lang}"; the API prompt will translate.`);
      }
    }
  }

  if (genericTitleCount(chapters) > 0) {
    const result = await improveTitles(chapters, ctx);
    if (result.changed > 0) {
      refined = true;
      notes.push(`Rewrote ${result.changed} generic titles.`);
    }
  }

  return { chapters, refined, translated, translationFailed, notes };
}
