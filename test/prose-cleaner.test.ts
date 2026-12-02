import { describe, expect, test } from "bun:test";
import { cleanProseMarkdown, deMetaSentence, sanitizeHeading } from "../src/core/notes/prose-cleaner";
import { buildMasterPrompt } from "../src/core/prompts/master-prompt";
import { clusterOutline } from "../src/core/segment/cluster";
import type { Chapter, EmbeddedBlock } from "../src/core/types";

describe("deMetaSentence", () => {
  test("rewrites a framing sentence into the fact it contains", () => {
    const out = deMetaSentence(
      "The speaker discusses the Regulating Act 1773, emphasizing that the Governor of Bengal became Governor-General.",
    );
    expect(out.toLowerCase()).not.toContain("speaker");
    expect(out.toLowerCase()).not.toContain("discusses");
    expect(out).toContain("Regulating Act 1773");
    expect(out).toContain("Governor-General");
  });

  test("rewrites 'This section covers …'", () => {
    const out = deMetaSentence("This section covers the Charter Act of 1853 and its additional members.");
    expect(out.toLowerCase()).not.toContain("this section");
    expect(out).toContain("Charter Act of 1853");
  });

  test("keeps a factual sentence untouched", () => {
    const fact = "The Regulating Act 1773 created the post of Governor-General.";
    expect(deMetaSentence(fact)).toBe(fact);
  });

  test("returns empty for pure framing with no fact", () => {
    expect(deMetaSentence("The speaker discusses the topic.")).toBe("");
  });
});

describe("sanitizeHeading", () => {
  test("drops numbering and timestamps", () => {
    expect(sanitizeHeading("3. 1773 & Last [8:02-9:22]")).toBe("1773");
  });

  test("repairs a garbage 'year & garbage-word' heading", () => {
    expect(sanitizeHeading("1773 & Last")).toBe("1773");
  });

  test("keeps a real topic name with an ampersand", () => {
    expect(sanitizeHeading("Union & State Relations")).toBe("Union & State Relations");
  });

  test("strips a 'Part N —' prefix", () => {
    expect(sanitizeHeading("Part 2 — Charter Act 1853")).toBe("Charter Act 1853");
  });
});

describe("cleanProseMarkdown", () => {
  test("cleans headings and body meta prose", () => {
    const md = [
      "# Video",
      "",
      "## Proper & Voice [1:49-2:30]",
      "The speaker discusses proper revision techniques, emphasizing that students should revise daily.",
      "- The discussion focuses on daily revision.",
    ].join("\n");
    const out = cleanProseMarkdown(md);
    expect(out).not.toContain("Proper & Voice");
    expect(out.toLowerCase()).not.toContain("the speaker discusses");
    expect(out.toLowerCase()).toContain("students should revise daily");
  });
});

describe("master prompt rules", () => {
  const prompt = buildMasterPrompt({
    depth: "standard",
    targetLang: "English",
    title: "Test",
    subject: "Polity",
    level: "college-exam",
    format: "summary",
    rules: "Merge repetitions, Exclude fluff",
  });

  test("forbids meta commentary", () => {
    expect(prompt).toContain("NO META-COMMENTARY");
  });

  test("demands real topic headings", () => {
    expect(prompt).toContain("TOPIC NAME");
    expect(prompt).toContain("&");
  });

  test("carries the wizard context", () => {
    expect(prompt).toContain("SUBJECT: Polity");
    expect(prompt).toContain("TARGET LEVEL: college-exam");
    expect(prompt).toContain("REQUESTED FORMAT: summary");
  });
});

describe("chapter title derivation", () => {
  function block(text: string, start: number): EmbeddedBlock {
    return { text, start, end: start + 30, vector: [] };
  }

  test("never joins subtopic titles with an ampersand", () => {
    const chapters: Chapter[] = [{ title: "", start_time: 0, end_time: 60 }];
    const blocks = [
      block("The Regulating Act 1773 gave Bengal a Governor-General and a council of four members.", 0),
      block("The Regulating Act 1773 set up the Supreme Court at Calcutta in 1774 for justice.", 30),
    ];
    const entities = [
      { blockIdx: 0, entities: ["regulating act", "governor general"] },
      { blockIdx: 1, entities: ["regulating act", "supreme court"] },
    ];
    const result = clusterOutline(chapters, blocks, entities, { keyPointsPerSubtopic: 2, minMentions: 1 });
    expect(result.chapters.length).toBe(1);
    const title = result.chapters[0].chapter;
    expect(title).not.toContain("&");
    expect(title.length).toBeGreaterThan(0);
  });
});
