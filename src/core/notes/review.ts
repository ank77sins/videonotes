import type { NotesDocument, NotesSection } from "../../lib/types";
import { countTokens } from "../tokens";
import { notesToReviewText, reviewTextToNotes } from "./notes-text";
import { assessProse, stripModelTokens } from "./prose-cleaner";

/**
 * Final AI review pass.
 *
 * After the notes are formatted, the whole document is serialized to text and
 * sent back through the model chunk by chunk. The model fixes spelling and
 * grammar, corrects factual errors it knows about, flags uncertainty, and adds
 * exam-relevant detail — always marked with "★ Exam tip" so transcript facts
 * stay distinguishable.
 */

export const REVIEW_PROMPT_VERSION = "1.0.0";

export const REVIEW_PROMPT = `You are a meticulous exam-notes editor doing a FINAL quality pass on a study document.

You receive ONE PART of a larger notes document, written in Markdown. Improve it, then return the improved Markdown.

WHAT TO FIX
1. SPELLING & GRAMMAR: correct every typo, misspelling, wrong capitalisation and broken sentence. Keep proper nouns, act names and technical terms in their correct, standard spelling.
2. FACTUAL ERRORS: if a fact, year, name, Article number or definition is wrong, correct it using your own knowledge. If you are NOT confident a fact is right, do not silently change it — append " [verify]" to that bullet instead.
3. COMPLETENESS: if a topic is clearly missing a fact that the rest of the document implies, or a bullet is cut off, complete it. Do not invent whole new topics that are unrelated to the document.
4. EXAM VALUE: where it genuinely helps, add a short, high-yield exam point as a separate line:
   > ★ Exam tip: <one crisp, exam-relevant fact or memory hook>
   Add at most one exam tip per topic, and only when it adds real value. Never repeat a fact already in the bullets.
5. CONSISTENCY: make headings clear topic names; remove duplicated bullets; keep every heading and timestamp.
6. WEB EVIDENCE: when an EVIDENCE block is supplied, use it to confirm or correct facts. If evidence contradicts a bullet, fix the bullet. If a fact cannot be confirmed by the evidence and you are unsure, keep it but append " [verify]".

HARD RULES
- Return the SAME Markdown structure: "# title", "## topic [m:ss]", paragraphs, "- bullets", "1. steps", "> ★ Exam tip: ...", "| tables |", "### subheading", "## Key takeaways".
- PRESERVE QUESTION BLOCKS. If the document contains a question the teacher asked, written as "**Q: ...**" with option bullets "- A) ..." and an "- **Answer: ...**" bullet, keep it as a question block: keep the question, all its options and its answer. Never turn a question into a statement of fact, and never delete its options or answer.
- Keep every heading and every timestamp that is present. Never drop a whole topic.
- NEVER delete facts or bullets. You may fix and add, but every section must keep all its concrete facts (years, names, numbers, titles). Never collapse a section into one summary sentence.
- Do not add a preamble, an explanation, or a code fence. Output ONLY the corrected Markdown.
- Translate nothing: keep the document in its existing language.
- Never delete a correct fact to make room for a tip.`;

export interface ReviewChunkInput {
  text: string;
  index: number;
  total: number;
  /** Web evidence gathered for this chunk, when web verification is on. */
  evidence?: string;
}

export type ReviewRunner = (input: ReviewChunkInput) => Promise<string>;

export interface ReviewOptions {
  title: string;
  targetLang: string;
  depth: string;
  runChunk: ReviewRunner;
  /** Optional web-evidence gatherer; when set, web verification is active. */
  evidenceForChunk?: (input: ReviewChunkInput) => Promise<string | undefined> | string | undefined;
  /** Token ceiling per review request (default 12000, or 9000 with web evidence). */
  maxInputTokens?: number;
  onProgress?: (index: number, total: number) => void;
  onLog?: (message: string) => void;
}

const DEFAULT_MAX_INPUT_TOKENS = 12000;
/** Leaves room for the evidence block inside the 14000 hard cap. */
const DEFAULT_MAX_INPUT_TOKENS_WITH_EVIDENCE = 9000;

/** Splits the review text on "## " topic boundaries, then on lines if a topic is huge. */
export function chunkReviewText(text: string, maxTokens = DEFAULT_MAX_INPUT_TOKENS): string[] {
  const sections = text.split(/\n(?=##\s)/);
  const chunks: string[] = [];
  let buffer = "";

  const push = () => {
    if (buffer.trim()) chunks.push(buffer.trim());
    buffer = "";
  };

  for (const section of sections) {
    if (countTokens(section) > maxTokens) {
      push();
      let lineBuffer = "";
      for (const line of section.split("\n")) {
        const candidate = lineBuffer ? `${lineBuffer}\n${line}` : line;
        if (countTokens(candidate) > maxTokens && lineBuffer) {
          chunks.push(lineBuffer.trim());
          lineBuffer = line;
        } else {
          lineBuffer = candidate;
        }
      }
      if (lineBuffer.trim()) chunks.push(lineBuffer.trim());
      continue;
    }

    const candidate = buffer ? `${buffer}\n${section}` : section;
    if (countTokens(candidate) > maxTokens && buffer) {
      push();
      buffer = section;
    } else {
      buffer = candidate;
    }
  }
  push();
  return chunks.length ? chunks : [text];
}

function mergeSections(parts: NotesSection[][]): NotesSection[] {
  const merged: NotesSection[] = [];
  const byHeading = new Map<string, NotesSection>();
  for (const sections of parts) {
    for (const section of sections) {
      const key = section.heading.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const existing = byHeading.get(key);
      if (existing) {
        existing.blocks = [...(existing.blocks ?? []), ...(section.blocks ?? [])];
        existing.subsections = [...(existing.subsections ?? []), ...(section.subsections ?? [])];
        existing.bullets = [...existing.bullets, ...section.bullets];
      } else {
        const copy: NotesSection = { ...section };
        byHeading.set(key, copy);
        merged.push(copy);
      }
    }
  }
  return merged;
}

/**
 * Runs the review pass. Never throws: on any chunk failure it keeps the
 * original text for that chunk and records a warning, so a job can never be
 * lost to the review step.
 */
export async function reviewNotes(notes: NotesDocument, options: ReviewOptions): Promise<NotesDocument> {
  const maxInputTokens =
    options.maxInputTokens ??
    (options.evidenceForChunk ? DEFAULT_MAX_INPUT_TOKENS_WITH_EVIDENCE : DEFAULT_MAX_INPUT_TOKENS);
  const source = notesToReviewText(notes);
  const chunks = chunkReviewText(source, maxInputTokens);

  if (chunks.length === 0) return { ...notes, reviewed: false };

  const reviewedSections: NotesSection[][] = [];
  const takeaways: string[] = [];
  let summary = notes.summary;
  let failures = 0;
  let evidenceUsed = 0;

  for (let index = 0; index < chunks.length; index++) {
    options.onProgress?.(index, chunks.length);
    let text = chunks[index];
    const input: ReviewChunkInput = { text, index, total: chunks.length };

    if (options.evidenceForChunk) {
      try {
        const evidence = await options.evidenceForChunk(input);
        if (evidence && evidence.trim()) {
          input.evidence = evidence;
          evidenceUsed++;
        }
      } catch (error) {
        options.onLog?.(
          `[REVIEW] Web evidence for part ${index + 1}/${chunks.length} unavailable (${
            error instanceof Error ? error.message.slice(0, 100) : "error"
          }); using AI knowledge only.`,
        );
      }
    }

    try {
      const result = await options.runChunk(input);
      const cleaned = stripModelTokens(result);
      const quality = assessProse(cleaned);
      if (quality.ok && cleaned.trim()) {
        text = cleaned;
      } else if (!quality.ok) {
        failures++;
        options.onLog?.(
          `[REVIEW] Part ${index + 1}/${chunks.length} came back unusable (${
            quality.reason ?? "unknown"
          }); keeping the unreviewed text for this part.`,
        );
      }
    } catch (error) {
      failures++;
      options.onLog?.(
        `[REVIEW] Part ${index + 1}/${chunks.length} failed (${
          error instanceof Error ? error.message.slice(0, 120) : "error"
        }); keeping the unreviewed text for this part.`,
      );
    }

    const parsed = reviewTextToNotes(text, {
      ...notes,
      sections: [],
      keyTakeaways: [],
    });
    if (parsed.sections.length) reviewedSections.push(parsed.sections);
    if (parsed.keyTakeaways.length) takeaways.push(...parsed.keyTakeaways);
    if (index === 0 && parsed.summary) summary = parsed.summary;
  }

  const sections = reviewedSections.length ? mergeSections(reviewedSections) : notes.sections;
  const reviewed = failures < chunks.length;

  // The question bank is deliberately left out of the review text (see
  // notesToReviewText), so re-attach it ahead of the reviewed notes.
  const questionSections = notes.sections.filter((section) => section.part === "questions");
  const reviewedWithoutQuestions = sections.filter((section) => section.part !== "questions");

  return {
    ...notes,
    summary,
    sections: [...questionSections, ...reviewedWithoutQuestions],
    keyTakeaways: takeaways.length ? takeaways.slice(0, 12) : notes.keyTakeaways,
    reviewed,
    webVerified: evidenceUsed > 0 ? true : notes.webVerified,
    reviewWarning:
      failures > 0
        ? `${failures} of ${chunks.length} review part${chunks.length === 1 ? "" : "s"} could not be checked; those parts are shown as first written.`
        : undefined,
  };
}
