export type Depth = "cheatsheet" | "brief" | "standard" | "deep" | "exhaustive";

export interface DepthProfile {
  label: string;
  sentenceKeep: number;
  apiTargetTokens: number;
  pdfPages: string;
}

export const DEPTHS: Record<Depth, DepthProfile> = {
  cheatsheet: {
    label: "Cheatsheet",
    sentenceKeep: 0.1,
    apiTargetTokens: 1000,
    pdfPages: "1",
  },
  brief: {
    label: "Brief",
    sentenceKeep: 0.25,
    apiTargetTokens: 1500,
    pdfPages: "1-2",
  },
  standard: {
    label: "Standard",
    sentenceKeep: 0.45,
    apiTargetTokens: 4000,
    pdfPages: "3-6",
  },
  deep: {
    label: "Deep",
    sentenceKeep: 0.7,
    apiTargetTokens: 8000,
    pdfPages: "8-15",
  },
  exhaustive: {
    label: "Exhaustive",
    sentenceKeep: 0.9,
    apiTargetTokens: 12000,
    pdfPages: "20+",
  },
};

export function isDepth(value: unknown): value is Depth {
  return (
    value === "cheatsheet" ||
    value === "brief" ||
    value === "standard" ||
    value === "deep" ||
    value === "exhaustive"
  );
}

export interface TranscriptSegment {
  start: number;
  dur: number;
  text: string;
}

export interface Chapter {
  title: string;
  start_time: number;
  end_time: number;
}

export type CaptionType = "auto" | "manual";

export type ContentFlag = "math_heavy" | "code_heavy" | "hinglish";

export interface FetchedVideo {
  videoId: string;
  url: string;
  title: string;
  channel: string;
  description: string;
  category: string | null;
  thumbnail: string;
  duration: number;
  chapters: Chapter[];
  segments: TranscriptSegment[];
  sourceLang: string;
  sponsorRanges: { start: number; end: number }[];
  sourceCaptionType?: CaptionType;
  contentFlags?: ContentFlag[];
}

export interface Block {
  text: string;
  start: number;
  end: number;
}

export interface ScrubStats {
  sponsorSegments: number;
  fillerWordsRemoved: number;
  duplicateLines: number;
  promoLines: number;
}

export interface ScrubResult {
  blocks: Block[];
  text: string;
  stats: ScrubStats;
}

export interface EmbeddedBlock extends Block {
  vector: number[];
}

export interface Mention {
  t: number;
  gist: string;
}

export interface MasterpackSubtopic {
  title: string;
  timeRange: [number, number];
  keyPoints: string[];
  allMentions: Mention[];
}

export interface MasterpackChapter {
  chapter: string;
  timeRange: [number, number];
  subtopics: MasterpackSubtopic[];
}

export interface Masterpack {
  videoId: string;
  title: string;
  duration: number;
  sourceLang: string;
  targetLang: string;
  depth: Depth;
  sourceCaptionType?: CaptionType;
  contentFlags?: ContentFlag[];
  compression: {
    originalChars: number;
    masterpackChars: number;
    estimatedTokens: number;
    savings: string;
    breakdown?: {
      originalTokens: number;
      masterpackTokens: number;
      savingsPct: number;
      apiTargetTokens: number;
    };
  };
  outline: MasterpackChapter[];
  droppedFluff: {
    sponsorSegments: number;
    fillerWordsRemoved: number;
    duplicateLines: number;
    passingMentions: number;
  };
}
