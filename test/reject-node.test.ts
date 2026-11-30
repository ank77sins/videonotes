import { test } from "node:test";
import assert from "node:assert";
import { shouldReject } from "../src/core/fetch/reject";

test("rejects music category video", () => {
  const result = shouldReject({ category: "Music", durationSec: 240, wordCount: 500 });
  assert.strictEqual(result.rejected, true);
  assert.match(result.reason, /music/i);
});

test("rejects video with no captions", () => {
  const result = shouldReject({ category: "Education", durationSec: 300, wordCount: 50 });
  assert.strictEqual(result.rejected, true);
  assert.match(result.reason, /caption|transcript/i);
});

test("rejects video over max length (default 180min)", () => {
  const result = shouldReject({ category: "Education", durationSec: 4 * 60 * 60, wordCount: 40000 });
  assert.strictEqual(result.rejected, true);
  assert.match(result.reason, /3 hour|180|max/i);
});

test("accepts normal 30-min lecture", () => {
  const result = shouldReject({ category: "Education", durationSec: 30 * 60, wordCount: 5000 });
  assert.strictEqual(result.rejected, false);
});

test("allowLong bypasses the length cap", () => {
  const result = shouldReject({
    category: "Education",
    durationSec: 4 * 60 * 60,
    wordCount: 40000,
    allowLong: true,
  });
  assert.strictEqual(result.rejected, false);
});
