import { describe, expect, test } from "bun:test";
import type { NotesDocument } from "../src/lib/types";
import { notesToReviewText, reviewTextToNotes, examTipLine } from "../src/core/notes/notes-text";
import { chunkReviewText, reviewNotes, REVIEW_PROMPT } from "../src/core/notes/review";
import { countTokens } from "../src/core/tokens";

function sampleNotes(): NotesDocument {
  return {
    title: "Polity Notes",
    summary: "A short overview of British India acts.",
    sections: [
      {
        heading: "Regulating Act 1773",
        timestamp: 109,
        bullets: ["Governor of Bengal became Governor-General", "Executive Council of four members"],
        blocks: [
          { type: "para", text: "The Regulating Act 1773 reorganised the Company's rule." },
          { type: "bullets", items: ["Governor of Bengal became Governor-General", "Executive Council of four members"] },
          { type: "table", headers: ["Post", "Detail"], rows: [["Governor-General", "Warren Hastings"]] },
        ],
        subsections: [
          { heading: "Supreme Court", blocks: [{ type: "bullets", items: ["Established at Calcutta in 1774"] }] },
        ],
      },
      {
        heading: "Charter Act 1853",
        timestamp: 300,
        bullets: ["Added six members"],
        blocks: [{ type: "bullets", items: ["Added six members"] }],
      },
    ],
    keyTakeaways: ["Regulating Act 1773 created the Governor-General post"],
    reviewed: false,
  };
}

describe("notes text round-trip", () => {
  test("serializes headings, timestamps, bullets, tables, subsections", () => {
    const text = notesToReviewText(sampleNotes());
    expect(text).toContain("## Regulating Act 1773 [1:49]");
    expect(text).toContain("### Supreme Court");
    expect(text).toContain("| Post | Detail |");
    expect(text).toContain("## Key takeaways");
  });

  test("parses the serialized text back without losing content", () => {
    const notes = sampleNotes();
    const text = notesToReviewText(notes);
    const parsed = reviewTextToNotes(text, notes);
    expect(parsed.sections.length).toBe(2);
    expect(parsed.sections[0].heading).toBe("Regulating Act 1773");
    expect(parsed.sections[0].timestamp).toBe(109);
    expect(parsed.sections[0].subsections?.[0].heading).toBe("Supreme Court");
    const table = parsed.sections[0].blocks?.find((b) => b.type === "table");
    expect(table && table.type === "table" ? table.rows[0][0] : "").toBe("Governor-General");
    expect(parsed.keyTakeaways[0]).toContain("Governor-General");
  });

  test("round-trips an exam tip block", () => {
    const notes = sampleNotes();
    notes.sections[0].blocks?.push({ type: "tip", text: "Remember the 1774 Supreme Court." });
    const text = notesToReviewText(notes);
    expect(text).toContain("Exam tip");
    const parsed = reviewTextToNotes(text, notes);
    const tip = parsed.sections[0].blocks?.find((b) => b.type === "tip");
    expect(tip && tip.type === "tip" ? tip.text : "").toContain("1774");
  });

  test("examTipLine uses the expected marker", () => {
    expect(examTipLine("A fact")).toBe("> ★ Exam tip: A fact");
  });
});

describe("review chunking", () => {
  test("splits large documents under the token limit", () => {
    const big = Array.from({ length: 200 }, (_, i) =>
      `## Topic ${i}\n\n` + Array.from({ length: 20 }, () => "This is a factual sentence about polity.").join(" "),
    ).join("\n\n");
    const chunks = chunkReviewText(big, 2000);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(countTokens(chunk)).toBeLessThanOrEqual(2000);
    }
  });

  test("keeps a small document in one chunk", () => {
    const chunks = chunkReviewText(notesToReviewText(sampleNotes()), 12000);
    expect(chunks.length).toBe(1);
  });
});

describe("reviewNotes", () => {
  test("applies the model's corrected text and marks the document reviewed", async () => {
    const notes = sampleNotes();
    const reviewed = await reviewNotes(notes, {
      title: "Polity",
      targetLang: "English",
      depth: "standard",
      runChunk: async ({ text }) =>
        text
          .replace("Governor of Bengal became Governor-General", "Governor of Bengal became the Governor-General")
          .replace(
            "## Charter Act 1853",
            `${examTipLine("The 1773 Act was the first step of parliamentary control.")}\n\n## Charter Act 1853`,
          ),
    });
    expect(reviewed.reviewed).toBe(true);
    const body = JSON.stringify(reviewed.sections);
    expect(body).toContain("became the Governor-General");
    expect(body).toContain('"type":"tip"');
    expect(body).toContain("first step of parliamentary control");
  });

  test("keeps the original notes and warns when every chunk fails", async () => {
    const notes = sampleNotes();
    const reviewed = await reviewNotes(notes, {
      title: "Polity",
      targetLang: "English",
      depth: "standard",
      runChunk: async () => {
        throw new Error("provider down");
      },
    });
    expect(reviewed.reviewed).toBe(false);
    expect(reviewed.reviewWarning).toContain("could not be checked");
    expect(reviewed.sections[0].heading).toBe("Regulating Act 1773");
  });

  test("passes web evidence to the runner and marks the document web-verified", async () => {
    const notes = sampleNotes();
    let seen = "";
    const reviewed = await reviewNotes(notes, {
      title: "Polity",
      targetLang: "English",
      depth: "standard",
      evidenceForChunk: () => "EVIDENCE: The Regulating Act 1773 was passed in 1773.",
      runChunk: async ({ text, evidence }) => {
        seen = evidence ?? "";
        return text;
      },
    });
    expect(seen).toContain("Regulating Act 1773");
    expect(reviewed.webVerified).toBe(true);
  });

  test("stays non-web-verified when no evidence is available", async () => {
    const notes = sampleNotes();
    const reviewed = await reviewNotes(notes, {
      title: "Polity",
      targetLang: "English",
      depth: "standard",
      evidenceForChunk: () => "",
      runChunk: async ({ text }) => text,
    });
    expect(reviewed.webVerified).toBeUndefined();
  });
});

describe("review prompt", () => {
  test("demands spelling, factual and exam-tip handling", () => {
    expect(REVIEW_PROMPT).toContain("SPELLING");
    expect(REVIEW_PROMPT).toContain("FACTUAL ERRORS");
    expect(REVIEW_PROMPT).toContain("Exam tip");
    expect(REVIEW_PROMPT).toContain("[verify]");
    expect(REVIEW_PROMPT).toContain("WEB EVIDENCE");
  });
});
