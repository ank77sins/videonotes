import { countTokens } from "../tokens";
import { extractClaims } from "./claims";
import { webSearch, type SearchFn } from "./provider";

export interface GatherEvidenceOptions {
  /** Max search queries per chunk (default 4). */
  maxQueries?: number;
  /** Max tokens of evidence handed to the model (default 1800). */
  maxTokens?: number;
  /** Injectable search implementation (used by tests). */
  search?: SearchFn;
  signal?: AbortSignal;
  onLog?: (message: string) => void;
}

const DEFAULT_MAX_QUERIES = 4;
const DEFAULT_MAX_TOKENS = 1800;
const SEARCH_TIMEOUT_MS = 7000;

/**
 * Turns one review chunk into a compact block of web evidence for the model.
 * Wikipedia is the primary source, DuckDuckGo the fallback; both are keyless.
 * Never throws: on any failure it returns "" so review proceeds on AI knowledge.
 */
export async function gatherEvidence(text: string, options: GatherEvidenceOptions = {}): Promise<string> {
  const maxQueries = options.maxQueries ?? DEFAULT_MAX_QUERIES;
  const maxTokens = options.maxTokens ?? DEFAULT_MAX_TOKENS;
  const search = options.search ?? webSearch;

  try {
    const queries = extractClaims(text, maxQueries);
    if (!queries.length) return "";

    const signal = options.signal ?? AbortSignal.timeout(SEARCH_TIMEOUT_MS);
    const settled = await Promise.allSettled(queries.map((query) => search(query, signal)));

    const lines: string[] = [];
    const seen = new Set<string>();
    for (const outcome of settled) {
      if (outcome.status !== "fulfilled") continue;
      for (const result of outcome.value) {
        const snippet = result.snippet.replace(/\s+/g, " ").trim();
        if (!snippet) continue;
        const key = `${result.title}|${snippet.slice(0, 60)}`.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push(`- [${result.source}] ${result.title}: ${snippet} (${result.url})`);
      }
    }

    if (!lines.length) return "";

    const kept: string[] = [];
    for (const line of lines) {
      const candidate = [...kept, line].join("\n");
      if (countTokens(candidate) > maxTokens) break;
      kept.push(line);
    }
    return kept.join("\n");
  } catch (error) {
    options.onLog?.(
      `[SEARCH] Web verification unavailable (${
        error instanceof Error ? error.message.slice(0, 100) : "error"
      }); using AI knowledge only.`,
    );
    return "";
  }
}
