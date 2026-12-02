import type { Masterpack } from "./types";
import type { NotesBlock, NotesDocument, NotesSection, NotesSubsection, QuizItem } from "../lib/types";
import { formatTimestamp } from "../lib/youtube/url";
import { stripModelTokens } from "./notes/prose-cleaner";

function cleanInline(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`(.+?)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function parseTimestampTag(line: string): { text: string; timestamp?: number } {
  const match = /^(.*?)\s*\[(\d{1,2}(?::\d{2}){1,2})(?:\s*-\s*[^\]]+)?\]\s*$/.exec(line.trim());
  if (!match) return { text: cleanInline(line) };
  const parts = match[2].split(":").map(Number);
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return { text: cleanInline(match[1]), timestamp: seconds };
}

export interface ProseSection {
  heading: string;
  timestamp?: number;
  paragraphs: string[];
  bullets: string[];
  subsections: { heading: string; timestamp?: number; bullets: string[] }[];
}

export function parseProseMarkdown(markdown: string): ProseSection[] {
  const lines = stripModelTokens(markdown).replace(/\r\n/g, "\n").split("\n");
  const sections: ProseSection[] = [];
  let current: ProseSection | null = null;
  let currentSub: { heading: string; timestamp?: number; bullets: string[] } | null = null;
  let paragraph: string[] = [];
  let lastTopBullet: { container: string[]; text: string; timestamp?: number } | null = null;

  const flushParagraph = () => {
    if (!paragraph.length) return;
    const text = cleanInline(paragraph.join(" "));
    paragraph = [];
    if (!text) return;
    if (!current) {
      current = { heading: "Overview", paragraphs: [], bullets: [], subsections: [] };
      sections.push(current);
    }
    if (currentSub) currentSub.bullets.push(text);
    else current.paragraphs.push(text);
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) {
      flushParagraph();
      continue;
    }

    const h1 = /^#\s+(.+)$/.exec(line);
    if (h1) {
      flushParagraph();
      continue;
    }

    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2) {
      flushParagraph();
      const parsed = parseTimestampTag(h2[1]);
      if (/^key takeaways$/i.test(parsed.text)) {
        current = { heading: "Key takeaways", paragraphs: [], bullets: [], subsections: [] };
      } else {
        current = { heading: parsed.text, timestamp: parsed.timestamp, paragraphs: [], bullets: [], subsections: [] };
      }
      currentSub = null;
      sections.push(current);
      continue;
    }

    const h3 = /^###\s+(.+)$/.exec(line);
    if (h3) {
      flushParagraph();
      if (!current) {
        current = { heading: "Overview", paragraphs: [], bullets: [], subsections: [] };
        sections.push(current);
      }
      const parsed = parseTimestampTag(h3[1]);
      currentSub = { heading: parsed.text, timestamp: parsed.timestamp, bullets: [] };
      current.subsections.push(currentSub);
      continue;
    }

    const indent = raw.length - raw.trimStart().length;
    const bullet = /^[-*]\s+(.+)$/.exec(line.trim());
    if (bullet) {
      flushParagraph();
      if (!current) {
        current = { heading: "Overview", paragraphs: [], bullets: [], subsections: [] };
        sections.push(current);
      }
      const parsedBullet = parseTimestampTag(bullet[1]);
      const text = parsedBullet.text;

      if (indent >= 2 && currentSub) {
        currentSub.bullets.push(text);
        continue;
      }

      if (indent >= 2 && !currentSub && lastTopBullet) {
        const container = lastTopBullet.container;
        const index = container.lastIndexOf(lastTopBullet.text);
        if (index !== -1) container.splice(index, 1);
        currentSub = { heading: lastTopBullet.text, timestamp: lastTopBullet.timestamp, bullets: [] };
        current.subsections.push(currentSub);
        currentSub.bullets.push(text);
        continue;
      }

      currentSub = null;
      const container = current.bullets;
      container.push(text);
      lastTopBullet = { container, text, timestamp: parsedBullet.timestamp };
      continue;
    }

    paragraph.push(line.trim());
  }
  flushParagraph();

  return sections.filter(
    (section) => section.paragraphs.length || section.bullets.length || section.subsections.length,
  );
}

function baseNotes(mp: Masterpack, prose: string): NotesDocument {
  const parsed = parseProseMarkdown(prose);
  const takeaways = parsed
    .filter((section) => /^key takeaways$/i.test(section.heading))
    .flatMap((section) => section.bullets);
  return {
    title: mp.title,
    summary: `Study material for ${mp.title}.`,
    sections: [],
    keyTakeaways: takeaways.length ? takeaways : fallbackTakeaways(mp),
  };
}

const QUIZ_OPTION = /^\s*(?:[-*]\s*)?\(?([A-Da-d])[).:]\s+(.+)$/;
const QUIZ_QUESTION = /^\s*(?:#{2,4}\s*)?(?:\*\*)?(?:Q(?:uestion)?\s*)?(\d{1,2})[).:]\s*(.+?)(?:\*\*)?\s*$/i;
const QUIZ_ANSWER = /^\s*(?:answer|correct answer|ans)\s*[:\-]?\s*\(?([A-Da-d])\)?/i;

/** Parses the quiz markdown contract the prompt asks for into structured items. */
export function parseQuizMarkdown(markdown: string): QuizItem[] {
  const lines = stripModelTokens(markdown).replace(/\r\n/g, "\n").split("\n");
  const items: QuizItem[] = [];
  let current: QuizItem | null = null;

  const flush = () => {
    if (current && current.q && current.options.length >= 2 && current.answer) {
      items.push(current);
    }
    current = null;
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const question = QUIZ_QUESTION.exec(line);
    if (question) {
      flush();
      current = { q: cleanInline(question[2]), options: [], answer: "" };
      continue;
    }
    if (!current) continue;
    const answer = QUIZ_ANSWER.exec(line);
    if (answer) {
      current.answer = answer[1].toUpperCase();
      continue;
    }
    const option = QUIZ_OPTION.exec(line);
    if (option) {
      current.options.push(`${option[1].toUpperCase()}) ${cleanInline(option[2])}`);
    }
  }
  flush();
  return items;
}

/** Parses "- Q: question — A: answer" flashcard lines. */
export function parseFlashcards(markdown: string): { q: string; a: string }[] {
  const lines = stripModelTokens(markdown).replace(/\r\n/g, "\n").split("\n");
  const cards: { q: string; a: string }[] = [];
  for (const raw of lines) {
    const match = /^\s*[-*]\s*(?:Q|Question)\s*[:\-]\s*(.+?)\s*[—–-]\s*(?:A|Answer)\s*[:\-]\s*(.+)$/i.exec(raw.trim());
    if (match) {
      const q = cleanInline(match[1]);
      const a = cleanInline(match[2]);
      if (q && a) cards.push({ q, a });
    }
  }
  return cards;
}

function proseToNotes(prose: string, mp: Masterpack, format?: string): NotesDocument {
  const normalizedFormat = (format ?? "").toLowerCase();

  if (normalizedFormat === "quiz") {
    const items = parseQuizMarkdown(prose);
    if (items.length) {
      const notes = baseNotes(mp, prose);
      notes.sections = [
        {
          heading: "Multiple-choice quiz",
          blocks: [{ type: "quiz", items }],
          bullets: [],
        },
      ];
      return notes;
    }
  }

  if (normalizedFormat === "flashcards") {
    const items = parseFlashcards(prose);
    if (items.length) {
      const notes = baseNotes(mp, prose);
      notes.sections = [
        {
          heading: "Flashcards",
          blocks: [{ type: "flashcards", items }],
          bullets: [],
        },
      ];
      return notes;
    }
  }

  const parsed = parseProseMarkdown(prose);
  const sections: NotesSection[] = [];
  let summary = "";
  const takeaways: string[] = [];

  for (const section of parsed) {
    if (/^key takeaways$/i.test(section.heading)) {
      takeaways.push(...section.bullets);
      continue;
    }

    const blocks: NotesBlock[] = [];
    if (section.paragraphs.length) blocks.push({ type: "para", text: section.paragraphs.join("\n\n") });

    const subsections: NotesSubsection[] = section.subsections.map((sub) => ({
      heading: sub.heading,
      blocks: [{ type: "bullets", items: sub.bullets }],
    }));

    if (!summary) summary = section.paragraphs[0] ?? "";

    sections.push({
      heading: section.heading,
      timestamp: section.timestamp,
      bullets: section.bullets,
      blocks,
      subsections: subsections.length ? subsections : undefined,
    });
  }

  // Safety net: if the model produced a section with no facts (only an intro
  // sentence), fill it from the masterpack so the PDF never has empty topics.
  let chapterCursor = 0;
  for (const section of sections) {
    if (section.bullets.length || (section.subsections?.length ?? 0) > 0) {
      chapterCursor++;
      continue;
    }
    const byTime =
      section.timestamp !== undefined
        ? mp.outline.find(
            (chapter) =>
              section.timestamp! >= chapter.timeRange[0] && section.timestamp! <= chapter.timeRange[1],
          )
        : undefined;
    const chapter = byTime ?? mp.outline[chapterCursor] ?? mp.outline[mp.outline.length - 1];
    chapterCursor++;
    if (!chapter) continue;
    const facts = chapter.subtopics
      .flatMap((subtopic) => subtopic.keyPoints)
      .map((point) => point.trim())
      .filter(Boolean)
      .slice(0, 6);
    if (!facts.length) continue;
    section.bullets = facts;
    section.blocks = [...(section.blocks ?? []), { type: "bullets", items: facts }];
  }

  return {
    title: mp.title,
    summary: summary || `Study notes for ${mp.title}.`,
    sections,
    keyTakeaways: takeaways.length ? takeaways : fallbackTakeaways(mp),
  };
}

function fallbackTakeaways(mp: Masterpack): string[] {
  const points: string[] = [];
  for (const chapter of mp.outline) {
    for (const subtopic of chapter.subtopics) {
      const point = subtopic.keyPoints[0];
      if (point) points.push(`${subtopic.title}: ${point}`);
      if (points.length >= 5) return points;
    }
  }
  return points;
}

export function masterpackToNotes(mp: Masterpack, prose?: string, format?: string): NotesDocument {
  if (prose && prose.trim()) {
    const notes = proseToNotes(prose, mp, format);
    if (notes.sections.length) return notes;
  }

  const sections: NotesSection[] = mp.outline.map((chapter) => ({
    heading: chapter.chapter,
    timestamp: chapter.timeRange[0],
    bullets: [],
    blocks: chapter.subtopics.flatMap((subtopic) => [
      { type: "para" as const, text: `${subtopic.title} [${formatTimestamp(subtopic.timeRange[0])}]` },
      { type: "bullets" as const, items: subtopic.keyPoints },
    ]),
  }));

  return {
    title: mp.title,
    summary: `Study notes for ${mp.title}. ${mp.outline.length} chapters condensed from ${mp.compression.originalChars.toLocaleString()} characters (${mp.compression.savings} saved before the AI step).`,
    sections,
    keyTakeaways: fallbackTakeaways(mp),
  };
}
