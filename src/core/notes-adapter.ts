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

      // A bullet after an "###" heading belongs to that subsection until the
      // next heading, whether or not the model indented it.
      if (currentSub) {
        currentSub.bullets.push(text);
        continue;
      }

      if (indent >= 2 && lastTopBullet) {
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
    if (section.bullets.length) blocks.push({ type: "bullets", items: section.bullets });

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

/** Heading that opens the topic-wise revision part of the document. */
export const REVISION_HEADING = "Topic-wise Revision Cheatsheet";

const OPTION_LINE = /^[A-Da-d][).]\s+\S/;
const ANSWER_LINE = /^\**\s*(?:answer|correct answer|ans)\s*[:\-]\s*(.+?)\**$/i;
const QUESTION_LINE = /^\**\s*Q\s*[:\-]\s*(.+?)\**$/i;

function dedupe(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const text = item.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

/**
 * Condenses one notes section into revision lines: facts stay, MCQ option lists
 * collapse into "Q: … → Answer: …" so the cheatsheet is scannable.
 *
 * Paragraphs are deliberately excluded: the revision part must be scannable,
 * and copying the paragraphs is what made Part 2 a duplicate of Part 1.
 */
function condenseSection(section: NotesSection, limit = 8): string[] {
  const out: string[] = [];
  let pendingQuestion: string | null = null;

  const handleBullet = (raw: string) => {
    const item = raw.replace(/\s+/g, " ").trim();
    if (!item) return;
    const answer = ANSWER_LINE.exec(item);
    if (answer && pendingQuestion) {
      out.push(`${pendingQuestion} → ${answer[1].replace(/\s+/g, " ").trim()}`);
      pendingQuestion = null;
      return;
    }
    if (pendingQuestion && OPTION_LINE.test(item)) return;
    out.push(item);
  };

  const blocks = section.blocks?.length
    ? section.blocks
    : section.bullets.length
      ? ([{ type: "bullets", items: section.bullets }] as NotesBlock[])
      : [];

  for (const block of blocks) {
    if (block.type === "para") {
      for (const line of block.text.split(/\n{2,}/)) {
        const text = line.replace(/\s+/g, " ").trim();
        if (!text) continue;
        const question = QUESTION_LINE.exec(text);
        if (question) {
          pendingQuestion = `Q: ${question[1].replace(/\s+/g, " ").trim()}`;
        }
      }
    } else if (block.type === "bullets") {
      block.items.forEach(handleBullet);
    } else if (block.type === "steps") {
      block.items.forEach((item, index) => out.push(`${index + 1}. ${item}`));
    } else if (block.type === "tip") {
      out.push(`★ ${block.text}`);
    }
  }

  if (pendingQuestion) out.push(pendingQuestion);

  for (const sub of section.subsections ?? []) {
    const facts = sub.blocks.flatMap((block) => (block.type === "bullets" ? block.items : []));
    if (facts.length && sub.heading) out.push(`**${sub.heading}**`);
    facts.forEach(handleBullet);
  }

  return dedupe(out).slice(0, limit);
}

/**
 * Builds the second part of the document: a topic-wise revision cheatsheet
 * condensed from the notes just written. It is derived locally so it always
 * covers every topic, independent of how many API parts the notes took.
 */
export function buildRevisionSections(notes: NotesDocument): NotesSection[] {
  const source = notes.sections.filter(
    (section) => section.part !== "revision" && !/^key takeaways$/i.test(section.heading),
  );
  const sections: NotesSection[] = [];
  const seen = new Set<string>();
  for (const section of source) {
    const facts = condenseSection(section).filter((fact) => {
      const key = fact.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (!facts.length) continue;
    sections.push({
      heading: section.heading,
      timestamp: section.timestamp,
      part: "revision",
      bullets: facts,
      blocks: [{ type: "bullets", items: facts }],
    });
  }
  return sections;
}

/**
 * Appends the topic-wise revision part to a document. Structured formats
 * (quiz, flashcards) are left untouched: they are not prose documents.
 */
export function appendRevisionPart(notes: NotesDocument, format?: string): NotesDocument {
  const normalized = (format ?? "").toLowerCase();
  if (normalized === "quiz" || normalized === "flashcards") return notes;
  if (notes.sections.some((section) => section.part === "revision")) return notes;
  const revision = buildRevisionSections(notes);
  if (!revision.length) return notes;
  return { ...notes, sections: [...notes.sections, ...revision] };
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
