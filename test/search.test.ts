import { describe, expect, test } from "bun:test";
import { extractClaims } from "../src/core/search/claims";
import { gatherEvidence } from "../src/core/search/fact-check";
import type { SearchResult } from "../src/core/search/provider";
import { countTokens } from "../src/core/tokens";

describe("claim extraction", () => {
  test("targets facts with years, acts and references", () => {
    const text = [
      "## Regulating Act 1773 [1:49]",
      "- The Act created the post of Governor-General in 1773.",
      "- The Charter Act 1853 added six members.",
      "- This is just a normal sentence with no facts.",
    ].join("\n");
    const claims = extractClaims(text, 4);
    expect(claims.length).toBeGreaterThan(0);
    expect(claims.join(" ")).toContain("1773");
    expect(claims.join(" ")).toContain("1853");
  });

  test("dedupes and caps the number of queries", () => {
    const line = "## Topic\n- The Act of 1784 was important.\n";
    const claims = extractClaims(line.repeat(10), 3);
    expect(claims.length).toBeLessThanOrEqual(3);
    expect(new Set(claims).size).toBe(claims.length);
  });

  test("falls back to the heading when there are no fact-like bullets", () => {
    const claims = extractClaims("## Pitt's India Act\n\nJust prose with nothing checkable.", 4);
    expect(claims[0]).toContain("Pitt");
  });
});

describe("gatherEvidence", () => {
  const fakeSearch = async (query: string): Promise<SearchResult[]> => [
    {
      title: "Pitt's India Act 1784",
      snippet: `The Pitt's India Act of 1784 followed the Regulating Act. Query: ${query}`,
      url: "https://en.wikipedia.org/wiki/Pitts_India_Act",
      source: "wikipedia",
    },
  ];

  test("builds a compact evidence block from search results", async () => {
    const text = "## Pitt's India Act 1833\n- The Act was passed in 1833.\n";
    const evidence = await gatherEvidence(text, { search: fakeSearch });
    expect(evidence).toContain("Pitt's India Act 1784");
    expect(evidence).toContain("wikipedia");
  });

  test("stays within the token budget", async () => {
    const text = "## Topic 1773\n- A fact about 1773 and 1853 and Article 21.\n";
    const evidence = await gatherEvidence(text, { search: fakeSearch, maxTokens: 40 });
    expect(countTokens(evidence)).toBeLessThanOrEqual(40);
  });

  test("returns empty string when search fails", async () => {
    const evidence = await gatherEvidence("## Topic\n- Fact 1773.", {
      search: async () => {
        throw new Error("network down");
      },
    });
    expect(evidence).toBe("");
  });

  test("returns empty string when there are no claims", async () => {
    const evidence = await gatherEvidence("Plain prose only, with nothing checkable here.", { search: fakeSearch });
    expect(evidence).toBe("");
  });
});
