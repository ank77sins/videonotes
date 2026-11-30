import { describe, expect, test } from "bun:test";
import { detectContentFlags, hinglishDensity, codeDensity, mathDensity } from "../src/core/fetch/content-flags";

describe("content flags", () => {
  test("Hinglish is detected from Romanized Hindi markers", () => {
    const text =
      "Aaj hum baat karenge ki neural network kaise kaam karta hai. Yeh bahut accha topic hai, " +
      "aur main aapko batata hoon ki iska matlab kya hai. Kya aap samajh rahe ho? Haan bilkul, chalo shuru karte hain. ".repeat(5);
    expect(hinglishDensity(text)).toBeGreaterThan(0.03);
    expect(detectContentFlags(text, "en")).toContain("hinglish");
  });

  test("code-heavy text sets code_heavy", () => {
    const text =
      "const x = 1; function add(a, b) { return a + b; } import fs from 'node:fs'; " +
      "for (let i = 0; i < 10; i++) { console.log(i); } export default add; ".repeat(8);
    expect(codeDensity(text)).toBeGreaterThan(0.03);
    expect(detectContentFlags(text, "en")).toContain("code_heavy");
  });

  test("math-heavy text sets math_heavy", () => {
    const text =
      "E = mc^2 and a^2 + b^2 = c^2, also x = 5 and y = 10, sum ∑ and integral ∫, π ≈ 3.14. ".repeat(20);
    expect(mathDensity(text)).toBeGreaterThan(0.05);
    expect(detectContentFlags(text, "en")).toContain("math_heavy");
  });

  test("plain prose sets no flags", () => {
    const text =
      "The history of the region is long and complex, shaped by trade, migration and conflict over many centuries. ".repeat(10);
    expect(detectContentFlags(text, "en")).toEqual([]);
  });
});
