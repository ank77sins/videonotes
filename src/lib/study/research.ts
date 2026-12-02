import { countTokens } from "@/core/tokens";
import {
  duckDuckGoWebSearch,
  fetchWikipediaArticles,
  isCitationLike,
  wikipediaSearch,
  type SearchFn,
  type WikiArticle,
} from "@/core/search/provider";
import type { LlmConfig, StudyBrief } from "../types";
import { resolveWikiArticles } from "./wiki-articles";

export interface ResearchResult {
  facts: string;
  sources: { title: string; url: string }[];
}

export interface ResearchOptions {
  maxQueries?: number;
  maxTokens?: number;
  /** Wikipedia search used when the resolved articles are too thin. */
  search?: SearchFn;
  /** Last-resort general web search. */
  web?: SearchFn;
  /** Article reader (injectable for tests). */
  readArticles?: (titles: string[], signal?: AbortSignal) => Promise<WikiArticle[]>;
  /** LLM used once to name the canonical articles. */
  llm?: LlmConfig;
  signal?: AbortSignal;
}

const DEFAULT_MAX_QUERIES = 3;
const DEFAULT_MAX_TOKENS = 900;
const SEARCH_TIMEOUT_MS = 8000;
const MAX_LINES_PER_QUERY = 2;
const MAX_SNIPPET_CHARS = 420;
const MAX_ARTICLE_CHARS = 600;
const MIN_FACTS_CHARS = 200;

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

/** Keeps the first `limit` chars of a snippet without cutting mid-word. */
function clip(text: string, limit = MAX_SNIPPET_CHARS): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= limit) return clean;
  const cut = clean.slice(0, limit);
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > limit / 2 ? cut.slice(0, lastSpace) : cut).trim() + "…";
}

/** True when the subject already names the region/era (e.g. "Indian Polity" + India). */
function mentions(subject: string, word: string): boolean {
  const needle = word.trim().toLowerCase().slice(0, 4);
  return needle.length >= 4 && subject.toLowerCase().includes(needle);
}

/** Builds fallback search queries from the brief so results match the reader's scope. */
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

interface Collector {
  lines: string[];
  sources: { title: string; url: string }[];
  seen: Set<string>;
  maxTokens: number;
}

function tryAdd(collector: Collector, title: string, snippet: string, url: string, source: string): boolean {
  if (!snippet || isCitationLike(snippet)) return false;
  const key = `${title}|${snippet.slice(0, 60)}`.toLowerCase();
  if (collector.seen.has(key)) return false;
  const line = `- [${source}] ${title}: ${snippet}`;
  if (countTokens([...collector.lines, line].join("\n")) > collector.maxTokens) return false;
  collector.seen.add(key);
  collector.lines.push(line);
  if (url && collector.sources.length < 6) collector.sources.push({ title, url });
  return true;
}

/** Reads the resolved articles directly — the accurate path. */
async function gatherFromArticles(
  collector: Collector,
  brief: StudyBrief,
  options: ResearchOptions,
  signal: AbortSignal,
): Promise<void> {
  const { articles } = await resolveWikiArticles(brief, options.llm);
  const reader = options.readArticles ?? fetchWikipediaArticles;
  const pages = await reader(articles, signal).catch(() => [] as WikiArticle[]);
  for (const page of pages) {
    tryAdd(collector, page.title, clip(page.extract, MAX_ARTICLE_CHARS), page.url, "wikipedia");
  }
}

/** Keyword search over Wikipedia using the reader's focus terms. */
async function gatherFromSearch(
  collector: Collector,
  brief: StudyBrief,
  options: ResearchOptions,
  signal: AbortSignal,
): Promise<void> {
  const search = options.search ?? wikipediaSearch;
  const queries = researchQueries(brief, options.maxQueries ?? DEFAULT_MAX_QUERIES);
  if (!queries.length) return;
  const settled = await Promise.allSettled(queries.map((query) => search(query, signal)));
  for (let index = 0; index < settled.length; index++) {
    const outcome = settled[index];
    if (outcome.status !== "fulfilled") continue;
    const keywords = queryKeywords(queries[index]);
    let used = 0;
    for (const result of outcome.value) {
      if (used >= MAX_LINES_PER_QUERY) break;
      const text = clip(result.snippet);
      const haystack = `${result.title} ${text}`.toLowerCase();
      if (keywords.length && !keywords.some((word) => haystack.includes(word.slice(0, 5)))) continue;
      if (tryAdd(collector, result.title, text, result.url, result.source)) used++;
    }
  }
}

/** Last resort: general web results. */
async function gatherFromWeb(
  collector: Collector,
  brief: StudyBrief,
  options: ResearchOptions,
  signal: AbortSignal,
): Promise<void> {
  const web = options.web ?? duckDuckGoWebSearch;
  const queries = researchQueries(brief, 2);
  if (!queries.length) return;
  const settled = await Promise.allSettled(queries.map((query) => web(query, signal)));
  for (let index = 0; index < settled.length; index++) {
    const outcome = settled[index];
    if (outcome.status !== "fulfilled") continue;
    const keywords = queryKeywords(queries[index]);
    let used = 0;
    for (const result of outcome.value) {
      if (used >= MAX_LINES_PER_QUERY) break;
      const text = clip(result.snippet);
      const haystack = `${result.title} ${text}`.toLowerCase();
      if (keywords.length && !keywords.some((word) => haystack.includes(word.slice(0, 5)))) continue;
      if (tryAdd(collector, result.title, text, result.url, "web")) used++;
    }
  }
}

/**
 * Gathers a compact, accurate subject brief: read the resolved Wikipedia
 * articles first, fall back to Wikipedia search, then DuckDuckGo as a last
 * resort. Never throws — a failed lookup simply yields fewer facts.
 */
export async function researchSubject(
  brief: StudyBrief,
  options: ResearchOptions = {},
): Promise<ResearchResult> {
  const collector: Collector = {
    lines: [],
    sources: [],
    seen: new Set(),
    maxTokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
  };
  if (!brief.subject.trim()) return { facts: "", sources: [] };

  try {
    const signal = options.signal ?? AbortSignal.timeout(SEARCH_TIMEOUT_MS);
    await gatherFromArticles(collector, brief, options, signal);
    const articleChars = collector.lines.join("\n").length;
    if (articleChars < MIN_FACTS_CHARS) await gatherFromSearch(collector, brief, options, signal);
    if (!collector.lines.length) await gatherFromWeb(collector, brief, options, signal);
    return { facts: collector.lines.join("\n"), sources: collector.sources };
  } catch {
    return { facts: collector.lines.join("\n"), sources: collector.sources };
  }
}
