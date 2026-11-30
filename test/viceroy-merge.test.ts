import { describe, expect, test } from "bun:test";
import { clusterOutline } from "../src/core/segment/cluster";
import type { Chapter, EmbeddedBlock } from "../src/core/types";
import type { BlockEntities } from "../src/core/segment/entities";

const chapters: Chapter[] = [{ title: "Empire", start_time: 0, end_time: 3600 }];

const longSentence = (text: string) => `${text} and this is a sufficiently long sentence for the extractor to keep it.`;

const blocks: EmbeddedBlock[] = [
  {
    start: 45,
    end: 60,
    text: longSentence("Warren Hastings arrived in Bengal as the first governor general"),
    vector: [1, 0, 0],
  },
  {
    start: 3100,
    end: 3115,
    text: longSentence("Warren Hastings was later impeached in a famous trial in London"),
    vector: [1, 0, 0],
  },
];

const entities: BlockEntities[] = [
  { blockIdx: 0, entities: ["warren hastings"] },
  { blockIdx: 1, entities: ["warren hastings"] },
];

describe("viceroy / entity merge", () => {
  test("the same entity at 0:45 and 51:40 becomes ONE subtopic with TWO mentions", () => {
    const result = clusterOutline(chapters, blocks, entities, { minMentions: 1, keyPointsPerSubtopic: 4 });

    const subtopics = result.chapters.flatMap((chapter) => chapter.subtopics);
    const hastings = subtopics.filter((subtopic) => subtopic.title.toLowerCase().includes("warren hastings"));

    expect(hastings.length).toBe(1);
    expect(hastings[0].allMentions.length).toBe(2);
    expect(hastings[0].allMentions[0].t).toBe(45);
    expect(hastings[0].allMentions[1].t).toBe(3100);
  });
});
