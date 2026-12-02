const YEAR = /\b(1[0-9]{3}|20[0-9]{2})\b/;
const REFERENCE = /\b(Article|Section|Act|Amendment|Schedule|Part)\b/i;
const SUPERLATIVE = /\b(first|only|largest|smallest|oldest|earliest|last|longest|highest|lowest)\b/i;
const QUOTED_NAME = /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+)\b/;

function stripMarkup(line: string): string {
  return line
    .replace(/^\s*#{1,6}\s+/, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/, "")
    .replace(/\[[^\]]*\]/g, " ")
    .replace(/[*_`>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function trimWords(text: string, maxWords: number): string {
  const words = text.split(" ").filter(Boolean);
  return words.length > maxWords ? words.slice(0, maxWords).join(" ") : text;
}

/**
 * Extracts up to `max` short search queries from one review chunk. Pure
 * heuristics (no model call): it targets the facts most likely to be wrong —
 * years, Act/Article references, superlatives and named entities.
 */
export function extractClaims(text: string, max = 4): string[] {
  const queries: string[] = [];
  const seen = new Set<string>();
  let heading = "";

  const push = (query: string) => {
    const clean = trimWords(query.replace(/\s+/g, " ").trim(), 14);
    if (clean.length < 4) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    queries.push(clean);
  };

  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) continue;

    if (/^#{2,6}\s+/.test(line)) {
      heading = stripMarkup(line).replace(/\s*\[\d+(?::\d+)?\]\s*$/, "").trim();
      continue;
    }
    if (!/^\s*(?:[-*+]|\d+\.)\s+/.test(line)) continue;

    const body = stripMarkup(line);
    if (body.length < 6) continue;

    const factLike = YEAR.test(body) || REFERENCE.test(body) || SUPERLATIVE.test(body);
    if (!factLike) continue;

    const subject = QUOTED_NAME.exec(body)?.[1] ?? "";
    const query = [heading, subject, trimWords(body, 10)].filter(Boolean).join(" ");
    push(query);
    if (queries.length >= max) return queries;
  }

  if (!queries.length && heading) push(heading);
  return queries.slice(0, max);
}
