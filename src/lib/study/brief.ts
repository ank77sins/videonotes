import type {
  Depth,
  StudyBrief,
  StudyGoal,
  StudyOutputFormat,
} from "../types";
import { detectCategory } from "./question-bank";

const GOALS: StudyGoal[] = ["exam", "general", "research", "revision"];
const FORMATS: StudyOutputFormat[] = ["cheatsheet", "summary", "flashcards", "quiz"];
const DEPTHS: Depth[] = ["cheatsheet", "brief", "standard", "detailed", "exhaustive"];

export const MAX_FOCUS_POINTS = 8;
export const MAX_WIKI_FACTS_CHARS = 6000;

function text(value: unknown, limit = 400): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, limit) : "";
}

function oneOf<T extends string>(value: unknown, allowed: T[], fallback: T): T {
  return typeof value === "string" && (allowed as string[]).includes(value) ? (value as T) : fallback;
}

export function emptyBrief(): StudyBrief {
  return {
    subject: "",
    category: "general",
    goal: "general",
    level: "",
    focusPoints: [],
    outputFormat: "summary",
    includeAnswerKey: true,
    language: "English",
    depth: "standard",
    wikiFacts: "",
    wikiSources: [],
    createdAt: Date.now(),
  };
}

/** Coerces untrusted input (API / localStorage) into a safe StudyBrief. */
export function normalizeBrief(input: Partial<StudyBrief> | null | undefined): StudyBrief {
  const base = emptyBrief();
  if (!input || typeof input !== "object") return base;
  const subject = text(input.subject, 200);
  const focusPoints = Array.isArray(input.focusPoints)
    ? input.focusPoints.map((point) => text(point, 240)).filter(Boolean).slice(0, MAX_FOCUS_POINTS)
    : [];
  const wikiSources = Array.isArray(input.wikiSources)
    ? input.wikiSources
        .filter((source) => source && typeof source === "object")
        .map((source) => ({
          title: text((source as { title?: string }).title, 200),
          url: text((source as { url?: string }).url, 500),
        }))
        .filter((source) => source.url)
        .slice(0, 6)
    : [];
  return {
    subject,
    category: text(input.category, 40) || detectCategory(subject),
    goal: oneOf(input.goal, GOALS, base.goal),
    exam: text(input.exam, 120) || undefined,
    level: text(input.level, 80),
    region: text(input.region, 120) || undefined,
    era: text(input.era, 80) || undefined,
    focusPoints,
    outputFormat: oneOf(input.outputFormat, FORMATS, base.outputFormat),
    includeAnswerKey: input.includeAnswerKey !== false,
    language: text(input.language, 60) || base.language,
    depth: oneOf(input.depth, DEPTHS, base.depth),
    wikiFacts: typeof input.wikiFacts === "string" ? input.wikiFacts.slice(0, MAX_WIKI_FACTS_CHARS) : "",
    wikiSources,
    createdAt: typeof input.createdAt === "number" ? input.createdAt : Date.now(),
  };
}

export function isBriefUsable(brief: StudyBrief): boolean {
  return Boolean(brief.subject.trim());
}

/** Compact, prompt-ready description of the reader. Kept small on purpose. */
export function briefToPromptText(brief: StudyBrief): string {
  const parts: string[] = [`SUBJECT: ${brief.subject}`];
  parts.push(`GOAL: ${brief.goal}${brief.exam ? ` (${brief.exam})` : ""}`);
  if (brief.level) parts.push(`LEVEL: ${brief.level}`);
  if (brief.region) parts.push(`REGION: ${brief.region}`);
  if (brief.era) parts.push(`ERA: ${brief.era}`);
  if (brief.focusPoints.length) parts.push(`FOCUS: ${brief.focusPoints.join("; ")}`);
  parts.push(`OUTPUT: ${brief.outputFormat}${brief.outputFormat === "quiz" && brief.includeAnswerKey ? " with answer key" : ""}`);
  parts.push(`LANGUAGE: ${brief.language}`);
  return parts.join(" | ");
}

/** What the notes should optimise for, derived from the goal. */
export function goalGuidance(goal: StudyGoal): string {
  switch (goal) {
    case "exam":
      return "The reader is preparing for an exam: prioritise high-yield facts, dates, names, definitions and likely exam points. Mark the most exam-worthy facts with ★.";
    case "research":
      return "The reader wants research depth: keep mechanisms, evidence, caveats and open questions; accuracy matters more than brevity.";
    case "revision":
      return "The reader is revising: compress hard, keep only the essentials and a quick-recall structure.";
    default:
      return "The reader wants clear, accurate general study notes.";
  }
}
