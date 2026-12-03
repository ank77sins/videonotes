import { describe, expect, test } from "bun:test";
import {
  appendRevisionPart,
  buildRevisionSections,
  masterpackToNotes,
  REVISION_HEADING,
} from "../src/core/notes-adapter";
import type { Masterpack } from "../src/core/types";

function fixture(): Masterpack {
  return {
    videoId: "vid00000001",
    title: "Polity Questions",
    duration: 3600,
    sourceLang: "hi",
    targetLang: "English",
    depth: "standard",
    compression: {
      originalChars: 1000,
      masterpackChars: 500,
      estimatedTokens: 200,
      savings: "50%",
    },
    outline: [
      {
        chapter: "Making of the Constitution",
        timeRange: [0, 600],
        subtopics: [
          { title: "Constituent Assembly", timeRange: [60, 300], keyPoints: ["Adopted 26 November 1949"], allMentions: [] },
        ],
      },
    ],
    droppedFluff: { sponsorSegments: 0, fillerWordsRemoved: 0, duplicateLines: 0, passingMentions: 0 },
  };
}

const PROSE = `# Polity Questions

## Making of the Constitution [1:00-10:00]
The lecture opens with the Constituent Assembly.

- The Constituent Assembly adopted the Constitution on 26 November 1949.
- It came into force on 26 January 1950.

**Q: Who was the constitutional advisor to the Constituent Assembly of India?**
- A) B. N. Rau
- B) Rajendra Prasad
- C) B. R. Ambedkar
- D) Jawaharlal Nehru
- **Answer: A) B. N. Rau**

### Constituent Assembly facts [2:00-5:00]
- Rajendra Prasad was the first President of the Constituent Assembly.

## Key takeaways
- The Constitution was adopted in 1949.
`;

describe("video notes keep the facts and the questions", () => {
  test("top-level bullets are not dropped when a section has a paragraph", () => {
    const notes = masterpackToNotes(fixture(), PROSE, "summary");
    const section = notes.sections[0];
    const bulletBlocks = (section.blocks ?? []).filter((block) => block.type === "bullets");
    const items = bulletBlocks.flatMap((block) => (block.type === "bullets" ? block.items : []));
    expect(items).toContain("The Constituent Assembly adopted the Constitution on 26 November 1949.");
    expect(items).toContain("It came into force on 26 January 1950.");
  });

  test("a question asked in the lecture stays a question with its options", () => {
    const notes = masterpackToNotes(fixture(), PROSE, "summary");
    const section = notes.sections[0];
    const text = [
      ...(section.blocks ?? []).flatMap((block) => {
        if (block.type === "para") return [block.text];
        if (block.type === "bullets") return block.items;
        return [];
      }),
      ...section.bullets,
    ].join("\n");
    expect(text).toContain("Who was the constitutional advisor");
    expect(text).toContain("A) B. N. Rau");
    expect(text).toContain("Answer: A) B. N. Rau");
  });
});

describe("topic-wise revision part", () => {
  test("condenses each topic into a revision cheatsheet", () => {
    const notes = masterpackToNotes(fixture(), PROSE, "summary");
    const revision = buildRevisionSections(notes);

    expect(revision.length).toBe(1);
    expect(revision[0].part).toBe("revision");
    expect(revision[0].heading).toBe("Making of the Constitution");
    expect(revision[0].timestamp).toBe(60);
    const text = revision[0].bullets.join("\n");
    // Options collapse away, the question and answer remain.
    expect(text).toContain("Who was the constitutional advisor");
    expect(text).toContain("→ A) B. N. Rau");
    expect(text).not.toContain("B) Rajendra Prasad");
  });

  test("appendRevisionPart adds a second part and keeps the first intact", () => {
    const notes = masterpackToNotes(fixture(), PROSE, "summary");
    const combined = appendRevisionPart(notes, "summary");

    const notesPart = combined.sections.filter((section) => section.part !== "revision");
    const revisionPart = combined.sections.filter((section) => section.part === "revision");
    expect(notesPart.length).toBe(notes.sections.length);
    expect(revisionPart.length).toBeGreaterThan(0);
    expect(REVISION_HEADING.length).toBeGreaterThan(0);
  });

  test("structured formats are left untouched", () => {
    const notes = masterpackToNotes(fixture(), PROSE, "summary");
    expect(appendRevisionPart(notes, "quiz").sections.length).toBe(notes.sections.length);
    expect(appendRevisionPart(notes, "flashcards").sections.length).toBe(notes.sections.length);
  });
});
