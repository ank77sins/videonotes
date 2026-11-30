import { describe, expect, test } from "bun:test";
import { assertSupported, assertWithinLength, UnsupportedVideoError } from "../src/core/fetch/reject";

describe("video rejection", () => {
  test("music category is rejected", () => {
    expect(() =>
      assertSupported({ category: "Music", duration: 300, text: "la la la ".repeat(100) }),
    ).toThrow(UnsupportedVideoError);
  });

  test("no usable captions (too few words) is rejected", () => {
    expect(() => assertSupported({ category: null, duration: 600, text: "hello there friend" })).toThrow(
      UnsupportedVideoError,
    );
  });

  test("long video with almost no speech is rejected", () => {
    expect(() =>
      assertSupported({ category: null, duration: 4000, text: "instrumental music only ".repeat(10) }),
    ).toThrow(UnsupportedVideoError);
  });

  test("a normal lecture passes", () => {
    const text = "This lecture explains how neural networks learn from data using gradient descent. ".repeat(40);
    expect(() => assertSupported({ category: "Education", duration: 1800, text })).not.toThrow();
  });

  test("videos over the length cap are rejected unless --allow-long", () => {
    expect(() => assertWithinLength(200 * 60, 180, false)).toThrow(UnsupportedVideoError);
    expect(() => assertWithinLength(200 * 60, 180, true)).not.toThrow();
    expect(() => assertWithinLength(60 * 60, 180, false)).not.toThrow();
  });
});
