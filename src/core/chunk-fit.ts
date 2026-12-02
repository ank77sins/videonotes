import type { Masterpack, MasterpackChapter } from "./types";
import { countTokens } from "./tokens";
import { masterpackToText } from "./emit/masterpack";
import { buildMasterPrompt } from "./prompts/master-prompt";
import { MAX_INPUT_TOKENS_PER_CALL } from "./api/inferbase-client";

/**
 * The token budget left for the masterpack once the system prompt is added.
 * The hard cap applies to the whole request, so the prompt is reserved up
 * front.
 */
export const MASTERPACK_TOKEN_BUDGET = Math.max(
  1000,
  MAX_INPUT_TOKENS_PER_CALL -
    countTokens(
      buildMasterPrompt({
        depth: "exhaustive",
        targetLang: "en",
        title: "a reasonably long video title for the worst case",
        sourceCaptionType: "auto",
        contentFlags: ["math_heavy", "code_heavy", "hinglish"],
      }),
    ) -
    100,
);

export interface FitResult {
  masterpack: Masterpack;
  text: string;
  tokens: number;
  trimmed: boolean;
}

function cloneOutline(outline: MasterpackChapter[]): MasterpackChapter[] {
  return outline.map((chapter) => ({
    ...chapter,
    timeRange: [...chapter.timeRange] as [number, number],
    subtopics: chapter.subtopics.map((subtopic) => ({
      ...subtopic,
      timeRange: [...subtopic.timeRange] as [number, number],
      keyPoints: [...subtopic.keyPoints],
      allMentions: subtopic.allMentions.map((mention) => ({ ...mention })),
    })),
  }));
}

function withOutline(masterpack: Masterpack, outline: MasterpackChapter[]): Masterpack {
  const next: Masterpack = { ...masterpack, outline };
  const text = masterpackToText(next);
  const masterpackChars = text.length;
  const estimatedTokens = countTokens(text);
  const originalChars = masterpack.compression.originalChars;
  const ratio = originalChars > 0 ? 1 - masterpackChars / originalChars : 0;
  next.compression = {
    ...masterpack.compression,
    masterpackChars,
    estimatedTokens,
    savings: `${Math.max(0, Math.round(ratio * 100))}%`,
    breakdown: {
      originalTokens: masterpack.compression.breakdown?.originalTokens ?? 0,
      masterpackTokens: estimatedTokens,
      savingsPct: Math.max(0, Math.round(ratio * 100)),
      apiTargetTokens: masterpack.compression.breakdown?.apiTargetTokens ?? estimatedTokens,
    },
  };
  return next;
}

function dropMentions(outline: MasterpackChapter[]): MasterpackChapter[] {
  return outline.map((chapter) => ({
    ...chapter,
    subtopics: chapter.subtopics.map((subtopic) => ({ ...subtopic, allMentions: [] })),
  }));
}

/**
 * Applies a uniform reduction across the whole outline: keep at most `subs`
 * subtopics per chapter, `kp` key points per subtopic, and `chapters` chapters.
 *
 * Every chapter is reduced by the same limits, so coverage stays spread evenly
 * over the video instead of keeping only the opening chapters.
 */
function capOutline(
  outline: MasterpackChapter[],
  limits: { chapters: number; subs: number; kp: number },
): MasterpackChapter[] {
  return outline
    .slice(0, limits.chapters)
    .map((chapter) => ({
      ...chapter,
      subtopics: chapter.subtopics
        .slice(0, limits.subs)
        .map((subtopic) => ({
          ...subtopic,
          keyPoints: subtopic.keyPoints.slice(0, limits.kp),
        }))
        .filter((subtopic) => subtopic.keyPoints.length > 0),
    }))
    .filter((chapter) => chapter.subtopics.length > 0);
}

function maxSubtopics(outline: MasterpackChapter[]): number {
  return outline.reduce((max, chapter) => Math.max(max, chapter.subtopics.length), 0);
}

function maxKeyPoints(outline: MasterpackChapter[]): number {
  return outline.reduce(
    (max, chapter) =>
      chapter.subtopics.reduce((inner, subtopic) => Math.max(inner, subtopic.keyPoints.length), max),
    0,
  );
}

/**
 * Guarantees that a masterpack fits the token budget while keeping as much of
 * the outline as possible.
 *
 * Sacrificed in order of least information loss:
 *   1. the redundant "revisited" mention lists
 *   2. the number of subtopics kept per chapter (uniformly across all chapters)
 *   3. the number of key points kept per subtopic (uniformly)
 *   4. the number of chapters kept (only when even one subtopic per chapter is
 *      too large for the budget)
 *
 * Each stage binary-searches the largest limit that still fits, so the result
 * fills most of the budget instead of collapsing to a small fraction of it. The
 * outline is never emptied: a masterpack always keeps at least one chapter so
 * the API still receives something meaningful.
 */
export function fitMasterpackToBudget(masterpack: Masterpack, maxTokens: number): FitResult {
  const original = cloneOutline(masterpack.outline);
  let trimmed = false;

  const measure = (
    candidate: MasterpackChapter[],
  ): { masterpack: Masterpack; text: string; tokens: number } => {
    const next = withOutline(masterpack, candidate);
    const text = masterpackToText(next);
    return { masterpack: next, text, tokens: countTokens(text) };
  };

  let current = measure(original);
  if (current.tokens <= maxTokens) {
    return { masterpack: current.masterpack, text: current.text, tokens: current.tokens, trimmed };
  }

  // Mentions are redundant restatements of the same content; drop them first.
  const base = dropMentions(original);
  trimmed = true;
  current = measure(base);
  if (current.tokens <= maxTokens) {
    return { masterpack: current.masterpack, text: current.text, tokens: current.tokens, trimmed };
  }

  const chapters = base.length;
  const subsMax = Math.max(1, maxSubtopics(base));
  const kpMax = Math.max(1, maxKeyPoints(base));

  // Binary-search the largest limit in [lo, hi] for which `build(limit)` fits.
  const largestFit = (
    lo: number,
    hi: number,
    build: (limit: number) => MasterpackChapter[],
  ): { outline: MasterpackChapter[]; measured: ReturnType<typeof measure> } | null => {
    let best: { outline: MasterpackChapter[]; measured: ReturnType<typeof measure> } | null = null;
    let low = lo;
    let high = hi;
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      const candidate = build(mid);
      if (!candidate.length) {
        high = mid - 1;
        continue;
      }
      const measured = measure(candidate);
      if (measured.tokens <= maxTokens) {
        best = { outline: candidate, measured };
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    return best;
  };

  // Stage 1: keep all chapters and key points, shrink subtopics per chapter.
  const stage1 = largestFit(1, subsMax, (subs) =>
    capOutline(base, { chapters, subs, kp: kpMax }),
  );
  if (stage1) {
    return {
      masterpack: stage1.measured.masterpack,
      text: stage1.measured.text,
      tokens: stage1.measured.tokens,
      trimmed,
    };
  }

  // Stage 2: one subtopic per chapter, shrink key points per subtopic.
  const stage2 = largestFit(1, kpMax, (kp) => capOutline(base, { chapters, subs: 1, kp }));
  if (stage2) {
    return {
      masterpack: stage2.measured.masterpack,
      text: stage2.measured.text,
      tokens: stage2.measured.tokens,
      trimmed,
    };
  }

  // Stage 3: one subtopic and one key point per chapter, shrink the chapter count.
  const stage3 = largestFit(1, chapters, (count) =>
    capOutline(base, { chapters: count, subs: 1, kp: 1 }),
  );
  if (stage3) {
    return {
      masterpack: stage3.measured.masterpack,
      text: stage3.measured.text,
      tokens: stage3.measured.tokens,
      trimmed,
    };
  }

  // Last resort: a single chapter, one subtopic, one key point. May still be
  // over budget for a pathological masterpack, but the outline stays non-empty.
  const floor = measure(capOutline(base, { chapters: 1, subs: 1, kp: 1 }));
  return { masterpack: floor.masterpack, text: floor.text, tokens: floor.tokens, trimmed };
}
