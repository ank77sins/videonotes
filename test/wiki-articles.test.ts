import { describe, expect, test } from "bun:test";
import { normalizeBrief } from "../src/lib/study/brief";
import { parseResolved, resolveWikiArticles, staticArticles } from "../src/lib/study/wiki-articles";
import { duckDuckGoWebSearch, fetchWikipediaArticles } from "../src/core/search/provider";

describe("wiki article resolution", () => {
  test("maps Indian Polity to real constitution articles", () => {
    const resolved = staticArticles(normalizeBrief({ subject: "Indian Polity", category: "polity" }));
    expect(resolved.articles).toContain("Constitution of India");
    expect(resolved.articles).toContain("Politics of India");
    expect(resolved.articles.every((title) => !/ISBN|Laxmikanth/i.test(title))).toBe(true);
  });

  test("infers the category from the subject when it is unset", () => {
    const resolved = staticArticles(normalizeBrief({ subject: "Indian polity and governance", category: "" }));
    expect(resolved.articles).toContain("Constitution of India");
  });

  test("parses strict JSON replies", () => {
    const resolved = parseResolved(
      '```json\n{"articles":["Constitution of India","Politics of India"],"searchTerms":["indian polity"]}\n```',
    );
    expect(resolved?.articles).toEqual(["Constitution of India", "Politics of India"]);
    expect(resolved?.searchTerms).toEqual(["indian polity"]);
  });

  test("rejects book titles and citation junk", () => {
    const resolved = parseResolved(
      '{"articles":["Indian Polity by Laxmikanth ISBN 123","Constitution of India"],"searchTerms":[]}',
    );
    expect(resolved?.articles).toEqual(["Constitution of India"]);
  });

  test("returns null when nothing usable is present", () => {
    expect(parseResolved("sorry, I cannot help")).toBeNull();
    expect(parseResolved('{"articles":[]}')).toBeNull();
  });

  test("falls back to the static map without an LLM", async () => {
    const resolved = await resolveWikiArticles(normalizeBrief({ subject: "Indian Polity", category: "polity" }));
    expect(resolved.articles).toContain("Constitution of India");
  });
});

const realFetch = globalThis.fetch;

describe("wikipedia article reader", () => {
  test("parses batched extracts and drops missing pages", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({
          query: {
            pages: {
              "1": {
                title: "Constitution of India",
                extract: "The Constitution of India is the supreme legal document of India, and the longest written constitution.",
                pageid: 1,
              },
              "-1": { title: "Nonexistent", missing: "" },
            },
          },
        }),
        { status: 200 },
      )) as unknown as typeof fetch;

    const articles = await fetchWikipediaArticles(["Constitution of India", "Nonexistent"]);
    expect(articles.length).toBe(1);
    expect(articles[0].title).toBe("Constitution of India");
    expect(articles[0].extract).toContain("supreme legal document");
    globalThis.fetch = realFetch;
  });

  test("returns an empty list on network failure", async () => {
    globalThis.fetch = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    expect(await fetchWikipediaArticles(["Constitution of India"])).toEqual([]);
    globalThis.fetch = realFetch;
  });
});

describe("duckduckgo html fallback", () => {
  test("parses titles, snippets and real urls", async () => {
    const html = [
      '<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fpolity">Indian Polity Notes</a>',
      '<a class="result__snippet">Polity covers the constitution and governance of India.</a>',
    ].join("\n");
    globalThis.fetch = (async () => new Response(html, { status: 200 })) as unknown as typeof fetch;
    const results = await duckDuckGoWebSearch("indian polity");
    expect(results[0].title).toBe("Indian Polity Notes");
    expect(results[0].url).toBe("https://example.com/polity");
    expect(results[0].snippet).toContain("constitution");
    globalThis.fetch = realFetch;
  });

  test("returns an empty list when the request fails", async () => {
    globalThis.fetch = (async () => new Response("", { status: 500 })) as unknown as typeof fetch;
    expect(await duckDuckGoWebSearch("indian polity")).toEqual([]);
    globalThis.fetch = realFetch;
  });
});
