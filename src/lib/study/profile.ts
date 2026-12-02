import type { LearnerProfile, StudyBrief } from "../types";
import { normalizeBrief } from "./brief";

const PROFILE_KEY = "ytpdf.profile.v1";

const GOALS = ["exam", "general", "research", "revision"] as const;
const FORMATS = ["cheatsheet", "summary", "flashcards", "quiz"] as const;
const DEPTHS = ["cheatsheet", "brief", "standard", "detailed", "exhaustive"] as const;

function pick<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

export function loadProfile(): LearnerProfile {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(PROFILE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      defaultExam: typeof parsed.defaultExam === "string" ? parsed.defaultExam : undefined,
      defaultLevel: typeof parsed.defaultLevel === "string" ? parsed.defaultLevel : undefined,
      defaultLanguage:
        typeof parsed.defaultLanguage === "string" ? parsed.defaultLanguage : undefined,
      defaultFormat: pick(parsed.defaultFormat, FORMATS),
      defaultDepth: pick(parsed.defaultDepth, DEPTHS),
      defaultGoal: pick(parsed.defaultGoal, GOALS),
    };
  } catch {
    return {};
  }
}

export function saveProfile(profile: LearnerProfile): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  } catch {
    // storage may be full or blocked
  }
}

/** Folds a finished brief back into the saved defaults for next time. */
export function rememberBrief(brief: StudyBrief): LearnerProfile {
  const previous = loadProfile();
  const next: LearnerProfile = {
    ...previous,
    defaultExam: brief.exam || previous.defaultExam,
    defaultLevel: brief.level || previous.defaultLevel,
    defaultLanguage: brief.language || previous.defaultLanguage,
    defaultFormat: brief.outputFormat,
    defaultDepth: brief.depth,
    defaultGoal: brief.goal,
  };
  saveProfile(next);
  return next;
}

/** Pre-fills a draft brief from the saved profile. */
export function briefFromProfile(
  base: Partial<StudyBrief>,
  profile: LearnerProfile = loadProfile(),
): StudyBrief {
  return normalizeBrief({
    ...base,
    exam: base.exam ?? profile.defaultExam,
    level: base.level ?? profile.defaultLevel,
    language: base.language ?? profile.defaultLanguage,
    outputFormat: base.outputFormat ?? profile.defaultFormat,
    depth: base.depth ?? profile.defaultDepth,
    goal: base.goal ?? profile.defaultGoal,
  });
}
