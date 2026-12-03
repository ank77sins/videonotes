import { describe, expect, test } from "bun:test";
import {
  appendRevisionPart,
  masterpackToNotes,
  QUESTION_BANK_HEADING,
  questionBankFromMasterpack,
} from "../src/core/notes-adapter";
import type { Masterpack } from "../src/core/types";

const BANK_LINE =
  "Q: संविधान सभा का संवैधानिक सलाहकार कौन था? || Options: बी. एन. राव / राजेंद्र प्रसाद / अंबेडकर || Answer: ऑप्शन ए, बी. एन. राव";

function fixture(): Masterpack {
  return {
    videoId: "vid00000002",
    title: "Polity Questions",
    duration: 3600,
    sourceLang: "hi",
    targetLang: "English",
    depth: "standard",
    compression: { originalChars: 1000, masterpackChars: 500, estimatedTokens: 200, savings: "50%" },
    outline: [
      {
        chapter: "Question Bank",
        timeRange: [300, 360],
        subtopics: [
          { title: "Q1", timeRange: [300, 300], keyPoints: [BANK_LINE], allMentions: [] },
        ],
      },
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

describe("question bank part", () => {
  test("rebuilds structured quiz items from the masterpack bank chapter", () => {
    const items = questionBankFromMasterpack(fixture());
    expect(items).toHaveLength(1);
    expect(items[0].q).toContain("संवैधानिक सलाहकार");
    expect(items[0].options).toEqual([
      "A) बी. एन. राव",
      "B) राजेंद्र प्रसाद",
      "C) अंबेडकर",
    ]);
    expect(items[0].answer).toContain("बी. एन. राव");
    expect(items[0].timestamp).toBe(300);
  });

  test("masterpackToNotes puts the question bank first as its own part", () => {
    const notes = masterpackToNotes(fixture());
    expect(notes.sections[0].heading).toBe(QUESTION_BANK_HEADING);
    expect(notes.sections[0].part).toBe("questions");
    const quiz = notes.sections[0].blocks?.find((block) => block.type === "quiz");
    expect(quiz?.type).toBe("quiz");
    // The bank chapter must not also appear as a notes topic.
    expect(notes.sections.some((section) => section.heading === "Question Bank" && section.part !== "questions")).toBe(false);
  });

  test("the question bank is not merged into the revision cheatsheet", () => {
    const notes = appendRevisionPart(masterpackToNotes(fixture()), "summary");
    const revision = notes.sections.filter((section) => section.part === "revision");
    expect(revision.length).toBeGreaterThan(0);
    expect(revision.every((section) => section.heading !== QUESTION_BANK_HEADING)).toBe(true);
  });
});

describe("question bank parsed from model prose", () => {
  const PROSE = `# Polity Questions

## Question Bank

### Q1. Who was the constitutional advisor to the Constituent Assembly? [6:14]
- A) B. N. Rau
- B) Rajendra Prasad
- C) B. R. Ambedkar
- D) Jawaharlal Nehru
- **Answer: A) B. N. Rau**

### Q2. Who was the first President of the Constituent Assembly? [7:00]
- A) Rajendra Prasad
- B) Nehru
- **Answer: A) Rajendra Prasad**

## Making of the Constitution [6:14-12:00]
- The Constituent Assembly adopted the Constitution on 26 November 1949.

## Key takeaways
- The Constitution was adopted in 1949.
`;

  test("extracts every question block into the questions part", () => {
    const notes = masterpackToNotes(fixture(), PROSE, "summary");
    const bank = notes.sections.find((section) => section.part === "questions");
    expect(bank !== undefined).toBe(true);
    const quiz = bank?.blocks?.find((block) => block.type === "quiz");
    if (quiz?.type !== "quiz") throw new Error("expected a quiz block");
    expect(quiz.items).toHaveLength(2);
    expect(quiz.items[0].options).toHaveLength(4);
    expect(quiz.items[1].answer).toContain("Rajendra Prasad");
    expect(quiz.items[0].timestamp).toBe(374);
  });

  test("the model's prose question bank is not repeated in the notes", () => {
    const notes = masterpackToNotes(fixture(), PROSE, "summary");
    const topics = notes.sections.filter((section) => (section.part ?? "notes") === "notes");
    expect(topics.some((section) => /question bank/i.test(section.heading))).toBe(false);
  });
});
