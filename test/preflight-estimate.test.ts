import { describe, expect, test } from "bun:test";
import { estimateJob } from "../src/core/api/preflight-estimate";

describe("estimateJob", () => {
  test("a 36 hour video at 90-minute chunks yields ~24 chunks", () => {
    const estimate = estimateJob(36 * 3600, 90, 0.2, 0.6);
    expect(estimate.chunkCount).toBe(24);
    expect(estimate.estimatedInputTokens).toBeGreaterThan(0);
    expect(estimate.estimatedOutputTokens).toBeGreaterThan(0);
    expect(estimate.estimatedCostUsd).toBeGreaterThan(0);
  });

  test("per-chunk tokens scale with chunk size", () => {
    const small = estimateJob(10 * 3600, 30, 0.2, 0.6);
    const large = estimateJob(10 * 3600, 120, 0.2, 0.6);
    expect(small.chunkCount).toBeGreaterThan(large.chunkCount);
    expect(large.perChunk.inputTokens).toBeGreaterThan(small.perChunk.inputTokens);
  });

  test("zero or tiny durations still produce at least one chunk", () => {
    expect(estimateJob(0, 90, 0.2, 0.6).chunkCount).toBe(1);
    expect(estimateJob(60, 90, 0.2, 0.6).chunkCount).toBe(1);
  });

  test("higher model rates increase estimated cost", () => {
    const cheap = estimateJob(36 * 3600, 90, 0.2, 0.6);
    const pricey = estimateJob(36 * 3600, 90, 2.0, 6.0);
    expect(pricey.estimatedCostUsd).toBeGreaterThan(cheap.estimatedCostUsd);
  });
});
