/**
 * Removes teacher/speaker meta-commentary — the sentences that talk *about* the
 * lesson instead of containing it ("as I mentioned", "let me show you",
 * "so here we have", "next we'll look at", "you can see that", …).
 *
 * The filter removes whole meta clauses and never touches the factual content
 * that follows them.
 */

const APOS = "['\u2019]";

const META_COMMENTARY_PATTERNS: RegExp[] = [
  // "the teacher was saying this part as an example" — remove the whole clause.
  new RegExp(
    String.raw`\b(?:the|this)\s+(?:teacher|instructor|professor|speaker|presenter|lecturer|coach)\s+` +
      String.raw`(?:is|was|are|were)\s+(?:saying|explaining|showing|discussing|telling|talking about|going over|working through)\s+` +
      String.raw`(?:this|that|here|it)[^.,;!?]*`,
    "gi",
  ),
  // "as I mentioned earlier", "as we already said"
  new RegExp(
    String.raw`\b(?:as|like)\s+(?:I|we)\s+(?:just\s+|already\s+)?` +
      String.raw`(?:said|mentioned|discussed|covered|talked about|noted|explained|pointed out)\b` +
      String.raw`(?:\s+(?:earlier|before|again|previously|already|at\s+the\s+start))?`,
    "gi",
  ),
  // "as I said before"
  new RegExp(String.raw`\b(?:as|like)\s+(?:I|we)\s+said\s+before\b`, "gi"),
  // "let me show you", "let's look at", "we'll move on"
  new RegExp(
    String.raw`\b(?:(?:next|then|now|so|okay|alright|well|right)[,.]?\s+)?` +
      String.raw`(?:let\s+me|let(?:${APOS})s|I(?:${APOS})ll|we(?:${APOS})ll|you(?:${APOS})ll)\s+` +
      String.raw`(?:now\s+)?(?:show\s+you|show\s+us|see|move\s+on|check|go\s+over|examine|discuss|cover|take\s+a\s+look\s+at|look\s+at|look|dive\s+into|get\s+started|begin|start)\b`,
    "gi",
  ),
  // "so here we have", "now let's do this", "okay next we look at"
  new RegExp(
    String.raw`\b(?:so|now|okay|alright|well|right)[,.]?\s+(?:here\s+)?(?:we|you|I)(?:${APOS})?(?:ll)?\s*` +
      String.raw`(?:have|see|will|can|do|are\s+going\s+to|are\s+about\s+to|need\s+to)\b`,
    "gi",
  ),
  // "next we'll look at the second derivative"
  new RegExp(
    String.raw`\b(?:next|then|now|after\s+that)\s+(?:we|you|I)(?:${APOS})?ll?\s+` +
      String.raw`(?:look\s+at|look|move\s+on|go\s+over|check|see|dive\s+into|take\s+a\s+look\s+at|start\s+with|turn\s+to)\b`,
    "gi",
  ),
  // "you can see that the curve flattens"
  new RegExp(
    String.raw`\b(?:as\s+)?(?:you\s+can\s+see|you(?:${APOS})ll\s+see|you\s+will\s+see|you(?:${APOS})ll\s+notice|you\s+notice|` +
      String.raw`notice\s+that|as\s+you\s+can\s+see|as\s+you\s+might\s+know|as\s+you\s+know|you\s+see|you\s+can\s+tell)\b` +
      String.raw`(\s+that)?`,
    "gi",
  ),
  // recaps and transitions
  /\b(?:moving\s+on|next\s+up|coming\s+up|up\s+next|before\s+we\s+move\s+on|before\s+we\s+continue|to\s+recap|let(?:['\u2019]s)?\s+recap|in\s+summary|to\s+sum\s+up|in\s+conclusion|all\s+right|first\s+of\s+all|second\s+of\s+all|last\s+but\s+not\s+least|coming\s+right\s+up|let(?:['\u2019]s)?\s+(?:get\s+started|dive\s+in|begin|start))\b/gi,
  // reminders
  /\b(?:remember\s+that|keep\s+in\s+mind|don(?:['\u2019])t\s+forget|make\s+sure\s+to|be\s+sure\s+to|it\s+is\s+important\s+to\s+note|it(?:['\u2019])s\s+important\s+to\s+note)\b/gi,
  // wrap-ups
  new RegExp(
    String.raw`\b(?:(?:so|and|well|ok(?:ay)?)?\s*that(?:${APOS})s\s+(?:all|it|everything)|that\s+is\s+all|that(?:${APOS})s\s+the\s+end)` +
      String.raw`(?:\s+for\s+(?:this|that|the)\s+(?:part|section|chapter|topic|example))?\b`,
    "gi",
  ),
  // "this part is about ..."
  /\b(?:this|that|the)\s+(?:part|section|chapter|topic|portion|bit|piece|example)\s+(?:is|was)\s+(?:about|discussing|covering|going\s+to|all\s+about)\b/gi,
  // filler time markers
  /\b(?:at\s+this\s+point|at\s+this\s+stage|by\s+now|so\s+far|from\s+here|in\s+this\s+(?:video|lecture|lesson|session)|in\s+today(?:['\u2019])s\s+(?:video|lecture|session))\b/gi,
];

/**
 * Words that are only connective tissue. When a meta phrase is removed they can
 * be left dangling at the start of a sentence ("…, earlier, part as an example").
 * Only unambiguous meta words are listed, so factual sentences keep their
 * original opening.
 */
const RESIDUE =
  /(^|[.!?]\s+)\s*(?:earlier|later|anyway|of\s+course|first\s+of\s+all)\b[,\s]*/gi;

/**
 * A sentence that consists only of an opener ("OK." / "Alright." on its own).
 */
const LONE_OPENER = /(^|[.!?]\s+)\s*(?:ok|okay|alright|right|so|well|now|and|but)\s*[.,]?(?=\s*[.!?]|$)/gi;

export function stripMetaCommentary(text: string): { text: string; removed: number } {
  let removed = 0;
  let result = text;
  for (const pattern of META_COMMENTARY_PATTERNS) {
    result = result.replace(pattern, () => {
      removed++;
      return " ";
    });
  }

  const cleaned = result
    .replace(RESIDUE, "$1 ")
    .replace(LONE_OPENER, "$1")
    .replace(/\s*,\s*,/g, ",")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/([.,;:!?])\s*([.,;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.;:!?–-]+/, "")
    .replace(/[\s,;–-]+$/, "")
    .trim();

  return { text: capitalizeSentences(cleaned), removed };
}

/**
 * Removing a meta phrase can leave a sentence starting in lower case
 * ("Remember that the derivative…" → "the derivative…"). Restore the capital.
 */
function capitalizeSentences(text: string): string {
  return text.replace(/(^|[.!?]\s+)([a-z])/g, (_match, prefix: string, letter: string) => {
    return `${prefix}${letter.toUpperCase()}`;
  });
}
