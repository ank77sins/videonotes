import { describe, expect, test } from "bun:test";
import { checkApiBudget } from "../src/core/api/budget-guard";

describe("checkApiBudget", () => {
  test("inferbase under the 100/day limit is safe", () => {
    const result = checkApiBudget(20, "inferbase");
    expect(result.safe).toBe(true);
    expect(result.dailyLimit).toBe(100);
    expect(result.warning).toBe(undefined);
  });

  test("inferbase over the 100/day limit is unsafe with a warning", () => {
    const result = checkApiBudget(120, "inferbase");
    expect(result.safe).toBe(false);
    expect(result.dailyLimit).toBe(100);
    expect(result.warning).toContain("120");
  });

  test("nvidia has no daily cap", () => {
    const result = checkApiBudget(500, "nvidia");
    expect(result.safe).toBe(true);
    expect(result.dailyLimit).toBe(null);
  });

  test("an unknown provider is treated as custom (no cap)", () => {
    const result = checkApiBudget(500, "something-else");
    expect(result.provider).toBe("custom");
    expect(result.safe).toBe(true);
  });
});
