export type LlmProvider =
  | "gemini"
  | "groq"
  | "openrouter"
  | "nvidia"
  | "freellmapi"
  | "custom"
  | "ollama"
  | "none";

export interface LlmConfig {
  provider: LlmProvider;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  fallbackModels?: string[];
}

export type NotesStyle = "notes" | "outline" | "study-guide" | "qa";
export type Depth = "cheatsheet" | "brief" | "standard" | "detailed" | "exhaustive";
export type Tone = "neutral" | "academic" | "casual" | "professional";

export type StudyGoal = "exam" | "general" | "research" | "revision";
export type StudyOutputFormat = "cheatsheet" | "summary" | "flashcards" | "quiz";

/** Everything the guided wizard learned about what the reader needs. */
export interface StudyBrief {
  /** Subject the notes are for, e.g. "Modern Indian History". */
  subject: string;
  /** Coarse bucket used to pick follow-up questions: history, polity, science, ... */
  category: string;
  goal: StudyGoal;
  /** Exam name when goal is "exam", e.g. "SSC CGL". */
  exam?: string;
  /** Target level, e.g. "college-exam". */
  level: string;
  /** Region/scope, e.g. "India". */
  region?: string;
  /** Era/period, e.g. "modern". */
  era?: string;
  /** Free-text answers and priorities gathered from the wizard. */
  focusPoints: string[];
  outputFormat: StudyOutputFormat;
  includeAnswerKey: boolean;
  language: string;
  depth: Depth;
  /** Capped subject knowledge gathered from Wikipedia / DuckDuckGo. */
  wikiFacts: string;
  wikiSources: { title: string; url: string }[];
  createdAt: number;
}

/** Saved defaults that pre-fill the wizard and steer every future PDF. */
export interface LearnerProfile {
  defaultExam?: string;
  defaultLevel?: string;
  defaultLanguage?: string;
  defaultFormat?: StudyOutputFormat;
  defaultDepth?: Depth;
  defaultGoal?: StudyGoal;
}

export interface PdfOptions {
  audience: string;
  depth: Depth;
  language: string;
  tone: Tone;
  includeSlides: boolean;
  includeTimestamps: boolean;
  includeTranscript: boolean;
  style: NotesStyle;
  coverTitle: string;
  author: string;
  /** Subject of the lecture, e.g. "Modern Indian History". */
  subject?: string;
  /** Target level, e.g. "college-exam". */
  level?: string;
  /** Requested output format, e.g. "summary", "cheatsheet". */
  outputFormat?: string;
  /** Merge repeated concepts into one line. */
  mergeRepetitions?: boolean;
  /** Drop conversational fluff, intros and outros. */
  excludeFluff?: boolean;
  /** Run a final AI review pass (spelling, facts, completeness). Default true. */
  deepReview?: boolean;
  /** Guided subject brief gathered before generation. */
  studyBrief?: StudyBrief;
}

export const DEFAULT_OPTIONS: PdfOptions = {
  audience: "General learners",
  depth: "standard",
  language: "English",
  tone: "neutral",
  includeSlides: false,
  includeTimestamps: true,
  includeTranscript: false,
  style: "notes",
  coverTitle: "",
  author: "",
  subject: "",
  level: "",
  outputFormat: "",
  mergeRepetitions: true,
  excludeFluff: true,
  deepReview: true,
};

export interface TranscriptSegment {
  start: number;
  duration: number;
  text: string;
}

export interface VideoMeta {
  videoId: string;
  title: string;
  channel: string;
  thumbnail: string;
  durationSeconds?: number;
  url: string;
}

export interface SlideItem {
  index: number;
  timestamp: number;
  imagePath: string;
  ocrText: string;
  caption: string;
}

export type NotesBlock =
  | { type: "para"; text: string }
  | { type: "bullets"; items: string[] }
  | { type: "steps"; items: string[] }
  | { type: "tip"; text: string }
  | { type: "table"; headers: string[]; rows: string[][] }
  | { type: "quiz"; items: QuizItem[] }
  | { type: "flashcards"; items: { q: string; a: string }[] };

export interface QuizItem {
  q: string;
  options: string[];
  /** Correct option letter (A-D) or the answer text. */
  answer: string;
  /** Where in the video the question was asked, in seconds. */
  timestamp?: number;
}

export interface NotesSubsection {
  heading: string;
  blocks: NotesBlock[];
}

export interface NotesSection {
  heading: string;
  timestamp?: number;
  bullets: string[];
  blocks?: NotesBlock[];
  subsections?: NotesSubsection[];
  /**
   * Which part of the document this section belongs to:
   * "questions" = the question bank (every MCQ the teacher asked, in spoken
   * order); "notes" = faithful, chronological video notes; "revision" =
   * topic-wise cheatsheet for revision. Undefined is treated as "notes".
   */
  part?: "questions" | "notes" | "revision";
}

export interface NotesDocument {
  title?: string;
  summary: string;
  sections: NotesSection[];
  keyTakeaways: string[];
  questions?: { q: string; a: string }[];
  excluded?: string[];
  warning?: string;
  languageWarning?: string;
  /** True once the AI review/fact-check pass has run. */
  reviewed?: boolean;
  /** True when at least one review chunk was checked against live web evidence. */
  webVerified?: boolean;
  /** Non-fatal problem encountered during review (kept notes are still usable). */
  reviewWarning?: string;
}

export type JobStatus = "queued" | "running" | "done" | "error" | "cancelled";

export interface JobRecord {
  id: string;
  url: string;
  videoId: string | null;
  title: string | null;
  channel: string | null;
  thumbnail: string | null;
  duration: number | null;
  status: JobStatus;
  step: string | null;
  progress: number;
  message: string | null;
  options: string | null;
  error: string | null;
  pdfPath: string | null;
  slidesCount: number;
  provider: string | null;
  segments: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface JobView {
  id: string;
  url: string;
  videoId: string | null;
  title: string | null;
  channel: string | null;
  thumbnail: string | null;
  duration: number | null;
  status: JobStatus;
  step: string | null;
  progress: number;
  message: string | null;
  error: string | null;
  slidesCount: number;
  provider: string | null;
  createdAt: number;
  hasPdf: boolean;
}
