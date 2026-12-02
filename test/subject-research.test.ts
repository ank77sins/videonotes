import { describe, expect, test } from "bun:test";
import { normalizeBrief } from "../src/lib/study/brief";
import { researchQueries, researchSubject } from "../src/lib/study/research";
import type { SearchFn, SearchResult, WikiArticle } from "../src/core/search/provider";
import { masterpackToNotes, parseFlashcards, parseQuizMarkdown } from "../src/core/notes-adapter";
import { countTokens } from "../src/core/tokens";
import type { Masterpack } from "../src/core/types";

function brief(overrides: Record<string, unknown> = {}) {
  return normalizeBrief({ subject: "Modern Indian History", ...overrides });
}

const noArticles = async (): Promise<WikiArticle[]> => [];
const noWeb: SearchFn = async () => [];

const fakeSearch: SearchFn = async (query) => [
  {
    title: `Result for ${query}`,
    snippet: "The Regulating Act 1773 made the Governor of Bengal the Governor-General of India.",
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(query)}`,
    source: "wikipedia",
  },
];

describe("subject research", () => {
  test("builds scoped queries", () => {
    const queries = researchQueries(brief({ region: "India", era: "modern", goal: "exam", exam: "SSC CGL" }));
    expect(queries[0]).toContain("Modern Indian History");
    expect(queries[0]).toContain("India");
    expect(queries.some((q) => q.includes("SSC CGL"))).toBe(true);
  });

  test("returns no queries without a subject", () => {
    expect(researchQueries(normalizeBrief({ subject: "" }))).toEqual([]);
  });

  test("reads resolved articles first", async () => {
    const reader = async (titles: string[]): Promise<WikiArticle[]> =>
      titles.includes("Constitution of India")
        ? [
            {
              title: "Constitution of India",
              extract:
                "The Constitution of India is the supreme legal document of India, and the longest written national constitution in the world. " +
                "It lays down the framework that demarcates fundamental political code, structure, procedures, powers and duties of government institutions.",
              url: "https://en.wikipedia.org/wiki/Constitution_of_India",
            },
          ]
        : [];
    const result = await researchSubject(brief({ subject: "Indian Polity", category: "polity" }), {
      readArticles: reader,
      search: fakeSearch,
      web: noWeb,
    });
    expect(result.facts).toContain("supreme legal document");
    expect(result.facts).not.toContain("Regulating Act");
    expect(result.sources[0]?.title).toBe("Constitution of India");
  });

  test("falls back to search when articles are thin", async () => {
    const result = await researchSubject(brief(), {
      readArticles: noArticles,
      search: fakeSearch,
      web: noWeb,
      maxTokens: 200,
    });
    expect(result.facts).toContain("Regulating Act 1773");
    expect(result.sources.length).toBeGreaterThan(0);
    expect(countTokens(result.facts)).toBeLessThanOrEqual(200);
  });

  test("never throws when every source fails", async () => {
    const failing: SearchFn = async () => {
      throw new Error("network down");
    };
    const result = await researchSubject(brief(), {
      readArticles: async () => {
        throw new Error("network down");
      },
      search: failing,
      web: failing,
    });
    expect(result.facts).toBe("");
    expect(result.sources).toEqual([]);
  });

  test("deduplicates identical snippets", async () => {
    const duplicate: SearchFn = async () => {
      const one: SearchResult = {
        title: "Modern Indian History",
        snippet: "Modern Indian history same snippet",
        url: "https://example.com",
        source: "wikipedia",
      };
      return [one, { ...one }];
    };
    const result = await researchSubject(brief(), {
      readArticles: noArticles,
      search: duplicate,
      web: noWeb,
    });
    const occurrences = result.facts.split("same snippet").length - 1;
    expect(occurrences).toBe(1);
  });

  test("drops bibliography noise from search snippets", async () => {
    const noisy: SearchFn = async () => [
      {
        title: "President of India",
        snippet: "Laxmikanth, M (2010). Indian Polity. Tata McGraw-Hill. ISBN 978-0-07-015316-5",
        url: "https://en.wikipedia.org/wiki/President_of_India",
        source: "wikipedia",
      },
      {
        title: "Politics of India",
        snippet: "India is a parliamentary secular democratic republic in which the president is the head of state.",
        url: "https://en.wikipedia.org/wiki/Politics_of_India",
        source: "wikipedia",
      },
    ];
    const result = await researchSubject(brief({ subject: "Indian Polity" }), {
      readArticles: noArticles,
      search: noisy,
      web: noWeb,
    });
    expect(result.facts).not.toContain("ISBN");
    expect(result.facts).toContain("parliamentary");
  });

  test("caps how many results each query contributes", async () => {
    const many: SearchFn = async () =>
      Array.from({ length: 5 }, (_, index) => ({
        title: `Indian polity topic ${index}`,
        snippet: `Indian polity fact number ${index}`,
        url: "https://en.wikipedia.org/wiki/Test",
        source: "wikipedia" as const,
      }));
    const result = await researchSubject(brief({ subject: "Indian Polity" }), {
      readArticles: noArticles,
      search: many,
      web: noWeb,
      maxQueries: 1,
    });
    expect(result.facts.split("\n").length).toBeLessThanOrEqual(2);
  });

  test("uses the web only when articles and search find nothing", async () => {
    const web: SearchFn = async () => [
      {
        title: "Indian Polity notes",
        snippet: "Indian Polity covers the constitution, rights and governance of India.",
        url: "https://example.com/polity",
        source: "duckduckgo",
      },
    ];
    const result = await researchSubject(brief({ subject: "Indian Polity" }), {
      readArticles: noArticles,
      search: noWeb,
      web,
    });
    expect(result.facts).toContain("[web]");
    expect(result.facts).toContain("constitution");
  });
});

const masterpack: Masterpack = {
  videoId: "abc",
  title: "Test",
  duration: 600,
  sourceLang: "en",
  targetLang: "English",
  depth: "standard",
  compression: {
    originalChars: 1000,
    masterpackChars: 500,
    estimatedTokens: 100,
    savings: "50%",
    breakdown: { originalTokens: 200, masterpackTokens: 100, savingsPct: 50, apiTargetTokens: 100 },
  },
  droppedFluff: {
    sponsorSegments: 0,
    fillerWordsRemoved: 0,
    duplicateLines: 0,
    passingMentions: 0,
  },
  outline: [
    {
      chapter: "Chapter",
      timeRange: [0, 600],
      subtopics: [{ title: "Sub", timeRange: [0, 600], keyPoints: ["Fact one"], allMentions: [] }],
    },
  ],
};

describe("quiz and flashcard parsing", () => {
  const quizMarkdown = [
    "## Q1. Who became Governor-General in 1773?",
    "- A) Warren Hastings",
    "- B) Robert Clive",
    "- C) Lord Cornwallis",
    "- D) Lord Wellesley",
    "Answer: A",
    "",
    "## Q2. The Regulating Act was passed in which year?",
    "- A) 1770",
    "- B) 1773",
    "- C) 1784",
    "- D) 1793",
    "Answer: B",
  ].join("\n");

  test("parses quiz questions with options and answers", () => {
    const items = parseQuizMarkdown(quizMarkdown);
    expect(items.length).toBe(2);
    expect(items[0].q).toContain("Governor-General");
    expect(items[0].options.length).toBe(4);
    expect(items[0].answer).toBe("A");
    expect(items[1].answer).toBe("B");
  });

  test("ignores incomplete quiz items", () => {
    const items = parseQuizMarkdown("## Q1. Missing options?\nAnswer: A");
    expect(items.length).toBe(0);
  });

  test("parses flashcards", () => {
    const cards = parseFlashcards(
      ["- Q: Who was the first Governor-General? — A: Warren Hastings", "- Q: Year of Regulating Act? — A: 1773"].join("\n"),
    );
    expect(cards.length).toBe(2);
    expect(cards[0].q).toContain("first Governor-General");
    expect(cards[0].a).toBe("Warren Hastings");
  });

  test("builds a quiz notes document", () => {
    const notes = masterpackToNotes(masterpack, quizMarkdown, "quiz");
    expect(notes.sections.length).toBe(1);
    const block = notes.sections[0].blocks?.[0];
    expect(block?.type).toBe("quiz");
  });

  test("builds a flashcards notes document", () => {
    const notes = masterpackToNotes(masterpack, "- Q: A? — A: B", "flashcards");
    const block = notes.sections[0].blocks?.[0];
    expect(block?.type).toBe("flashcards");
  });

  test("falls back to prose notes when parsing finds nothing", () => {
    const notes = masterpackToNotes(masterpack, "## Topic\n- a fact", "quiz");
    expect(notes.sections.length).toBe(1);
    const types = (notes.sections[0].blocks ?? []).map((block) => block.type);
    expect(types).not.toContain("quiz");
    expect(notes.sections[0].bullets.length).toBeGreaterThan(0);
  });
});
