const META_COMMENTARY_PATTERNS: RegExp[] = [
  /\b(?:the|this) (?:teacher|instructor|professor|speaker|guy|sir|ma'?am) (?:is|was) (?:saying|explaining|showing|discussing|telling|talking about) (?:this|that|here)\b/gi,
  /\b(?:as|like) (?:I|we) (?:just |already )?(?:said|mentioned|discussed|covered|talked about|noted)\b/gi,
  /\b(?:let me|let's|I'll|we'll) (?:now )?(?:show|see|look|move|check|go|examine|discuss|cover|take a look)\b/gi,
  /\b(?:so|now|okay|alright)[,.]? (?:here|next|now) (?:we|you|I) (?:have|see|will|can|do|are going to)\b/gi,
  /\b(?:moving on|next up|coming up|up next|before we move on|to recap|in summary|to sum up)\b/gi,
  /\b(?:you can see|you'll notice|notice that|as you can see|as you might know|as you know|you see)\b/gi,
  /\b(?:remember that|keep in mind|don't forget|make sure to|be sure to|it is important to note)\b/gi,
  /\b(?:that's all|that's it|that's everything|so that's|and that's|that is all)\b/gi,
  /\b(?:let me (?:repeat|reiterate)|I'll (?:say|repeat) (?:this|that) again|as I said before)\b/gi,
  /\b(?:this part|this section|this chapter|this topic|this portion) (?:is|was) (?:about|discussing|covering|going to)\b/gi,
  /\b(?:at this point|at this stage|by now|so far|from here)\b/gi,
  /\b(?:the teacher was saying|the instructor was saying|he was saying|she was saying) (?:this|that|here)\b/gi,
];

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
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/^[\s,.;:!?–-]+/, "")
    .trim();
  return { text: cleaned, removed };
}
