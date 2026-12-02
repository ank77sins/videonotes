export interface SearchResult {
  title: string;
  snippet: string;
  url: string;
  source: "wikipedia" | "duckduckgo";
}

export type SearchFn = (query: string, signal?: AbortSignal) => Promise<SearchResult[]>;

const TIMEOUT_MS = 6000;
const WIKI_UA = "VideoNotes/1.0 (study notes fact-check)";

/** Snippets that are really bibliography/reference noise rather than prose. */
const CITATION_LIKE =
  /\b(ISBN|OCLC|doi:|S2CID|JSTOR|Retrieved\s+\d|Archived from the original|pp?\.\s*\d)/i;

/** Web verification runs by default; set VIDEONOTES_WEB_SEARCH=off to disable. */
export function isSearchEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return (env.VIDEONOTES_WEB_SEARCH ?? "").toLowerCase() !== "off";
}

function stripHtml(input: string): string {
  return input
    .replace(/<[^>]*>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when a snippet is mostly bibliography/citation noise, not readable prose. */
export function isCitationLike(snippet: string): boolean {
  return CITATION_LIKE.test(snippet);
}

/**
 * Fetches the clean lead paragraph for a Wikipedia page. Search snippets are
 * keyword-in-context fragments that often land in the references section, so we
 * prefer the article intro (REST summary) whenever it is available.
 */
async function wikipediaExtract(title: string, signal?: AbortSignal): Promise<string> {
  try {
    const res = await fetch(
      `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, "_"))}`,
      {
        signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
        headers: { "User-Agent": WIKI_UA, Accept: "application/json" },
      },
    );
    if (!res.ok) return "";
    const data = (await res.json()) as { extract?: string; type?: string };
    if (data.type === "disambiguation") return "";
    return stripHtml(data.extract ?? "");
  } catch {
    return "";
  }
}

/** Keyless Wikipedia search — strongest signal for acts, years, articles and names. */
export async function wikipediaSearch(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const url =
    "https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=3&srsearch=" +
    encodeURIComponent(query);
  const res = await fetch(url, {
    signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
    headers: { "User-Agent": WIKI_UA },
  });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    query?: { search?: { title?: string; snippet?: string; pageid?: number }[] };
  };
  const hits = (data.query?.search ?? []).filter((item) => item.title);
  const extracts = await Promise.all(hits.map((item) => wikipediaExtract(item.title ?? "", signal)));
  return hits.map((item, index) => {
    const snippet = extracts[index] || stripHtml(item.snippet ?? "");
    return {
      title: item.title ?? "",
      snippet,
      url: item.pageid ? `https://en.wikipedia.org/?curid=${item.pageid}` : "https://en.wikipedia.org",
      source: "wikipedia" as const,
    };
  });
}

/** Keyless DuckDuckGo Instant Answer API — general fallback. */
export async function duckDuckGoSearch(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const url =
    "https://api.duckduckgo.com/?format=json&no_html=1&skip_disambig=1&q=" + encodeURIComponent(query);
  const res = await fetch(url, { signal: signal ?? AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return [];
  const data = (await res.json()) as {
    AbstractText?: string;
    AbstractURL?: string;
    Heading?: string;
    RelatedTopics?: ({ Text?: string; FirstURL?: string; Topics?: { Text?: string; FirstURL?: string }[] })[];
  };
  const results: SearchResult[] = [];
  if (data.AbstractText) {
    results.push({
      title: data.Heading || query,
      snippet: stripHtml(data.AbstractText),
      url: data.AbstractURL || "https://duckduckgo.com",
      source: "duckduckgo",
    });
  }
  for (const topic of data.RelatedTopics ?? []) {
    if (topic.Text && topic.FirstURL) {
      results.push({ title: query, snippet: stripHtml(topic.Text), url: topic.FirstURL, source: "duckduckgo" });
    }
    for (const nested of topic.Topics ?? []) {
      if (nested.Text && nested.FirstURL) {
        results.push({ title: query, snippet: stripHtml(nested.Text), url: nested.FirstURL, source: "duckduckgo" });
      }
    }
  }
  return results.slice(0, 3);
}

/**
 * Default search: Wikipedia first, DuckDuckGo as fallback. Both are keyless,
 * so this works with no account or API key. Never throws — a failed provider
 * simply contributes no results.
 */
export const webSearch: SearchFn = async (query, signal) => {
  const wiki = await wikipediaSearch(query, signal).catch(() => [] as SearchResult[]);
  if (wiki.length) return wiki;
  return duckDuckGoSearch(query, signal).catch(() => [] as SearchResult[]);
};
