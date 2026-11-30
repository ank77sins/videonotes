export interface ValidationFixture {
  slug: string;
  url: string;
  expect: string;
  notes?: string;
}

export const FIXTURES: ValidationFixture[] = [
  { slug: "01-lecture-standard", url: "FILL_ME", expect: "4+ chapters, 2+ subtopics/chapter, one subtopic with 2+ allMentions" },
  { slug: "02-auto-captions", url: "FILL_ME", expect: "sourceCaptionType = auto, ASR warning in masterpack.txt" },
  { slug: "03-code-talk", url: "FILL_ME", expect: "contentFlags includes code_heavy" },
  { slug: "04-math-talk", url: "FILL_ME", expect: "contentFlags includes math_heavy" },
  { slug: "05-hinglish", url: "FILL_ME", expect: "contentFlags includes hinglish" },
  { slug: "06-long-form", url: "FILL_ME", expect: "rejected with length cap unless --allow-long" },
  { slug: "07-hindi", url: "FILL_ME", expect: "Hindi output PDF renders Devanagari" },
  { slug: "08-music", url: "FILL_ME", expect: "rejected as music" },
  { slug: "09-no-captions", url: "FILL_ME", expect: "rejected, no captions" },
  { slug: "10-short", url: "FILL_ME", expect: "rejected, too short" },
  { slug: "11-conference-talk", url: "FILL_ME", expect: "clean outline, no invented facts" },
  { slug: "12-tutorial", url: "FILL_ME", expect: "keyPoints present, timestamps preserved" },
  { slug: "13-interview", url: "FILL_ME", expect: "chapters from text tiling" },
  { slug: "14-deep-dive", url: "FILL_ME", expect: "deep depth yields more subtopics" },
  { slug: "15-brief", url: "FILL_ME", expect: "brief depth yields 1-2 pages" },
];
