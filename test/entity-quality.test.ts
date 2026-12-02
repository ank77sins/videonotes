import { describe, expect, test } from "bun:test";
import { extractEntities } from "../src/core/segment/entities";
import { clusterOutline, candidateSentences } from "../src/core/segment/cluster";
import type { Chapter, EmbeddedBlock } from "../src/core/types";

describe("entity quality on raw ASR", () => {
  test("drops greetings and generic words, keeps capitalised proper nouns", () => {
    const blocks = [
      { start: 0, end: 10, text: "So hello everyone and good afternoon to all. Please confirm coming." },
      { start: 10, end: 20, text: "Akbar ruled from 1556 and Akbar built Fatehpur Sikri." },
      { start: 20, end: 30, text: "The battle was won by Akbar against Hemu in 1556." },
      { start: 30, end: 40, text: "Everyone please confirm coming, hello everyone." },
    ];
    const entities = extractEntities(blocks).flatMap((entry) => entry.entities);
    expect(entities).toContain("akbar");
    for (const noise of ["everyone", "please", "coming", "hello", "afternoon"]) {
      expect(entities).not.toContain(noise);
    }
  });
});

describe("key point quality", () => {
  const chapters: Chapter[] = [{ title: "Delhi Sultanate", start_time: 0, end_time: 600 }];
  const blocks: EmbeddedBlock[] = [
    {
      start: 0,
      end: 20,
      text: "So hello everyone and good afternoon to all. Please confirm your voice is coming through properly.",
      vector: [1, 0],
    },
    {
      start: 20,
      end: 40,
      text: "The First Battle of Panipat took place in 1526 between Babur and Ibrahim Lodi. Babur defeated Ibrahim Lodi at Panipat.",
      vector: [1, 0],
    },
  ];
  const entities = [
    { blockIdx: 0, entities: ["babur"] },
    { blockIdx: 1, entities: ["babur", "ibrahim lodi"] },
  ];

  test("filler sentences never become bullets", () => {
    const result = clusterOutline(chapters, blocks, entities, { minMentions: 1, keyPointsPerSubtopic: 4 });
    const bullets = result.chapters.flatMap((chapter) =>
      chapter.subtopics.flatMap((subtopic) => subtopic.keyPoints),
    );
    const joined = bullets.join(" ").toLowerCase();
    expect(joined).not.toContain("good afternoon");
    expect(joined).not.toContain("confirm your voice");
    expect(joined).toContain("panipat");
    expect(joined).toContain("1526");
  });

  test("candidateSentences strips filler and keeps facts", () => {
    const sentences = candidateSentences(
      "So hello everyone and good afternoon to all. The Regulating Act 1773 created the Governor-General post.",
    );
    expect(sentences.some((s) => /1773/.test(s))).toBe(true);
    expect(sentences.some((s) => /good afternoon/i.test(s))).toBe(false);
  });
});

import { masterpackToNotes } from "../src/core/notes-adapter";
import type { Masterpack } from "../src/core/types";

describe("empty-section safety net", () => {
  test("fills a fact-less section from the masterpack", () => {
    const mp: Masterpack = {
      videoId: "v1",
      title: "Medieval History",
      duration: 600,
      sourceLang: "en",
      targetLang: "English",
      depth: "standard",
      compression: {
        originalChars: 1000,
        masterpackChars: 500,
        estimatedTokens: 120,
        savings: "50%",
      },
      outline: [
        {
          chapter: "Khiljis",
          timeRange: [0, 300],
          subtopics: [
            {
              title: "Alauddin Khilji",
              timeRange: [10, 120],
              keyPoints: ["Alauddin Khilji ruled from 1296 to 1316.", "He introduced market reforms."],
              allMentions: [],
            },
          ],
        },
      ],
      droppedFluff: {
        sponsorSegments: 0,
        fillerWordsRemoved: 0,
        duplicateLines: 0,
        passingMentions: 0,
      },
    };
    const prose = "## Khiljis [0:10]\n\nThis topic covers the Khilji dynasty.";
    const notes = masterpackToNotes(mp, prose);
    expect(notes.sections.length).toBe(1);
    expect(notes.sections[0].bullets.length).toBeGreaterThan(0);
    expect(notes.sections[0].bullets.join(" ")).toContain("1296");
  });
});
