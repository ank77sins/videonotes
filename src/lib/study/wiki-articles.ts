import { complete, isConfigured } from "@/lib/llm";
import type { LlmConfig, StudyBrief } from "../types";
import { detectCategory } from "./question-bank";

export interface ResolvedArticles {
  /** Canonical Wikipedia article titles, most relevant first. */
  articles: string[];
  /** Extra search terms for the fallback search path. */
  searchTerms: string[];
}

const MAX_ARTICLES = 5;
const MAX_SEARCH_TERMS = 4;

/**
 * Keyword → canonical Wikipedia article titles for common exam subjects.
 * These are real encyclopedic articles, not books or course names, so they
 * resolve reliably even when the subject name itself is a textbook title.
 */
const STATIC_ARTICLE_MAP: Record<string, string[]> = {
  polity: [
    "Constitution of India",
    "Politics of India",
    "Fundamental rights in India",
    "Government of India",
    "Judiciary of India",
  ],
  history: [
    "History of India",
    "Indian independence movement",
    "British Raj",
    "Mughal Empire",
  ],
  geography: [
    "Geography of India",
    "Climate of India",
    "List of rivers of India",
    "States and union territories of India",
  ],
  science: ["Science and technology in India", "Physics", "Biology", "Chemistry"],
  maths: ["Mathematics", "Arithmetic", "Algebra", "Geometry"],
  economics: [
    "Economy of India",
    "Reserve Bank of India",
    "Banking in India",
    "Taxation in India",
  ],
  coding: ["Computer programming", "Algorithm", "Data structure", "JavaScript"],
  general: ["India", "Constitution of India"],
};

/** Additional keywords that hint at a category when the subject name is fuzzy. */
const CATEGORY_KEYWORDS: Record<string, string[]> = {
  polity: ["polity", "constitution", "governance", "civics", "parliament", "judiciary", "election"],
  history: ["history", "historical", "ancient", "medieval", "modern", "freedom struggle", "mughal", "colonial"],
  geography: ["geography", "climate", "river", "mountain", "monsoon", "map"],
  science: ["science", "physics", "chemistry", "biology", "technology"],
  maths: ["maths", "mathematics", "math", "algebra", "geometry", "arithmetic"],
  economics: ["economy", "economics", "finance", "banking", "budget", "gdp", "tax"],
  coding: ["coding", "programming", "developer", "software", "algorithm", "javascript", "python"],
};

function normaliseCategory(category: string, subject: string): string {
  const key = category.trim().toLowerCase();
  if (STATIC_ARTICLE_MAP[key]) return key;
  const lower = subject.toLowerCase();
  for (const [name, keywords] of Object.entries(CATEGORY_KEYWORDS)) {
    if (keywords.some((word) => lower.includes(word))) return name;
  }
  const detected = detectCategory(subject);
  return STATIC_ARTICLE_MAP[detected] ? detected : "general";
}

/** Static, keyless fallback: map the subject to known articles + search terms. */
export function staticArticles(brief: StudyBrief): ResolvedArticles {
  const category = normaliseCategory(brief.category, brief.subject);
  const articles = STATIC_ARTICLE_MAP[category] ?? STATIC_ARTICLE_MAP.general;
  const subject = brief.subject.trim();
  const searchTerms = [
    [subject, brief.region, brief.era].filter(Boolean).join(" "),
    ...brief.focusPoints.slice(0, 2).map((point) => `${subject} ${point}`),
  ].filter(Boolean);
  return {
    articles: [...new Set([...articles, subject].filter(Boolean))].slice(0, MAX_ARTICLES),
    searchTerms: [...new Set(searchTerms)].slice(0, MAX_SEARCH_TERMS),
  };
}

const JUNK_TITLE = /\b(ISBN|OCLC|doi|journal|textbook|pdf|notes?)\b/i;

function cleanTitles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.replace(/\s+/g, " ").trim().replace(/^["'`]|["'`]$/g, ""))
    .filter((item) => item.length >= 3 && item.length <= 80 && !JUNK_TITLE.test(item))
    .slice(0, MAX_ARTICLES);
}

/** Pulls `{articles, searchTerms}` out of a possibly noisy LLM reply. */
export function parseResolved(raw: string): ResolvedArticles | null {
  const cleaned = raw.replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  const candidate = first !== -1 && last !== -1 ? cleaned.slice(first, last + 1) : cleaned;
  try {
    const parsed = JSON.parse(candidate) as { articles?: unknown; searchTerms?: unknown };
    const articles = cleanTitles(parsed.articles);
    const searchTerms = cleanTitles(parsed.searchTerms).slice(0, MAX_SEARCH_TERMS);
    if (!articles.length) return null;
    return { articles, searchTerms };
  } catch {
    return null;
  }
}

const SYSTEM_PROMPT =
  "You map a study subject to Wikipedia article titles. " +
  "Reply with STRICT JSON only: {\"articles\": string[], \"searchTerms\": string[]}. " +
  "`articles` must be real English Wikipedia article titles (e.g. \"Constitution of India\"), never book titles, course names or URLs. " +
  "Return 3-5 articles, most relevant first. `searchTerms` are up to 4 short web queries for the same subject. No prose.";

/**
 * Resolves the brief to canonical Wikipedia articles. Uses one LLM call when a
 * provider is configured, and falls back to the static keyword map otherwise.
 */
export async function resolveWikiArticles(
  brief: StudyBrief,
  llm?: LlmConfig,
): Promise<ResolvedArticles> {
  const fallback = staticArticles(brief);
  if (!llm || !isConfigured(llm)) return fallback;

  try {
    const reply = await complete(
      llm,
      [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: [
            `Subject: ${brief.subject}`,
            brief.region ? `Region: ${brief.region}` : "",
            brief.era ? `Era: ${brief.era}` : "",
            brief.exam ? `Exam: ${brief.exam}` : "",
            brief.focusPoints.length ? `Focus: ${brief.focusPoints.join("; ")}` : "",
          ]
            .filter(Boolean)
            .join("\n"),
        },
      ],
      { temperature: 0, maxTokens: 220, timeoutMs: 15000 },
    );
    const resolved = parseResolved(reply);
    if (!resolved) return fallback;
    return {
      articles: [...new Set([...resolved.articles, ...fallback.articles])].slice(0, MAX_ARTICLES),
      searchTerms: [...new Set([...resolved.searchTerms, ...fallback.searchTerms])].slice(0, MAX_SEARCH_TERMS),
    };
  } catch {
    return fallback;
  }
}
