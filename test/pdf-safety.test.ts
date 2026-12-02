import { describe, expect, test } from "bun:test";
import {
  assessProse,
  cleanProseMarkdown,
  hasModelTokens,
  isMasterpackDump,
  stripModelTokens,
} from "../src/core/notes/prose-cleaner";
import { isRollCallBlock, dropRollCall } from "../src/core/scrub/rollcall";
import { candidateSentences } from "../src/core/segment/cluster";

describe("model control-token stripping", () => {
  test("removes <|channel>thought <channel|> loops", () => {
    const dirty = "Regulating Act 1773 -<|channel>thought <channel|>created the post of Governor-General.";
    const clean = stripModelTokens(dirty);
    expect(clean).toContain("Regulating Act 1773");
    expect(clean).toContain("Governor-General");
    expect(hasModelTokens(clean)).toBe(false);
  });

  test("collapses long token-only runs", () => {
    const dirty = "<|channel>thought <channel|>".repeat(50);
    expect(stripModelTokens(dirty).trim()).toBe("");
  });

  test("detects masterpack echo", () => {
    expect(isMasterpackDump("# VIDEONOTES MASTERPACK\nTITLE: x")).toBe(true);
    expect(isMasterpackDump("COMPRESSION: 100 -> 50 chars")).toBe(true);
    expect(isMasterpackDump("## Delhi Sultanate\n- Alauddin Khilji ruled 1296-1316.")).toBe(false);
  });

  test("cleanProseMarkdown removes tokens end to end", () => {
    const clean = cleanProseMarkdown("## Topic [1:00]\n- Fact <|channel>thought <channel|> here.");
    expect(clean).not.toContain("channel");
    expect(clean).toContain("Fact");
  });
});

describe("prose quality gate", () => {
  test("rejects leaked control tokens", () => {
    const r = assessProse("## Topic\n- Fact <|channel>thought <channel|>", { raw: "## Topic\n- Fact <|channel>thought <channel|>" });
    expect(r.ok).toBe(false);
  });

  test("rejects an echoed masterpack", () => {
    const r = assessProse("# VIDEONOTES MASTERPACK\nTITLE: x\nVIDEO: y");
    expect(r.ok).toBe(false);
  });

  test("rejects untranslated source script when the target is Latin", () => {
    const hindi = "## विषय\n- यह एक तथ्य है जो बहुत महत्वपूर्ण है और इसे याद रखना चाहिए।".repeat(10);
    const r = assessProse(hindi, { targetIsLatin: true });
    expect(r.ok).toBe(false);
  });

  test("accepts clean English notes", () => {
    const good = "## Regulating Act 1773 [1:49]\n- The Act created the post of Governor-General of Bengal.\n- It introduced parliamentary supervision over the Company.";
    expect(assessProse(good, { targetIsLatin: true }).ok).toBe(true);
  });
});

describe("roll-call filtering", () => {
  test("drops attendance chatter with names and numbers", () => {
    const block = { start: 0, end: 10, text: "Sharma ji Jyoti Nikhil Nikhila Mopri 13 Ishan Dubey 13 ok great Saurav 12" };
    expect(isRollCallBlock(block)).toBe(true);
  });

  test("keeps real study content", () => {
    const block = { start: 0, end: 10, text: "Alauddin Khilji ruled from 1296 to 1316 and introduced market reforms." };
    expect(isRollCallBlock(block)).toBe(false);
  });

  test("dropRollCall removes only roll-call blocks", () => {
    const blocks = [
      { start: 0, end: 10, text: "Sharma ji Jyoti Nikhil 13 Ishan Dubey 13 Saurav 12" },
      { start: 10, end: 20, text: "The First Battle of Panipat took place in 1526 between Babur and Ibrahim Lodi." },
    ];
    const { blocks: kept, removed } = dropRollCall(blocks);
    expect(removed).toBe(1);
    expect(kept.length).toBe(1);
    expect(kept[0].text).toContain("Panipat");
  });
});

describe("candidateSentences filters chatter", () => {
  test("drops roll-call and keeps facts", () => {
    const sentences = candidateSentences(
      "Sharma ji Jyoti Nikhil 13 Ishan Dubey 13 Saurav 12. The Regulating Act 1773 created the Governor-General post.",
    );
    const joined = sentences.join(" ");
    expect(joined).not.toContain("Ishan");
    expect(joined).toContain("1773");
  });
});
