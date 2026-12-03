import type { Block } from "../types";

/**
 * Deterministic question extraction for classroom lectures.
 *
 * A lecture like "88 most important polity questions" is a run of MCQs: the
 * teacher reads the question, lists the options, then says the answer. Relying
 * on the language model to notice and rebuild all of them is fragile — a single
 * missed sentence loses a question. This module finds them in the transcript
 * itself, so the question bank can never silently come back empty.
 */

export interface ExtractedQuestion {
  /** The question exactly as asked. */
  q: string;
  /** Option lines, if the teacher read any. */
  options: string[];
  /** The answer line, if the teacher stated one. */
  answer: string;
  /** When the question was asked, in seconds. */
  start: number;
}

const QUESTION_MARKERS = /(?:\?|क्वेश्चन|प्रश्न|\bquestion\b)/i;
// `\b` only understands ASCII word characters, so it never matches around
// Devanagari text. Keep the Hindi alternatives unbounded and bound only Latin.
const INTERROGATIVE =
  /(?:क्या|कौन|कहाँ|कहां|कब|कितन|किस|क्यों|कैसे|कौनसा|कौन-सा)|\b(?:which|who|what|when|where|how|why|whose|whom)\b/i;
const ANSWER_MARKER =
  /(?:करेक्ट\s*आंसर|correct\s*answer|right\s*answer|सही\s*(?:उत्तर|जवाब|आंसर|विकल्प)|आंसर\s*(?:है|होगा|हैं|दिया)|उत्तर\s*है|answer\s*is|ऑप्शन\s*(?:नंबर|नम्बर)|option\s*(?:number|no))/i;
const OPTION_LEAD = /^(?:[A-Da-d]\s*[).:]|[A-Da-d]\s*\.)/;
const OPTION_JOINER = /(?:\sया\s|\sor\s|\sया\s*फिर\s)/i;
const NOISE_QUESTION =
  /(?:स्क्रीन|दिख\s*रही|आ\s*रही\s*है|सुन\s*रह|pdf|टेलीग्राम|telegram|चैनल|channel|subscribe|like\s*कर|शेयर|कमेंट|बैच|batch|नमस्ते|hello|गुड\s*(?:मॉर्निंग|आफ्टरनून|evening))/i;

/** Splits blocks into sentences. Hindi ASR ends sentences with "?" or "।". */
function sentences(blocks: Block[]): { text: string; start: number }[] {
  const out: { text: string; start: number }[] = [];
  let buffer = "";
  let start = 0;

  for (const block of blocks) {
    const text = block.text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    if (!buffer) start = block.start;
    buffer = buffer ? `${buffer} ${text}` : text;

    // Split only on the question mark and the danda. A period is unsafe: Hindi
    // ASR writes initials as "बी. एन. राव", which would shatter the sentence.
    const parts = buffer.split(/(?<=[?।])/);
    if (parts.length > 1) {
      for (let i = 0; i < parts.length - 1; i++) {
        const sentence = parts[i].trim();
        if (sentence.length > 2) out.push({ text: sentence, start });
      }
      buffer = parts[parts.length - 1].trim();
      start = block.start;
    }
  }
  if (buffer.trim().length > 2) out.push({ text: buffer.trim(), start });
  return out;
}

function isQuestion(text: string): boolean {
  // Drop the tag the teacher adds after every sentence ("…, ठीक है?"), or it
  // turns every rhetorical aside into a "question".
  const body = text
    .replace(/[,،]?\s*(?:ठीक\s*है|है\s*ना|समझे|क्लियर|clear|okay|ok|right)\s*\??\s*$/i, "")
    .replace(/[?।.!]+\s*$/, "")
    .trim();
  if (body.length < 8) return false;
  if (NOISE_QUESTION.test(text)) return false;
  if (!QUESTION_MARKERS.test(text)) return false;
  // "ये क्वेश्चंस बेस्ड हैं …" is the teacher describing the paper, not asking.
  if (/क्वेश्चन\s*(?:है|हैं|होने|करने|के\s*थ्रू|बेस्ड|करेंगे|पे|पर)/i.test(text) && !INTERROGATIVE.test(text)) {
    return false;
  }
  // A real question asks something. Requiring an interrogative drops the
  // rhetorical "…, ठीक है?" tail and the teacher's own explanations.
  return INTERROGATIVE.test(body);
}

function looksLikeOptions(text: string): boolean {
  if (OPTION_LEAD.test(text)) return true;
  const commas = (text.match(/,/g) ?? []).length;
  return OPTION_JOINER.test(text) || commas >= 2;
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Jaccard-ish overlap used to drop the teacher re-reading the same question. */
function similar(a: string, b: string): number {
  const left = new Set(normalize(a).split(" ").filter(Boolean));
  const right = new Set(normalize(b).split(" ").filter(Boolean));
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared++;
  return shared / Math.max(left.size, right.size);
}

/** The teacher tags most sentences with "ठीक है?"; strip it from the question. */
function tidyQuestion(text: string): string {
  return text
    .replace(/[,،]?\s*(?:ठीक\s*है|है\s*ना|समझे|क्लियर|clear|okay|ok|right)\s*\??\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extracts every question in spoken order. Each question absorbs the sentences
 * that follow it: option lists become options, and an answer-marked sentence
 * becomes the answer.
 */
export function extractQuestions(blocks: Block[]): ExtractedQuestion[] {
  const list = sentences(blocks);
  const units: ExtractedQuestion[] = [];
  let current: ExtractedQuestion | null = null;
  let sinceQuestion = 0;

  const push = () => {
    if (!current) return;
    // Keep a question only if the teacher actually taught it: an answer, an
    // option list, or at least a substantive question line.
    const substantive = current.q.split(/\s+/).length >= 4;
    if (substantive) {
      const previous = units[units.length - 1];
      // Same question asked twice (often once in English, once in Hindi): keep
      // the richer copy.
      if (previous && similar(previous.q, current.q) >= 0.72) {
        if (current.options.length > previous.options.length) previous.options = current.options;
        if (!previous.answer && current.answer) previous.answer = current.answer;
      } else {
        units.push(current);
      }
    }
    current = null;
  };

  for (const sentence of list) {
    if (isQuestion(sentence.text)) {
      push();
      current = { q: tidyQuestion(sentence.text), options: [], answer: "", start: sentence.start };
      sinceQuestion = 0;
      continue;
    }
    if (!current) continue;
    sinceQuestion++;
    // Do not let a question swallow the rest of the lecture.
    if (sinceQuestion > 6) {
      push();
      continue;
    }
    const text = sentence.text.trim();
    if (!text) continue;
    if (ANSWER_MARKER.test(text)) {
      current.answer = text;
      continue;
    }
    if (current.answer) continue;
    if (current.options.length < 4 && looksLikeOptions(text)) {
      current.options.push(text);
    }
  }
  push();
  return units;
}

/** One-line masterpack form: question, options and answer kept together. */
export function questionToLine(question: ExtractedQuestion): string {
  const parts = [`Q: ${question.q}`];
  if (question.options.length) parts.push(`Options: ${question.options.join(" / ")}`);
  if (question.answer) parts.push(`Answer: ${question.answer}`);
  return parts.join(" || ");
}

/** Parses a line written by {@link questionToLine} back into a unit. */
export function lineToQuestion(line: string, start: number): ExtractedQuestion | null {
  const segments = line.split("||").map((part) => part.trim());
  let q = "";
  let options: string[] = [];
  let answer = "";
  for (const segment of segments) {
    const question = /^Q\s*:\s*(.+)$/i.exec(segment);
    if (question) {
      q = question[1].trim();
      continue;
    }
    const opt = /^Options?\s*:\s*(.+)$/i.exec(segment);
    if (opt) {
      options = opt[1].split(/\s*\/\s*/).map((value) => value.trim()).filter(Boolean);
      continue;
    }
    const ans = /^Answer\s*:\s*(.+)$/i.exec(segment);
    if (ans) answer = ans[1].trim();
  }
  if (!q) return null;
  return { q, options, answer, start };
}
