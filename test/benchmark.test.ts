import { describe, expect, test } from "bun:test";
import { scoreModel } from "../src/lib/llm/benchmark";

describe("model benchmark scoring", () => {
  test("a failed model scores 0", () => {
    expect(scoreModel(false, 500, "ready")).toBe(0);
  });

  test("a fast, correct answer scores near 100", () => {
    const score = scoreModel(true, 800, "ready");
    expect(score).toBeGreaterThanOrEqual(90);
    expect(score).toBeLessThanOrEqual(100);
  });

  test("a slow answer scores lower than a fast one", () => {
    const fast = scoreModel(true, 500, "ready");
    const slow = scoreModel(true, 9000, "ready");
    expect(fast).toBeGreaterThan(slow);
  });

  test("an empty-but-ok reply still scores above zero but below a real answer", () => {
    const empty = scoreModel(true, 500, "");
    const real = scoreModel(true, 500, "ready");
    expect(empty).toBeGreaterThan(0);
    expect(empty).toBeLessThan(real);
  });

  test("scores stay within 0-100", () => {
    for (const [ok, latency, reply] of [
      [true, 0, "ready"],
      [true, 60000, "ready"],
      [true, 100, "x".repeat(5000)],
      [false, 0, ""],
    ] as [boolean, number, string][]) {
      const score = scoreModel(ok, latency, reply);
      expect(score).toBeGreaterThanOrEqual(0);
      expect(score).toBeLessThanOrEqual(100);
    }
  });
});

import { strengthLabel } from "../src/lib/llm/benchmark";

describe("strength labels", () => {
  test("maps score ranges to clear tiers", () => {
    expect(strengthLabel(100)).toBe("Excellent");
    expect(strengthLabel(90)).toBe("Excellent");
    expect(strengthLabel(80)).toBe("Strong");
    expect(strengthLabel(65)).toBe("Good");
    expect(strengthLabel(45)).toBe("Fair");
    expect(strengthLabel(10)).toBe("Weak");
    expect(strengthLabel(0)).toBe("Unusable");
  });

  test("failed models are always Unusable", () => {
    expect(strengthLabel(100, false)).toBe("Unusable");
  });
});
