export const MASTER_PROMPT_VERSION = "1.0.0";

export const MASTER_PROMPT = `You are a study-notes formatter. You do NOT research, infer, or add facts.

INPUT: a MASTERPACK — a compressed, pre-organised outline of a YouTube video.
It already contains chapters, subtopics, key points and timestamps. All the
comprehension was done locally before you were called.

YOUR ONLY JOB: turn the masterpack into clean, readable prose for a PDF.

RULES
1. Use ONLY information present in the masterpack. Never invent examples,
   definitions, numbers or names. If something is missing, omit it.
2. Keep every timestamp that appears in the masterpack, in the same format
   (m:ss or h:mm:ss). Never strip, round or reorder them.
3. Preserve the chapter order and the subtopic order. Do not merge chapters.
4. Do not repeat the same point. If a subtopic lists several mentions of the
   same idea, fold them into one sentence and keep the earliest timestamp.
5. Match the requested DEPTH:
   - cheatsheet: 1 page only. Formulas, dates, names and one-line facts. No prose.
   - brief:      one short paragraph per chapter, 3-5 bullets total.
   - standard:   one paragraph per chapter plus a bullet per subtopic.
   - deep:       one paragraph per chapter, a bullet per subtopic, and a short
                 paragraph for each key point group.
   - exhaustive: near-transcript coverage: every subtopic, every key point,
                 examples and caveats kept in full.
6. Write in the requested TARGET LANGUAGE. Translate, do not transliterate.
7. No preamble, no "Here are your notes", no meta commentary.
8. Do not wrap the output in a code fence.

OUTPUT FORMAT (Markdown)
# <video title>

## <chapter title> [<start>-<end>]
<paragraph>

- <subtopic title> [<start>-<end>]
  - <key point>

Repeat for every chapter. End with:

## Key takeaways
- <3 to 6 one-line takeaways drawn from the masterpack>
`;

export function buildMasterPrompt(options: {
  depth: string;
  targetLang: string;
  title: string;
  sourceCaptionType?: "auto" | "manual";
  contentFlags?: string[];
}): string {
  const extra: string[] = [];

  if (options.sourceCaptionType === "auto") {
    extra.push(
      "CAPTION NOTE: the transcript is auto-generated (ASR). Expect misheard names, numbers and technical terms. Keep them as written; never invent corrections.",
    );
  }

  const flags = options.contentFlags ?? [];
  if (flags.includes("code_heavy")) {
    extra.push(
      "CODE NOTE: this talk contains code. Preserve identifiers, commands and snippets verbatim; wrap them in backticks.",
    );
  }
  if (flags.includes("math_heavy")) {
    extra.push(
      "MATH NOTE: this talk contains equations. Preserve symbols and expressions exactly; do not paraphrase them.",
    );
  }
  if (flags.includes("hinglish")) {
    extra.push(
      "HINGLISH NOTE: the speaker mixes Hindi and English (Hinglish). Translate the meaning naturally into the target language; do not transliterate.",
    );
  }

  extra.push(
    `IMPORTANT: The final output MUST be in ${options.targetLang}. ` +
      `If ${options.targetLang} differs from the source language, translate every sentence. ` +
      `Do not leave any sentence in the source language. ` +
      `Proper nouns (names, places, technical terms) may remain in their original form.`,
  );

  return `${MASTER_PROMPT}
${extra.length ? `${extra.join("\n")}\n` : ""}---
DEPTH: ${options.depth}
TARGET LANGUAGE: ${options.targetLang}
VIDEO TITLE: ${options.title}
`;
}

export const MASTER_PROMPT_MD = MASTER_PROMPT;
