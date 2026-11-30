import { describe, expect, test } from "bun:test";
import { registerApiCall, resetApiCallCount } from "../src/core/api/inferbase-client";

describe("api call guard", () => {
  test("distinct chunk keys are allowed up to the per-job cap", () => {
    resetApiCallCount(2);
    expect(registerApiCall("v:standard:chunk:0")).toBe(1);
    expect(registerApiCall("v:standard:chunk:1")).toBe(2);
    expect(() => registerApiCall("v:standard:chunk:2")).toThrow();
  });

  test("calling the same key twice is refused", () => {
    resetApiCallCount(10);
    registerApiCall("v:standard:chunk:0");
    expect(() => registerApiCall("v:standard:chunk:0")).toThrow();
  });

  test("a single-call job still allows exactly one call", () => {
    resetApiCallCount();
    registerApiCall("v:standard:chunk:0");
    expect(() => registerApiCall("v:standard:chunk:0")).toThrow();
  });
});
