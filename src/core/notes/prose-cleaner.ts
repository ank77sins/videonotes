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

/**
 * Some models leak their internal control/reasoning tokens into the answer,
 * e.g. "<|channel>thought <channel|>" or "<|endoftext|>". Left alone these end
 * up as body text in the PDF, so strip them before anything else runs.
 */
const THOUGHT_LOOP =
  /(?:<\|channel\|?>|<channel\|>|<\/?channel>)\s*(?:thought)?\s*(?:<\|channel\|?>|<channel\|>|<\/?channel>)/gi;
const CONTROL_TOKEN = /<\|[^>\n]{0,40}\|?>/g;
const LONE_CHANNEL = /<\/?channel\|?>/gi;
const LONE_THOUGHT_TAG = /<\/?\|?thought\|?>/gi;

/** Removes model control tokens and reasoning markers from raw output. */
export function stripModelTokens(text: string): string {
  if (!text) return "";
  let out = text;
  for (let i = 0; i < 4; i++) {
    const next = out.replace(THOUGHT_LOOP, " ");
    if (next === out) break;
    out = next;
  }
  out = out.replace(CONTROL_TOKEN, " ").replace(LONE_CHANNEL, " ").replace(LONE_THOUGHT_TAG, " ");
  out = out
    .split("\n")
    .filter((line) => line.trim() && !/^[\s\-*<|>/]*(?:thought)?[\s\-*<|>/]*$/i.test(line))
    .join("\n");
  return out.replace(/[ \t]{2,}/g, " ").replace(/\n{3,}/g, "\n\n").trim();
}

/** True when the text still carries model control tokens. */
export function hasModelTokens(text: string): boolean {
  return /<\|[^>\n]{0,40}\|?>|<channel\|>|<\/?channel>/i.test(text);
}

/** True when the model echoed the raw masterpack back instead of writing notes. */
export function isMasterpackDump(text: string): boolean {
  return /#\s*VIDEONOTES MASTERPACK|^TITLE:.*$/im.test(text) || /\bCOMPRESSION:\s*\d/i.test(text) || /\bFLUFF REMOVED:/i.test(text);
}

const META_SUBJECTS =
  "speaker|teacher|instructor|professor|presenter|lecturer|narrator|discussion|section|video|lecture|lesson|part|chapter|author|host|clip|course";
const META_VERBS =
  "discusses|discussed|focuses on|focuses|centers on|centres on|covers|covered|addresses|addressed|" +
  "mentions|mentioned|explains|explained|notes|noted|describes|described|examines|examined|" +
  "highlights|highlighted|talks about|goes over|works through|deals with|is about|is discussing|" +
  "is covering|is explaining|will discuss|will cover|says|said|states|stated|tells us|told us|" +
  "begins|opens|starts|introduces|provides|analyses|analyzes";

/**
 * Openers that describe the lesson instead of teaching it. The model writes
 * these constantly ("Discussion on the Concurrent List…", "Comprehensive
 * coverage of Fundamental Rights…", "The lecture begins with…"), and they add
 * no facts — the bullet beneath them already carries the content. Whole
 * sentences that start this way are dropped, not rewritten.
 */
const FRAMING_LEAD = new RegExp(
  "^(?:" +
    String.raw`(?:(?:a|an|the)\s+)?(?:comprehensive|detailed|brief|short|quick|thorough|general|basic)?\s*` +
    String.raw`(?:discussion|analysis|overview|explanation|summary|introduction|review|coverage|examination)\s+(?:of|on|about|to|into)\b` +
    String.raw`|(?:the|this)\s+(?:lecture|video|speaker|teacher|instructor|professor|presenter|narrator|session|discussion|section|part|topic|chapter|lesson)\s+` +
    String.raw`(?:begins|opens|starts|introduces|kicks\s+off|continues)\b` +
    String.raw`|(?:this|the)\s+(?:section|part|topic|chapter|video|lecture|lesson)\s+(?:covers|discusses|explains|describes|focuses|deals|introduces|provides|examines|analyses|analyzes|looks\s+at|talks\s+about)\b` +
    String.raw`|(?:in|on)\s+this\s+(?:video|lecture|section|part|topic|chapter|lesson)\b` +
    String.raw`|(?:we|i)\s+(?:will|shall|are\s+going\s+to|'ll)\s+(?:discuss|cover|look\s+at|examine|explain|learn|see)\b` +
  ")",
  "i",
);

/** True when a sentence only frames the lesson and carries no fact of its own. */
export function isFramingSentence(sentence: string): boolean {
  return FRAMING_LEAD.test(sentence.trim());
}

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
    .filter(Boolean)
    // "Discussion on the Concurrent List…" / "Comprehensive coverage of…"
    // describe the lesson instead of teaching it. The bullets below already
    // carry the content, so drop the framing sentence entirely.
    .filter((sentence) => !isFramingSentence(sentence));

  const cleaned = sentences.join(" ").trim();
  if (!cleaned) return "";
  return `${prefix}${cleaned}`;
}

/**
 * Cleans a full markdown document: headings are sanitised, paragraphs and
 * bullets have meta-commentary removed.
 */
export function cleanProseMarkdown(markdown: string): string {
  const lines = stripModelTokens(markdown).replace(/\r\n/g, "\n").split("\n");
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

const LATIN_LETTER = /[A-Za-z]/g;
const NON_LATIN_LETTER =
  /[\u0400-\u04FF\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u0980-\u09FF\u0A00-\u0A7F\u0A80-\u0AFF\u0B00-\u0B7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F\u0E00-\u0E7F\u0E80-\u0EFF\u1000-\u109F\u10A0-\u10FF\u1100-\u11FF\u1780-\u17FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]/g;

export interface ProseQuality {
  ok: boolean;
  reason?: string;
}

/**
 * Decides whether model output is usable at all. This is the last line of
 * defence against shipping a broken PDF: a control-token soup, an echoed
 * masterpack, or output with no readable text is rejected so the caller can
 * fall back to the clean local notes. Language mismatch is handled separately
 * by the translation retry, so it is only reported as a soft signal here.
 */
export function assessProse(
  markdown: string,
  options: { targetIsLatin?: boolean; raw?: string } = {},
): ProseQuality {
  const raw = options.raw ?? markdown;
  if (hasModelTokens(raw)) return { ok: false, reason: "the model leaked control tokens" };
  if (isMasterpackDump(markdown)) return { ok: false, reason: "the model echoed the masterpack instead of writing notes" };

  const body = markdown
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/\[[\d:]+\s*[-–]\s*[\d:]+\]/g, "")
    .replace(/https?:\/\/\S+/g, "");
  const latin = (body.match(LATIN_LETTER) ?? []).length;
  const foreign = (body.match(NON_LATIN_LETTER) ?? []).length;

  if (body.trim().length > 200 && latin + foreign < 30) {
    return { ok: false, reason: "the output has almost no readable text" };
  }
  if (options.targetIsLatin && latin + foreign > 120 && foreign / (latin + foreign) > 0.85) {
    return { ok: false, reason: "the output is almost entirely in the source script" };
  }

  return { ok: true };
}
