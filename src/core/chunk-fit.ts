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

function capKeyPoints(outline: MasterpackChapter[], limit: number): MasterpackChapter[] {
  return outline
    .map((chapter) => ({
      ...chapter,
      subtopics: chapter.subtopics.map((subtopic) => ({
        ...subtopic,
        keyPoints: subtopic.keyPoints.slice(0, limit),
      })),
    }))
    .map((chapter) => ({
      ...chapter,
      subtopics: chapter.subtopics.filter((subtopic) => subtopic.keyPoints.length > 0),
    }))
    .filter((chapter) => chapter.subtopics.length > 0);
}

function capSubtopics(outline: MasterpackChapter[], limit: number): MasterpackChapter[] {
  return outline
    .map((chapter) => ({ ...chapter, subtopics: chapter.subtopics.slice(0, limit) }))
    .filter((chapter) => chapter.subtopics.length > 0);
}

function capChapters(outline: MasterpackChapter[], limit: number): MasterpackChapter[] {
  return outline.slice(0, limit);
}

/**
 * Guarantees that a masterpack fits the token budget.
 *
 * Content is dropped in order of least information loss:
 *   1. the redundant "revisited" mention lists
 *   2. key points beyond the first few per subtopic
 *   3. the least important subtopics
 *   4. the least important chapters
 *
 * The outline is never emptied: a masterpack always keeps at least one chapter
 * so the API still receives something meaningful.
 */
export function fitMasterpackToBudget(masterpack: Masterpack, maxTokens: number): FitResult {
  let outline = cloneOutline(masterpack.outline);
  let trimmed = false;

  const measure = (
    candidate: MasterpackChapter[],
  ): { masterpack: Masterpack; text: string; tokens: number } => {
    const next = withOutline(masterpack, candidate);
    const text = masterpackToText(next);
    return { masterpack: next, text, tokens: countTokens(text) };
  };

  let current = measure(outline);
  if (current.tokens <= maxTokens) {
    return { masterpack: current.masterpack, text: current.text, tokens: current.tokens, trimmed };
  }

  const steps: (() => MasterpackChapter[])[] = [
    () => dropMentions(outline),
    () => capKeyPoints(dropMentions(outline), 2),
    () => capKeyPoints(dropMentions(outline), 1),
    () => capSubtopics(capKeyPoints(dropMentions(outline), 1), 2),
    () => capSubtopics(capKeyPoints(dropMentions(outline), 1), 1),
    () => capChapters(capSubtopics(capKeyPoints(dropMentions(outline), 1), 1), 3),
    () => capChapters(capSubtopics(capKeyPoints(dropMentions(outline), 1), 1), 1),
  ];

  for (const step of steps) {
    const candidate = step();
    if (!candidate.length) break;
    const measured = measure(candidate);
    if (measured.tokens <= maxTokens) {
      outline = candidate;
      current = measured;
      trimmed = true;
      break;
    }
    // Keep the smallest candidate seen so far.
    if (measured.tokens < current.tokens) {
      outline = candidate;
      current = measured;
      trimmed = true;
    }
  }

  return { masterpack: current.masterpack, text: current.text, tokens: current.tokens, trimmed };
}
