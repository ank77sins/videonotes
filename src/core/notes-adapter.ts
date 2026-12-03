import type { Masterpack } from "./types";
import type { NotesBlock, NotesDocument, NotesSection, NotesSubsection, QuizItem } from "../lib/types";
import { formatTimestamp } from "../lib/youtube/url";
import { stripModelTokens } from "./notes/prose-cleaner";
import { lineToQuestion } from "./segment/question-bank";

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

/** Heading that opens the question-bank part of the document. */
export const QUESTION_BANK_HEADING = "Question Bank";

// Multi-part videos prefix each chapter with "Part 2: ", so match the bank
// heading with an optional part prefix.
const QUESTION_BANK_TITLE = /^(?:part\s*\d+\s*:\s*)?question\s*bank$/i;
const QB_QUESTION_HEADING = /^Q\s*(\d+)\s*[.):]\s*(.+)$/i;
const QB_OPTION = /^([A-D])\s*[).:]\s*(.+)$/i;
const QB_ANSWER = /^answer\s*[:\-]\s*(.+)$/i;
const OPTION_LEADING = /^[A-D]\)\s+/;

/**
 * Reads the "## Question Bank" section the prompt asks for into structured
 * quiz items. Each "### Q<n>. <question> [m:ss]" heading is one question; its
 * option bullets and answer bullet follow underneath.
 */
export function extractQuestionBank(parsed: ProseSection[]): QuizItem[] {
  const items: QuizItem[] = [];
  for (const section of parsed) {
    if (!QUESTION_BANK_TITLE.test(section.heading)) continue;
    for (const sub of section.subsections) {
      const heading = QB_QUESTION_HEADING.exec(sub.heading);
      if (!heading) continue;
      const q = cleanInline(heading[2]);
      const options: string[] = [];
      let answer = "";
      for (const bullet of sub.bullets) {
        const ans = QB_ANSWER.exec(bullet);
        if (ans) {
          answer = cleanInline(ans[1]);
          continue;
        }
        const option = QB_OPTION.exec(bullet);
        if (option) options.push(`${option[1].toUpperCase()}) ${cleanInline(option[2])}`);
      }
      if (!q) continue;
      // A block with neither options nor an answer is a stray heading, not a
      // question the teacher asked.
      if (!options.length && !answer) continue;
      items.push({ q, options, answer, timestamp: sub.timestamp });
    }
  }
  return items;
}

/**
 * Rebuilds the question bank from the deterministic masterpack chapter. Used
 * when the model did not return a Question Bank section, so the practice paper
 * is never missing.
 */
export function questionBankFromMasterpack(mp: Masterpack): QuizItem[] {
  const items: QuizItem[] = [];
  const seen = new Set<string>();
  // Long videos are split into parts, so several chapters may be banks
  // ("Question Bank", "Part 2: Question Bank", "Part 3: Question Bank").
  for (const chapter of mp.outline) {
    if (!QUESTION_BANK_TITLE.test(chapter.chapter.trim())) continue;
    for (const subtopic of chapter.subtopics) {
      for (const point of subtopic.keyPoints) {
        const parsed = lineToQuestion(point, subtopic.timeRange[0]);
        if (!parsed || !parsed.q) continue;
        const key = parsed.q.toLowerCase().replace(/\s+/g, " ").trim();
        if (seen.has(key)) continue;
        seen.add(key);
        items.push({
          q: parsed.q,
          options: parsed.options.map((option, index) => {
            const letter = String.fromCharCode(65 + index);
            return OPTION_LEADING.test(option) ? option : `${letter}) ${option}`;
          }),
          answer: parsed.answer,
          timestamp: parsed.start,
        });
      }
    }
  }
  return items;
}

/**
 * Keeps the notes to a readable number of topics. The model is asked for at
 * most 15 sections, but if it over-splits, the least substantial sections are
 * merged into their neighbour so no fact is lost and the document stays
 * scannable instead of becoming 128 fragments.
 */
function limitSections(sections: NotesSection[], max = 15): NotesSection[] {
  const out = sections.map((section) => ({ ...section }));
  while (out.length > max) {
    let smallest = 0;
    let smallestWeight = Number.POSITIVE_INFINITY;
    for (let i = 0; i < out.length; i++) {
      const section = out[i];
      const weight =
        section.bullets.length +
        (section.subsections?.reduce((sum, sub) => sum + sub.blocks.length, 0) ?? 0);
      // Never merge the first section away; it usually opens the lecture.
      if (i === 0) continue;
      if (weight < smallestWeight) {
        smallestWeight = weight;
        smallest = i;
      }
    }
    if (smallest === 0) break;
    const target = out[smallest - 1];
    const victim = out[smallest];
    target.blocks = [...(target.blocks ?? []), ...(victim.blocks ?? [])];
    target.bullets = [...target.bullets, ...victim.bullets];
    if (victim.subsections?.length) {
      target.subsections = [...(target.subsections ?? []), ...victim.subsections];
    }
    out.splice(smallest, 1);
  }
  return out;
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

  // The prompt writes the question bank as its own section. Pull it out first
  // so it becomes a standalone part of the document, not a topic of notes. If
  // the model left it out, rebuild it from the deterministic masterpack bank.
  const bankItems = extractQuestionBank(parsed);
  if (!bankItems.length) bankItems.push(...questionBankFromMasterpack(mp));
  const questionSection: NotesSection | null = bankItems.length
    ? {
        heading: QUESTION_BANK_HEADING,
        part: "questions",
        bullets: bankItems.map((item) => item.q),
        blocks: [{ type: "quiz", items: bankItems }],
      }
    : null;

  for (const section of parsed) {
    if (QUESTION_BANK_TITLE.test(section.heading)) continue;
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

  // Keep the notes to a scannable number of real topics. The question bank is
  // not part of this: it has its own part and is never merged away.
  const notesSections = limitSections(sections);

  return {
    title: mp.title,
    summary: summary || `Study notes for ${mp.title}.`,
    sections: questionSection ? [questionSection, ...notesSections] : notesSections,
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
    (section) =>
      section.part !== "revision" &&
      section.part !== "questions" &&
      !/^key takeaways$/i.test(section.heading),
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

  const notesSections = mp.outline
    .filter((chapter) => !QUESTION_BANK_TITLE.test(chapter.chapter.trim()))
    .map((chapter) => ({
      heading: chapter.chapter,
      timestamp: chapter.timeRange[0],
      bullets: [],
      blocks: chapter.subtopics.flatMap((subtopic) => [
        { type: "para" as const, text: `${subtopic.title} [${formatTimestamp(subtopic.timeRange[0])}]` },
        { type: "bullets" as const, items: subtopic.keyPoints },
      ]),
    }));

  const bank = questionBankFromMasterpack(mp);
  const sections: NotesSection[] = bank.length
    ? [
        {
          heading: QUESTION_BANK_HEADING,
          part: "questions" as const,
          bullets: bank.map((item) => item.q),
          blocks: [{ type: "quiz" as const, items: bank }],
        },
        ...notesSections,
      ]
    : notesSections;

  return {
    title: mp.title,
    summary: `Study notes for ${mp.title}. ${mp.outline.length} chapters condensed from ${mp.compression.originalChars.toLocaleString()} characters (${mp.compression.savings} saved before the AI step).`,
    sections,
    keyTakeaways: fallbackTakeaways(mp),
  };
}
