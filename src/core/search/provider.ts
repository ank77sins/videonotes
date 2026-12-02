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

export interface WikiArticle {
  title: string;
  extract: string;
  url: string;
}

/**
 * Reads the lead section of several Wikipedia articles in a single request.
 * This is the accurate path: we name the right articles, then read them,
 * instead of trusting keyword search to land on the right page.
 */
export async function fetchWikipediaArticles(
  titles: string[],
  signal?: AbortSignal,
): Promise<WikiArticle[]> {
  const cleaned = [...new Set(titles.map((title) => title.trim()).filter(Boolean))].slice(0, 8);
  if (!cleaned.length) return [];
  const url =
    "https://en.wikipedia.org/w/api.php?action=query&format=json&prop=extracts" +
    "&exintro=1&explaintext=1&redirects=1&titles=" +
    encodeURIComponent(cleaned.join("|"));
  try {
    const res = await fetch(url, {
      signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": WIKI_UA },
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      query?: {
        pages?: Record<string, { title?: string; extract?: string; missing?: string; pageid?: number }>;
      };
    };
    const pages = Object.values(data.query?.pages ?? {});
    return pages
      .filter((page) => !page.missing && page.extract && page.extract.trim().length > 40)
      .map((page) => ({
        title: page.title ?? "",
        extract: stripHtml(page.extract ?? ""),
        url: page.pageid
          ? `https://en.wikipedia.org/?curid=${page.pageid}`
          : `https://en.wikipedia.org/wiki/${encodeURIComponent((page.title ?? "").replace(/ /g, "_"))}`,
      }));
  } catch {
    return [];
  }
}

function decodeDuckUrl(href: string): string {
  const match = href.match(/[?&]uddg=([^&]+)/);
  if (match) {
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return href;
    }
  }
  return href.startsWith("//") ? `https:${href}` : href;
}

/**
 * Keyless DuckDuckGo HTML results — last-resort general web fallback.
 * Never throws; a failed fetch simply yields no results.
 */
export async function duckDuckGoWebSearch(query: string, signal?: AbortSignal): Promise<SearchResult[]> {
  try {
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
      signal: signal ?? AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "User-Agent":
          "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122 Safari/537.36",
      },
    });
    if (!res.ok) return [];
    const html = await res.text();
    const linkRe = /<a[^>]+class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
    const snippetRe = /<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
    const titles: { title: string; url: string }[] = [];
    const snippets: string[] = [];
    for (const match of html.matchAll(linkRe)) {
      titles.push({ url: decodeDuckUrl(match[1]), title: stripHtml(match[2]) });
    }
    for (const match of html.matchAll(snippetRe)) {
      snippets.push(stripHtml(match[1]));
    }
    return titles.slice(0, 6).map((item, index) => ({
      title: item.title,
      snippet: snippets[index] ?? "",
      url: item.url,
      source: "duckduckgo" as const,
    }));
  } catch {
    return [];
  }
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
