import { countTokens } from "@/core/tokens";
import { webSearch, type SearchFn } from "@/core/search/provider";
import type { StudyBrief } from "../types";

export interface ResearchResult {
  facts: string;
  sources: { title: string; url: string }[];
}

export interface ResearchOptions {
  maxQueries?: number;
  maxTokens?: number;
  search?: SearchFn;
  signal?: AbortSignal;
}

const DEFAULT_MAX_QUERIES = 3;
const DEFAULT_MAX_TOKENS = 900;
const SEARCH_TIMEOUT_MS = 8000;

/** Builds the search queries from the brief so results match the reader's scope. */
export function researchQueries(brief: StudyBrief, max = DEFAULT_MAX_QUERIES): string[] {
  const subject = brief.subject.trim();
  if (!subject) return [];
  const queries: string[] = [];
  const scope = [brief.region, brief.era].filter(Boolean).join(" ");
  queries.push(scope ? `${subject} ${scope}` : subject);
  if (brief.focusPoints.length) {
    queries.push(`${subject} ${brief.focusPoints[0]}`);
  }
  if (brief.goal === "exam" && brief.exam) {
    queries.push(`${subject} ${brief.exam} syllabus`);
  }
  return [...new Set(queries.filter(Boolean))].slice(0, max);
}

/**
 * Gathers a compact subject brief from Wikipedia (primary) and DuckDuckGo
 * (fallback). Never throws: a failed lookup simply yields no facts.
 */
export async function researchSubject(
  brief: StudyBrief,
  options: ResearchOptions = {},
): Promise<ResearchResult> {
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const search = options.search ?? webSearch;
  const queries = researchQueries(brief, options.maxQueries ?? DEFAULT_MAX_QUERIES);
  if (!queries.length) return { facts: "", sources: [] };

  try {
    const signal = options.signal ?? AbortSignal.timeout(SEARCH_TIMEOUT_MS);
    const settled = await Promise.allSettled(queries.map((query) => search(query, signal)));
    const lines: string[] = [];
    const sources: { title: string; url: string }[] = [];
    const seen = new Set<string>();
    for (const outcome of settled) {
      if (outcome.status !== "fulfilled") continue;
      for (const result of outcome.value) {
        const snippet = result.snippet.replace(/\s+/g, " ").trim();
        if (!snippet) continue;
        const key = `${result.title}|${snippet.slice(0, 60)}`.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const line = `- [${result.source}] ${result.title}: ${snippet}`;
        const candidate = [...lines, line].join("\n");
        if (countTokens(candidate) > maxTokens) continue;
        lines.push(line);
        if (result.url && sources.length < 6) sources.push({ title: result.title, url: result.url });
      }
    }
    return { facts: lines.join("\n"), sources };
  } catch {
    return { facts: "", sources: [] };
  }
}
