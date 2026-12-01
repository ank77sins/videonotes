import { describe, expect, test } from "bun:test";
import { stripMetaCommentary } from "../src/core/scrub/meta-commentary";
import { detectLanguageWithConfidence } from "../src/core/fetch/language-detect";
import { DEPTH_TIERS, DEPTH_ORDER, enrichmentPassesFor, formatDepthTable } from "../src/core/config/depth-tiers";
import { splitWindowInHalf } from "../src/core/chunk-split";
import type { TranscriptSegment } from "../src/core/types";

const FIXTURE = [
  "As I mentioned earlier, the teacher was saying this part as an example.",
  "Let me show you how the derivative works on the graph.",
  "So here we have three separate cases to consider.",
  "Next we'll look at the second derivative in detail.",
  "You can see that the curve flattens out around x equals two.",
  "The integral of the area under the curve equals the antiderivative value.",
];

describe("meta-commentary filter", () => {
  test("removes the teaching meta phrases", () => {
    const joined = FIXTURE.join(" ");
    const { text } = stripMetaCommentary(joined);
    expect(text).not.toContain("As I mentioned earlier");
    expect(text).not.toContain("Let me show you");
    expect(text).not.toContain("So here we have");
    expect(text).not.toContain("Next we'll look at");
    expect(text).not.toContain("You can see that");
  });

  test("handles curly apostrophes", () => {
    const { text } = stripMetaCommentary("Next we\u2019ll look at the second derivative in detail.");
    expect(text).not.toContain("look at");
    expect(text).toContain("second derivative");
  });

  test("removes the whole meta clause of a teacher aside", () => {
    const { text } = stripMetaCommentary(
      "As I mentioned earlier, the teacher was saying this part as an example.",
    );
    expect(text.trim()).toBe("");
  });

  test("keeps factual sentences that start with a connective", () => {
    const factual = "So the integral equals the antiderivative value.";
    expect(stripMetaCommentary(factual).text).toBe(factual);
  });

  test("restores the capital letter after removing a lead-in", () => {
    const { text } = stripMetaCommentary("Remember that the derivative is a rate of change.");
    expect(text).toBe("The derivative is a rate of change.");
  });

  test("keeps the factual content that follows", () => {
    const { text } = stripMetaCommentary(FIXTURE.join(" "));
    expect(text).toContain("The integral of the area under the curve");
  });

  test("reports how many phrases it removed", () => {
    const { removed } = stripMetaCommentary(FIXTURE.join(" "));
    expect(removed).toBeGreaterThanOrEqual(5);
  });

  test("leaves clean text untouched", () => {
    const clean = "The integral of the area under the curve equals the antiderivative value.";
    const { text } = stripMetaCommentary(clean);
    expect(text).toBe(clean);
  });
});

describe("language detection", () => {
  test("detects Devanagari Hindi with high confidence", () => {
    const hindi =
      "यह बहुत महत्वपूर्ण विषय है और हमें इसे ध्यान से पढ़ना चाहिए ताकि हम सब कुछ बेहतर तरीके से समझ सकें।";
    const guess = detectLanguageWithConfidence(hindi);
    expect(guess.lang).toBe("hi");
    expect(guess.confidence).toBeGreaterThan(0.6);
  });

  test("detects English text", () => {
    const guess = detectLanguageWithConfidence(
      "This is a very important topic and we want to read it carefully so that we understand everything better.",
    );
    expect(guess.lang).toBe("en");
  });

  test("empty text is undetermined rather than a confident language", () => {
    const guess = detectLanguageWithConfidence("   ");
    expect(guess.lang).toBe("und");
    expect(guess.confidence).toBe(0);
  });
});

describe("depth tiers", () => {
  test("every tier is defined with a full spec", () => {
    for (const name of DEPTH_ORDER) {
      const tier = DEPTH_TIERS[name];
      expect(tier.name).toBe(name);
      expect(tier.keepRatio).toBeGreaterThan(0);
      expect(tier.keepRatio).toBeLessThanOrEqual(1);
      expect(tier.apiTokenBudget).toBeGreaterThan(0);
      expect(tier.apiTokenBudget).toBeLessThanOrEqual(14000);
      expect(tier.enrichmentPasses).toBeGreaterThanOrEqual(0);
      expect(tier.enrichmentPasses).toBeLessThanOrEqual(3);
      expect(tier.targetPages.length).toBeGreaterThan(0);
      expect(tier.estimatedCostPerHour).toContain("$");
    }
  });

  test("enrichment passes never exceed 3 by default or on override", () => {
    expect(enrichmentPassesFor("deep")).toBeLessThanOrEqual(3);
    expect(enrichmentPassesFor("deep", 10)).toBe(3);
    expect(enrichmentPassesFor("standard", 0)).toBe(0);
    expect(enrichmentPassesFor("standard", -5)).toBe(0);
  });

  test("the depth table shows the cost and the budget", () => {
    const table = formatDepthTable("standard", 36 * 3600);
    expect(table).toContain("Depth: standard");
    expect(table).toContain("Keep ratio:");
    expect(table).toContain("API budget:");
    expect(table).toContain("Enrichment passes:");
    expect(table).toContain("36.0-hour video");
    expect(table).toContain("~$0.144");
  });
});

describe("adaptive chunk splitting", () => {
  function segments(count: number): TranscriptSegment[] {
    return Array.from({ length: count }, (_, i) => ({
      start: i * 60,
      dur: 30,
      text: `spoken segment ${i}`,
    }));
  }

  test("splits a window in half and loses no segments", () => {
    const window = { start: 0, end: 600, segments: segments(10) };
    const halves = splitWindowInHalf(window);
    expect(halves).not.toBeNull();
    const [left, right] = halves!;
    expect(left.segments.length + right.segments.length).toBe(10);
    expect(left.end).toBeLessThanOrEqual(right.start + 1);
  });

  test("a single-segment window cannot be split", () => {
    const window = { start: 0, end: 60, segments: segments(1) };
    expect(splitWindowInHalf(window)).toBeNull();
  });
});
