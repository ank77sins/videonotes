import { stripMetaCommentary } from "../scrub/meta-commentary";

/**
 * Cleans the AI's markdown output before it is parsed into PDF sections.
 *
 * Two problems motivated this module:
 *  - the model sometimes copies meta-commentary ("The speaker discusses…")
 *    into the final prose instead of stating facts;
 *  - garbled masterpack headings ("Proper & Voice", "1773 & Last") leak into
 *    the table of contents.
 *
 * The cleaner is deliberately conservative: it never invents content and only
 * removes framing, so a paragraph that is already factual is left untouched.
 */

const META_SUBJECTS =
  "speaker|teacher|instructor|professor|presenter|lecturer|narrator|discussion|section|video|lecture|lesson|part|chapter|author|host|clip|course";

const META_VERBS =
  "discusses|discussed|focuses on|focuses|centers on|centres on|covers|covered|addresses|addressed|" +
  "mentions|mentioned|explains|explained|notes|noted|describes|described|examines|examined|" +
  "highlights|highlighted|talks about|goes over|works through|deals with|is about|is discussing|" +
  "is covering|is explaining|will discuss|will cover|says|said|states|stated|tells us|told us";

const META_SENTENCE = new RegExp(
  `^(?:the|this|that)\\s+(?:${META_SUBJECTS})\\s+(?:${META_VERBS})\\s+(.+)$`,
  "i",
);

const THERE_IS_MENTION =
  /^there\s+(?:is|are|was|were)\s+(?:mention|mentions|references?|discussion)\s+(?:of|to|about)\s+(.+)$/i;

const IT_IS_SAID =
  /^it\s+(?:is|was|has been)\s+(?:noted|mentioned|stated|explained|said)\s+that\s+(.+)$/i;

/** A short list of words that only appear on the wrong side of a garbled "A & B" heading. */
const GARBAGE_WORDS = new Set([
  "proper",
  "within",
  "last",
  "sixteen",
  "accordingly",
  "additional",
  "pits",
]);

function capitalize(text: string): string {
  return text.replace(/^([a-z])/, (letter) => letter.toUpperCase());
}

function splitSentences(text: string): string[] {
  return (text.match(/[^.!?]+[.!?]*/g) ?? [text]).map((sentence) => sentence.trim()).filter(Boolean);
}

function hasYear(text: string): boolean {
  return /\b(?:1[0-9]{3}|20[0-9]{2})\b/.test(text);
}

function isSingleWord(text: string): boolean {
  return text.split(/\s+/).filter(Boolean).length === 1;
}

/**
 * Turns one sentence that frames the lesson into the fact it contains.
 * Returns "" when the sentence was pure framing with no fact left.
 */
export function deMetaSentence(sentence: string): string {
  let text = sentence.trim();
  if (!text) return "";

  const meta = META_SENTENCE.exec(text);
  if (meta) {
    text = meta[1].trim();
  } else {
    const mention = THERE_IS_MENTION.exec(text) ?? IT_IS_SAID.exec(text);
    if (mention) text = mention[1].trim();
  }

  text = text.replace(/^that\s+/i, "");
  // "X, emphasizing that Y" -> "X: Y"
  text = text.replace(
    /,\s*(?:emphasi[sz]ing|stating|noting|mentioning|explaining|adding|arguing|pointing out)\s+that\s+/gi,
    ": ",
  );
  text = text.replace(/^(?:in|on|regarding|about)\s+this\s+(?:video|lecture|section|part)\b[,\s]*/i, "");
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return "";
  // After stripping the framing only a generic pointer may remain ("the topic",
  // "this part", "it"): that carries no fact, so drop it.
  if (
    /^(?:the|this|that|it|they|these|those)?\s*(?:topic|subject|part|section|chapter|video|lecture|lesson|thing|idea|point|matter)[.!?]*$/i.test(
      text,
    )
  ) {
    return "";
  }
  return capitalize(text);
}

/**
 * Repairs a heading that came out of the masterpack or the model.
 * Strips numbering, "Part N —" prefixes and timestamp suffixes, and collapses
 * clearly garbled "A & B" fragments. Legitimate ampersand headings are kept.
 */
export function sanitizeHeading(raw: string): string {
  let heading = raw.trim();
  heading = heading.replace(/^\s*#{1,6}\s*/, "");
  heading = heading.replace(/^\d+[.)]\s*/, "");
  heading = heading.replace(/^part\s+\d+\s*(?:[—–-]\s*)?/i, "");
  heading = heading.replace(/\s*\[[\d:]+\s*[-–]\s*[\d:]+\]\s*$/, "");
  heading = heading.replace(/\s+/g, " ").trim();

  const amp = /^(.+?)\s*&\s*(.+)$/.exec(heading);
  if (amp) {
    const left = amp[1].trim();
    const right = amp[2].trim();
    const bothSingle = isSingleWord(left) && isSingleWord(right);
    if (bothSingle) {
      const leftGarbage = GARBAGE_WORDS.has(left.toLowerCase());
      const rightGarbage = GARBAGE_WORDS.has(right.toLowerCase());
      const leftYear = hasYear(left);
      const rightYear = hasYear(right);
      if (leftGarbage !== rightGarbage) {
        heading = leftGarbage ? right : left;
      } else if (leftYear !== rightYear) {
        heading = leftYear ? right : left;
      }
    }
  }

  return heading.trim();
}

function cleanProseLine(line: string): string {
  const match = /^(\s*(?:[-*]\s+|\d+[.)]\s+)?)(.*)$/.exec(line);
  const prefix = match?.[1] ?? "";
  const body = match?.[2] ?? line;

  const { text } = stripMetaCommentary(body);
  const sentences = splitSentences(text)
    .map(deMetaSentence)
    .filter(Boolean);

  const cleaned = sentences.join(" ").trim();
  if (!cleaned) return "";
  return `${prefix}${cleaned}`;
}

/**
 * Cleans a full markdown document: headings are sanitised, paragraphs and
 * bullets have meta-commentary removed.
 */
export function cleanProseMarkdown(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];

  for (const raw of lines) {
    if (!raw.trim()) {
      out.push(raw);
      continue;
    }

    const heading = /^(\s*#{1,6}\s+)(.+)$/.exec(raw);
    if (heading) {
      out.push(`${heading[1]}${sanitizeHeading(heading[2])}`);
      continue;
    }

    out.push(cleanProseLine(raw));
  }

  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}
