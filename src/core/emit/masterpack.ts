import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  Depth,
  FetchedVideo,
  Masterpack,
  MasterpackChapter,
  ScrubResult,
} from "../types";
import { DEPTHS } from "../types";
import { countTokens } from "../tokens";
import { formatTimestamp } from "../../lib/youtube/url";
import type { DraftChapter } from "../segment/cluster";

export interface BuildMasterpackInput {
  video: FetchedVideo;
  scrub: ScrubResult;
  outline: DraftChapter[];
  depth: Depth;
  targetLang: string;
  passingMentions: number;
}

function toMasterpackChapters(outline: DraftChapter[]): MasterpackChapter[] {
  return outline.map((chapter) => ({
    chapter: chapter.chapter,
    timeRange: chapter.timeRange,
    subtopics: chapter.subtopics.map((subtopic) => ({
      title: subtopic.title,
      timeRange: subtopic.timeRange,
      keyPoints: [...subtopic.keyPoints],
      allMentions: subtopic.allMentions.map((mention) => ({ ...mention })),
    })),
  }));
}

export function masterpackToText(mp: Masterpack): string {
  const lines: string[] = [];

  lines.push("# VIDEONOTES MASTERPACK");
  lines.push(`TITLE: ${mp.title}`);
  lines.push(`VIDEO: https://www.youtube.com/watch?v=${mp.videoId}`);
  lines.push(
    `DURATION: ${formatTimestamp(mp.duration)} | LANG: ${mp.sourceLang}->${mp.targetLang} | DEPTH: ${mp.depth}`,
  );
  if (mp.sourceCaptionType === "auto") {
    lines.push(
      "CAPTIONS: auto-generated (ASR) — expect misheard names, numbers and technical terms; do not invent corrections.",
    );
  }
  if (mp.contentFlags?.length) {
    lines.push(`CONTENT: ${mp.contentFlags.join(", ")}`);
  }
  lines.push(
    `COMPRESSION: ${mp.compression.originalChars} -> ${mp.compression.masterpackChars} chars (~${mp.compression.estimatedTokens} tokens, ${mp.compression.savings} saved)`,
  );
  lines.push(
    `FLUFF REMOVED: ${mp.droppedFluff.sponsorSegments} sponsor blocks, ${mp.droppedFluff.fillerWordsRemoved} filler words, ${mp.droppedFluff.duplicateLines} duplicate lines, ${mp.droppedFluff.passingMentions} passing mentions`,
  );

  mp.outline.forEach((chapter, chapterIndex) => {
    lines.push("");
    lines.push(
      `## ${chapterIndex + 1}. ${chapter.chapter} [${formatTimestamp(chapter.timeRange[0])}-${formatTimestamp(chapter.timeRange[1])}]`,
    );
    for (const subtopic of chapter.subtopics) {
      lines.push(
        `### ${subtopic.title} [${formatTimestamp(subtopic.timeRange[0])}-${formatTimestamp(subtopic.timeRange[1])}]`,
      );
      for (const point of subtopic.keyPoints) {
        lines.push(`- ${point}`);
      }
      if (subtopic.allMentions.length) {
        const mentions = subtopic.allMentions
          .map((mention) => `${formatTimestamp(mention.t)} ${mention.gist}`)
          .join("; ");
        lines.push(`@ ${mentions}`);
      }
    }
  });

  return `${lines.join("\n")}\n`;
}

export function masterpackToJson(mp: Masterpack): string {
  return `${JSON.stringify(mp, null, 2)}\n`;
}

export function buildMasterpack(input: BuildMasterpackInput): Masterpack {
  const { video, scrub, outline, depth, targetLang, passingMentions } = input;

  const originalChars = video.segments.reduce((sum, segment) => sum + segment.text.length, 0);
  const originalText = video.segments.map((segment) => segment.text).join(" ");
  const originalTokens = countTokens(originalText);

  const mp: Masterpack = {
    videoId: video.videoId,
    title: video.title,
    duration: video.duration,
    sourceLang: video.sourceLang,
    targetLang,
    depth,
    sourceCaptionType: video.sourceCaptionType,
    contentFlags: video.contentFlags ?? [],
    compression: {
      originalChars,
      masterpackChars: 0,
      estimatedTokens: 0,
      savings: "0%",
    },
    outline: toMasterpackChapters(outline),
    droppedFluff: {
      sponsorSegments: scrub.stats.sponsorSegments,
      fillerWordsRemoved: scrub.stats.fillerWordsRemoved,
      duplicateLines: scrub.stats.duplicateLines,
      passingMentions,
    },
  };

  for (let pass = 0; pass < 3; pass++) {
    const text = masterpackToText(mp);
    const masterpackChars = text.length;
    const estimatedTokens = countTokens(text);
    const ratio = originalChars > 0 ? 1 - masterpackChars / originalChars : 0;
    mp.compression = {
      originalChars,
      masterpackChars,
      estimatedTokens,
      savings: `${Math.max(0, Math.round(ratio * 100))}%`,
      breakdown: {
        originalTokens,
        masterpackTokens: estimatedTokens,
        savingsPct: Math.max(0, Math.round(ratio * 100)),
        apiTargetTokens: DEPTHS[depth].apiTargetTokens,
      },
    };
  }

  return mp;
}

export interface WrittenMasterpack {
  jsonPath: string;
  txtPath: string;
  masterpack: Masterpack;
  text: string;
}

export async function writeMasterpack(mp: Masterpack, dir: string): Promise<WrittenMasterpack> {
  await mkdir(dir, { recursive: true });
  const jsonPath = join(dir, "masterpack.json");
  const txtPath = join(dir, "masterpack.txt");
  const text = masterpackToText(mp);
  await writeFile(jsonPath, masterpackToJson(mp), "utf8");
  await writeFile(txtPath, text, "utf8");
  return { jsonPath, txtPath, masterpack: mp, text };
}

export async function readMasterpack(jsonPath: string): Promise<Masterpack> {
  const raw = await readFile(jsonPath, "utf8");
  return JSON.parse(raw) as Masterpack;
}
