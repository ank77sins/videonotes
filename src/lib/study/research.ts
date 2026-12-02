import { countTokens } from "@/core/tokens";
import { isCitationLike, webSearch, type SearchFn } from "@/core/search/provider";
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
const MAX_LINES_PER_QUERY = 2;
const MAX_SNIPPET_CHARS = 420;

const STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "about", "into", "over", "this", "that",
  "these", "those", "their", "there", "which", "what", "when", "where", "while",
  "your", "have", "been", "were", "will", "would", "could", "should", "also",
]);

/** Significant words of a query, used to drop off-topic search hits. */
function queryKeywords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 4 && !STOPWORDS.has(word));
}

/** Keeps the first ~420 chars of a snippet without cutting mid-word. */
function clipSnippet(snippet: string): string {
  const clean = snippet.replace(/\s+/g, " ").trim();
  if (clean.length <= MAX_SNIPPET_CHARS) return clean;
  const cut = clean.slice(0, MAX_SNIPPET_CHARS);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 200 ? cut.slice(0, lastSpace) : cut).trim() + "…";
}

/** True when the subject already names the region/era (e.g. "Indian Polity" + India). */
function mentions(subject: string, word: string): boolean {
  const needle = word.trim().toLowerCase().slice(0, 4);
  return needle.length >= 4 && subject.toLowerCase().includes(needle);
}

/** Builds the search queries from the brief so results match the reader's scope. */
export function researchQueries(brief: StudyBrief, max = DEFAULT_MAX_QUERIES): string[] {
  const subject = brief.subject.trim();
  if (!subject) return [];
  const queries: string[] = [];
  const region = brief.region && !mentions(subject, brief.region) ? brief.region : "";
  const era = brief.era && !mentions(subject, brief.era) ? brief.era : "";
  const scope = [region, era].filter(Boolean).join(" ");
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
    for (let index = 0; index < settled.length; index++) {
      const outcome = settled[index];
      if (outcome.status !== "fulfilled") continue;
      const query = queries[index];
      const keywords = queryKeywords(query);
      const checkRelevance = /[a-z]/i.test(query);
      let used = 0;
      for (const result of outcome.value) {
        if (used >= MAX_LINES_PER_QUERY) break;
        const snippet = clipSnippet(result.snippet);
        if (!snippet || isCitationLike(snippet)) continue;
        if (checkRelevance && !keywords.some((word) => `${result.title} ${snippet}`.toLowerCase().includes(word.slice(0, 5)))) {
          continue;
        }
        const key = `${result.title}|${snippet.slice(0, 60)}`.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const line = `- [${result.source}] ${result.title}: ${snippet}`;
        const candidate = [...lines, line].join("\n");
        if (countTokens(candidate) > maxTokens) continue;
        lines.push(line);
        used++;
        if (result.url && sources.length < 6) sources.push({ title: result.title, url: result.url });
      }
    }
    return { facts: lines.join("\n"), sources };
  } catch {
    return { facts: "", sources: [] };
  }
}
