import { complete, isConfigured } from "../llm";
import { extractiveKeyPoints } from "../llm/extractive";
import { loadConfig } from "@/core/config/loader";
import { envKeyForProvider } from "@/core/config/provider-env";
import { resolveTargetLanguage } from "@/core/config/languages";
import { probeModels } from "@/lib/llm/health";
import { formatMasterpack, resetApiCallCount, reviewChunk } from "@/core/api/inferbase-client";
import { chunkReviewText, reviewNotes } from "@/core/notes/review";
import { notesToReviewText } from "@/core/notes/notes-text";
import { gatherEvidence } from "@/core/search/fact-check";
import { isSearchEnabled } from "@/core/search/provider";
import type { Config } from "@/core/config/defaults";
import { combineProse, combineMasterpacks, type ProducedPart } from "@/core/long-video";
import { buildAdaptiveLeaves, type LeafPart } from "@/core/chunk-adaptive";
import { fitMasterpackToBudget, MASTERPACK_TOKEN_BUDGET } from "@/core/chunk-fit";
import { countTokens } from "@/core/tokens";
import { briefToPromptText, goalGuidance } from "@/lib/study/brief";
import { appendRevisionPart, masterpackToNotes } from "@/core/notes-adapter";
import { detectLanguage } from "@/core/fetch/language-detect";
import type { FetchedVideo } from "@/core/types";
import type {
  LlmConfig,
  NotesBlock,
  NotesDocument,
  NotesSection,
  NotesSubsection,
  PdfOptions,
  SlideItem,
  TranscriptSegment,
  VideoMeta,
} from "../types";
import { formatTimestamp } from "../youtube/url";
import { compressTranscript, renderDigest, type CompressedTranscript } from "./compress";

const CLOUD_PASS_CHARS = 45_000;
const LOCAL_PASS_CHARS = 12_000;
const MAX_PASSES = 8;

const FINAL_TOKENS: Record<"cloud" | "local", Record<PdfOptions["depth"], number>> = {
  cloud: { cheatsheet: 1500, brief: 3000, standard: 6000, detailed: 8000, exhaustive: 12000 },
  local: { cheatsheet: 900, brief: 1800, standard: 2400, detailed: 3000, exhaustive: 5000 },
};

function isCloud(cfg: LlmConfig): boolean {
  return cfg.provider !== "ollama" && cfg.provider !== "none";
}

function safeJson<T>(raw: string): T | null {
  const cleaned = raw
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/i, "")
    .trim();
  const first = cleaned.indexOf("{");
  const last = cleaned.lastIndexOf("}");
  const candidate = first !== -1 && last !== -1 ? cleaned.slice(first, last + 1) : cleaned;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    return null;
  }
}

interface AudienceSpec {
  subject: string;
  level: string;
  format: string;
  mergeRepetitions: boolean;
  excludeFluff: boolean;
  raw: string;
}

const FORMATS = new Set(["cheatsheet", "flashcards", "summary", "slides"]);

function parseAudience(value: string): AudienceSpec {
  const raw = value ?? "";
  const field = (name: string) => {
    const match = raw.match(new RegExp(`${name}\\s*:\\s*([^|]+)`, "i"));
    return match?.[1]?.trim() ?? "";
  };
  const subject = field("SUBJECT");
  const level = field("LEVEL");
  const format = field("FORMAT").toLowerCase();
  const rules = field("RULES").toLowerCase();
  const structured = Boolean(subject || level || format);

  if (!structured) {
    return {
      subject: raw.trim(),
      level: "",
      format: "cheatsheet",
      mergeRepetitions: true,
      excludeFluff: true,
      raw,
    };
  }

  return {
    subject,
    level,
    format: FORMATS.has(format) ? format : "cheatsheet",
    mergeRepetitions: rules.includes("merge repetitions"),
    excludeFluff: rules.includes("exclude fluff"),
    raw,
  };
}

function readerInstruction(spec: AudienceSpec): string {
  const parts: string[] = [];
  if (spec.subject) parts.push(`Subject: ${spec.subject}.`);
  if (spec.level) parts.push(`Target level: ${spec.level}.`);
  if (!parts.length && spec.raw) parts.push(`Target reader: ${spec.raw}.`);
  return parts.join(" ");
}

/**
 * Builds the audience fields passed to the formatting prompt. Explicit wizard
 * fields win; the legacy packed `audience` string is only a fallback.
 */
function promptFields(options: PdfOptions): {
  subject?: string;
  level?: string;
  format?: string;
  rules?: string;
  briefText?: string;
  subjectKnowledge?: string;
} {
  const spec = parseAudience(options.audience);
  const brief = options.studyBrief;
  const subject = brief?.subject?.trim() || options.subject?.trim() || spec.subject || undefined;
  const level = brief?.level?.trim() || options.level?.trim() || spec.level || undefined;
  const format =
    brief?.outputFormat || options.outputFormat?.trim() || (spec.subject ? spec.format : undefined);
  const merge = options.mergeRepetitions ?? spec.mergeRepetitions;
  const exclude = options.excludeFluff ?? spec.excludeFluff;
  const rules = [merge ? "Merge repetitions" : "", exclude ? "Exclude fluff" : ""]
    .filter(Boolean)
    .join(", ");
  const briefText = brief
    ? `${briefToPromptText(brief)} | ${goalGuidance(brief.goal)}`
    : undefined;
  const subjectKnowledge = brief?.wikiFacts?.trim() || undefined;
  return { subject, level, format, rules: rules || undefined, briefText, subjectKnowledge };
}

/**
 * Re-fits a masterpack so the reader brief and subject knowledge also fit
 * inside the single-request hard cap.
 */
function fitForBrief<T extends { masterpack: Parameters<typeof fitMasterpackToBudget>[0]; text: string }>(
  entry: T,
  prompt: { briefText?: string; subjectKnowledge?: string },
): T {
  const extra = countTokens(`${prompt.briefText ?? ""}\n${prompt.subjectKnowledge ?? ""}`);
  if (!extra) return entry;
  const budget = Math.max(1000, MASTERPACK_TOKEN_BUDGET - extra);
  if (countTokens(entry.text) <= budget) return entry;
  const fitted = fitMasterpackToBudget(entry.masterpack, budget);
  return { ...entry, masterpack: fitted.masterpack, text: fitted.text };
}

function formatInstruction(spec: AudienceSpec): string {
  switch (spec.format) {
    case "flashcards":
      return "FORMAT OVERRIDE: produce a flashcard deck. Fill the questions array with 20-40 high-yield Q/A pairs; keep sections minimal, one per topic.";
    case "summary":
      return "FORMAT OVERRIDE: produce a structured summary: short paragraphs per topic with bolded key terms, plus a bullet recap at the end of each section.";
    case "slides":
      return "FORMAT OVERRIDE: produce timestamped slide-style notes: one section per topic with its timestamp set, bullets only, each bullet starting with the key term in bold.";
    default:
      return "FORMAT OVERRIDE: ultra-dense cheatsheet. Prefer table blocks and 'Term | fact, fact, fact' key-value bullets; no paragraph longer than two lines.";
  }
}

function styleInstruction(style: PdfOptions["style"]): string {
  switch (style) {
    case "outline":
      return "Emphasis: a hierarchical outline. Prefer short bullet blocks over paragraphs; nest detail under subsections.";
    case "study-guide":
      return "Emphasis: an ultra-dense exam cheatsheet. Prefer tables and 'Topic | fact, fact, fact' key-value lines over paragraphs. Merge repeated concepts into one line and mark them with a star.";
    case "qa":
      return "Emphasis: a Q&A document. Organise sections as questions with thorough answers, and fill the questions array.";
    default:
      return "Emphasis: detailed lecture notes. Explanatory paragraphs plus bullets, steps and tables.";
  }
}

function depthInstruction(depth: PdfOptions["depth"]): string {
  switch (depth) {
    case "cheatsheet":
      return "Length: cheatsheet. 1-2 sections. Formulas, dates and names only. No prose.";
    case "brief":
      return "Length: brief. 3-6 sections. Keep every fact but compress wording hard.";
    case "detailed":
      return "Length: thorough. 6-12 sections, keep examples, numbers and caveats in full.";
    case "exhaustive":
      return "Length: exhaustive. 12-25 sections, near-transcript coverage, keep every example and caveat.";
    default:
      return "Length: balanced. 4-9 sections.";
  }
}

const SYSTEM_PROMPT = [
  "ROLE: You are a world-class exam coach and note-maker. You receive a LOCALLY CLEANED DIGEST of a YouTube lecture: filler, duplicates, sponsor reads and timestamps have already been stripped on the user's device, and the material is grouped into topics with key sentences, keywords and extracted facts.",
  "Your only job is the final polish: rebuild the digest into one coherent, ultra-dense, PDF-ready document in the requested JSON schema.",
  "OUTPUT SHAPE: hierarchical document: H1 title -> sections (topics/chapters) -> blocks (tables, bullets, steps) -> subsections when a topic splits.",
  "ABSOLUTE RULES (never violate):",
  "1. REWRITE, NEVER COPY. Never reproduce a digest sentence verbatim. Every idea becomes a condensed fact line in your own words.",
  "2. ZERO INFORMATION LOSS. Keep every name, date, number, statistic, article, section, formula, case name, definition, step, example, warning and caveat from the digest. Compress words, never content.",
  "3. DENSITY: 1 bullet = 1 fact. Prefer 'Term | fact, fact, fact' key-value lines and tables. One page of output must cover 10+ minutes of video.",
  "4. STRUCTURE: group by topic with descriptive headings (e.g. 'Viceroys & Their Reforms (1848-1872)'), in chronological or logical order. Never 'Part 1' or 'Section 2'.",
  "5. TABLES MANDATORY: any person, act, date, formula or comparison with 2+ attributes becomes a table block.",
  "6. REPETITION = IMPORTANCE: if a fact is repeated or stressed, write it once and append '★ (repeated - high priority)'.",
  "7. NEVER INVENT. Nothing outside the digest. Unclear material -> [unclear: best-guess wording].",
  "8. ZERO FLUFF: no introductions, no conclusions, no 'the speaker explains', no motivational talk, no sponsor content. Attribute opinions only when needed: 'claims: ...'.",
  "9. DEFINITIONS: collect key terms in a section titled 'Key Terms & Definitions' as a table (Term | Meaning), when the digest has enough definitions.",
  "10. FINALE: end with a section titled 'One-Page Rapid Revision' containing one table: Topic | Must-Remember Facts.",
  "11. PRESERVE STRUCTURE OF ARGUMENTS. If the speaker says '3 reasons', output exactly 3. If step order matters, keep the order.",
  "BLOCK DISCIPLINE: para only for 1-2 lines of context; bullets max ~2 lines each; steps only for procedures; tables for everything multi-attribute.",
  "Bold only key terms and labels, using **double asterisks** inside text. No emojis, no HTML, no LaTeX, no decorative separators.",
  "SELF-CHECK before answering: could a student revise ONLY from this? Any verbatim digest sentence left? Any number or name missing? Any topic without a table or bullets? Fix, then answer.",
].join(" ");

const SCHEMA_HINT = [
  "Respond with STRICT JSON only, no prose and no code fences, matching exactly:",
  '{"title": string, "overview": string, "keyTakeaways": string[],',
  '"sections": [{"heading": string, "timestamp": number|null,',
  '"blocks": [{"type":"para","text":string} | {"type":"bullets","items":string[]} | {"type":"steps","items":string[]} | {"type":"table","headers":string[],"rows":string[][]}],',
  '"subsections": [{"heading": string, "blocks": [...]}]}],',
  '"questions": [{"q": string, "a": string}], "excluded": string[]}',
  "overview is 1-2 sentences. keyTakeaways has at most 5 bullets, each a fact from the digest. timestamp is total seconds or null.",
  "Prefer table and bullets blocks; use para only for 1-2 sentences of context; every section must contain at least one table or bullets block.",
  "questions only for study-guide, qa or flashcards formats, otherwise [].",
].join(" ");

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isRateLimit(message: string): boolean {
  return /(?:^|\D)429(?:\D|$)|rate limit|too many requests|quota exceeded/i.test(message);
}

async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) {
        const message = err instanceof Error ? err.message : String(err);
        const wait = isRateLimit(message) ? 6000 * (i + 1) + i * 4000 : 900 * (i + 1);
        await sleep(wait);
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Request failed.");
}

function cleanText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/⭐/g, "★")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanList(value: unknown, limit = 400): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(cleanText).filter(Boolean).slice(0, limit);
}

function normalizeBlocks(value: unknown): NotesBlock[] {
  if (!Array.isArray(value)) return [];
  const blocks: NotesBlock[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const type = cleanText(item.type).toLowerCase();
    if (type === "para" || type === "paragraph" || type === "text") {
      const text = cleanText(item.text);
      if (text) blocks.push({ type: "para", text });
      continue;
    }
    if (type === "bullets" || type === "list" || type === "bullet") {
      const items = cleanList(item.items ?? item.bullets);
      if (items.length) blocks.push({ type: "bullets", items });
      continue;
    }
    if (type === "steps" || type === "numbered" || type === "ordered") {
      const items = cleanList(item.items ?? item.steps);
      if (items.length) blocks.push({ type: "steps", items });
      continue;
    }
    if (type === "table") {
      const headers = cleanList(item.headers, 6);
      const rows = Array.isArray(item.rows)
        ? item.rows
            .filter((row): row is unknown[] => Array.isArray(row))
            .map((row) => row.map(cleanText).slice(0, headers.length || 6))
            .filter((row) => row.some(Boolean))
        : [];
      if (headers.length && rows.length) blocks.push({ type: "table", headers, rows });
    }
  }
  return blocks;
}

function normalizeSubsections(value: unknown): NotesSubsection[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === "object")
    .map((s) => ({
      heading: cleanText(s.heading) || "Details",
      blocks: normalizeBlocks(s.blocks),
    }))
    .filter((s) => s.blocks.length > 0);
}

function normalizeSections(value: unknown): NotesSection[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === "object")
    .map((s) => {
      const blocks = normalizeBlocks(s.blocks);
      const bullets = cleanList(s.bullets);
      const legacy: NotesBlock[] = bullets.length ? [{ type: "bullets", items: bullets }] : [];
      return {
        heading: cleanText(s.heading) || "Section",
        timestamp: typeof s.timestamp === "number" ? s.timestamp : undefined,
        bullets,
        blocks: blocks.length ? blocks : legacy,
        subsections: normalizeSubsections(s.subsections),
      };
    })
    .filter((s) => (s.blocks?.length ?? 0) > 0 || (s.subsections?.length ?? 0) > 0);
}

function slidesPromptBlock(slides: SlideItem[]): string {
  if (!slides.length) return "";
  const lines = slides.map((s) => {
    const parts = [`[${formatTimestamp(s.timestamp)}]`];
    if (s.ocrText) parts.push(`text: ${s.ocrText.slice(0, 400)}`);
    if (s.caption) parts.push(`visual: ${s.caption}`);
    return parts.join(" — ");
  });
  return `\n\nSlides captured from the video (timestamp — content):\n${lines.join("\n")}`;
}

function splitDigest(digest: string, limit: number): string[] {
  const blocks = digest.split(/\n(?=## TOPIC )/);
  const passes: string[] = [];
  let buf = "";
  for (const block of blocks) {
    if (block.length > limit) {
      if (buf.trim()) {
        passes.push(buf.trim());
        buf = "";
      }
      passes.push(block.slice(0, limit));
      continue;
    }
    if (buf.length && buf.length + block.length + 1 > limit) {
      passes.push(buf.trim());
      buf = block;
      continue;
    }
    buf += `${buf ? "\n" : ""}${block}`;
  }
  if (buf.trim()) passes.push(buf.trim());
  return passes.slice(0, MAX_PASSES);
}

function buildSystem(options: PdfOptions): string {
  const spec = parseAudience(options.audience);
  return [
    SYSTEM_PROMPT,
    `LANGUAGE RULE: write the ENTIRE document in ${options.language}, translating if the source audio is in another language; keep proper nouns, act names and standard technical terms in their commonly used form.`,
    readerInstruction(spec),
    `Tone: ${options.tone}.`,
    formatInstruction(spec),
    styleInstruction(options.style),
    depthInstruction(options.depth),
    spec.mergeRepetitions
      ? "Merge repeated concepts into one line and mark them with ★ (repeated - high priority)."
      : "Do not mark repetitions; simply state each fact once.",
    spec.excludeFluff
      ? "Exclude all conversational fluff, intros, outros and sponsor segments."
      : "Keep brief context where it helps understanding.",
    options.includeTimestamps
      ? "Set each section's timestamp field to the moment that section starts."
      : "Set every section timestamp to null and do not write timestamps inside the text.",
    SCHEMA_HINT,
  ].join(" ");
}

async function callMaster(
  digest: string,
  meta: VideoMeta,
  options: PdfOptions,
  cfg: LlmConfig,
  maxTokens: number,
  part: { index: number; total: number },
  extra = "",
): Promise<NotesDocument> {
  const system = buildSystem(options);
  const position =
    part.total > 1
      ? `This is part ${part.index + 1} of ${part.total} of one long video. Cover ONLY the topics below, in order. Do not summarise topics that are not here.`
      : "Cover every topic below, in order.";

  const user = [
    `Video: "${meta.title}" by ${meta.channel}.`,
    position,
    "IMPORTANT: the result must NOT read like a transcript. Never quote or paraphrase the digest verbatim; convert everything into condensed fact lines, tables and key-value bullets.",
    "",
    "Locally cleaned digest:",
    digest,
    extra,
  ].join("\n");

  const ask = (systemPrompt: string, temperature: number) =>
    withRetry(
      () =>
        complete(
          cfg,
          [
            { role: "system", content: systemPrompt },
            { role: "user", content: user },
          ],
          { temperature, maxTokens },
        ),
      3,
    );

  let parsed = safeJson<Record<string, unknown>>(await ask(system, 0.2));

  if (!parsed) {
    parsed = safeJson<Record<string, unknown>>(
      await ask(
        `${system} Your previous attempt failed JSON validation. This time respond with ONLY the raw JSON object: no prose, no explanations, no code fences.`,
        0.1,
      ),
    );
  }

  if (!parsed) throw new Error("The model did not return valid JSON.");
  const sections = normalizeSections(parsed.sections);
  if (!sections.length) throw new Error("The model returned no sections.");

  return {
    title: cleanText(parsed.title) || undefined,
    summary: cleanText(parsed.overview) || cleanText(parsed.summary),
    keyTakeaways: cleanList(parsed.keyTakeaways, 5),
    sections,
    questions: Array.isArray(parsed.questions)
      ? parsed.questions
          .filter((q): q is Record<string, unknown> => Boolean(q) && typeof q === "object")
          .map((q) => ({ q: cleanText(q.q), a: cleanText(q.a) }))
          .filter((q) => q.q && q.a)
          .slice(0, 20)
      : [],
    excluded: cleanList(parsed.excluded, 10),
  };
}

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const key = item.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function mergePartials(partials: NotesDocument[]): NotesDocument {
  if (partials.length === 1) return partials[0];

  const sections: NotesSection[] = [];
  const byHeading = new Map<string, NotesSection>();
  for (const partial of partials) {
    for (const section of partial.sections) {
      const key = section.heading.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
      const existing = byHeading.get(key);
      if (existing) {
        existing.blocks = [...(existing.blocks ?? []), ...(section.blocks ?? [])];
        existing.subsections = [...(existing.subsections ?? []), ...(section.subsections ?? [])];
      } else {
        const copy: NotesSection = { ...section };
        byHeading.set(key, copy);
        sections.push(copy);
      }
    }
  }

  const summary = dedupeStrings(partials.map((p) => p.summary).filter(Boolean)).join(" ").slice(0, 1200);

  return {
    title: partials.find((p) => p.title)?.title,
    summary,
    sections,
    keyTakeaways: dedupeStrings(partials.flatMap((p) => p.keyTakeaways)).slice(0, 6),
    questions: partials.flatMap((p) => p.questions ?? []).slice(0, 20),
    excluded: dedupeStrings(partials.flatMap((p) => p.excluded ?? [])).slice(0, 10),
  };
}

function notesFromCompressed(
  compressed: CompressedTranscript,
  meta: VideoMeta,
  options: PdfOptions,
  slides: SlideItem[],
  segments: TranscriptSegment[] = [],
): NotesDocument {
  const sections: NotesSection[] = compressed.topics
    .map((topic) => {
      const bullets = dedupeStrings(topic.points);
      const blocks: NotesBlock[] = [];
      if (topic.facts.length) {
        blocks.push({ type: "para", text: `Key facts: ${topic.facts.join("; ")}.` });
      }
      if (bullets.length) blocks.push({ type: "bullets", items: bullets });
      return {
        heading: topic.heading,
        timestamp: options.includeTimestamps ? topic.start : undefined,
        bullets,
        blocks,
      };
    })
    .filter((section) => section.blocks.length > 0);

  if (!sections.length) {
    const fromTopics = compressed.topics.map((t) => t.points.join(" ")).join(" ");
    let fallback = extractiveKeyPoints(fromTopics, 6);
    if (!fallback.length && segments.length) {
      fallback = extractiveKeyPoints(segments.map((s) => s.text).join(" "), 6);
    }
    if (!fallback.length && segments.length) {
      fallback = segments
        .map((s) => s.text.replace(/\s+/g, " ").trim())
        .filter((text) => text.length > 3)
        .slice(0, 12);
    }
    if (fallback.length) {
      sections.push({
        heading: "Overview",
        bullets: fallback,
        blocks: [{ type: "bullets", items: fallback }],
      });
    }
  }

  const described = slides.filter((s) => s.caption || s.ocrText);
  if (described.length) {
    const items = described.map((s) => `[${formatTimestamp(s.timestamp)}] ${s.caption || s.ocrText}`);
    sections.push({
      heading: "Slides & visuals",
      bullets: items,
      blocks: [{ type: "bullets", items }],
    });
  }

  return {
    title: undefined,
    summary:
      compressed.takeaways.slice(0, 4).join(" ") || `Study notes for ${meta.title}.`,
    keyTakeaways: compressed.takeaways.slice(0, 5),
    sections,
    questions:
      options.style === "qa"
        ? compressed.takeaways.slice(0, 6).map((point, i) => ({
            q: `Key point ${i + 1}: what is the main idea?`,
            a: point,
          }))
        : [],
  };
}

function mapDepth(depth: PdfOptions["depth"]): "cheatsheet" | "brief" | "standard" | "deep" | "exhaustive" {
  if (depth === "detailed") return "deep";
  if (depth === "cheatsheet") return "cheatsheet";
  if (depth === "exhaustive") return "exhaustive";
  if (depth === "brief") return "brief";
  return "standard";
}

function coreProvider(
  cfg: LlmConfig,
): "inferbase" | "custom" | "groq" | "openrouter" | "nvidia" | "gemini" | "freellmapi" | "none" {
  switch (cfg.provider) {
    case "groq":
    case "openrouter":
    case "nvidia":
    case "gemini":
    case "freellmapi":
      return cfg.provider;
    case "custom":
      return "custom";
    default:
      return "none";
  }
}

function toFetchedVideo(segments: TranscriptSegment[], meta: VideoMeta): FetchedVideo {
  const text = segments.map((segment) => segment.text).join(" ");
  const duration =
    meta.durationSeconds && meta.durationSeconds > 0
      ? meta.durationSeconds
      : segments.reduce((max, segment) => Math.max(max, segment.start + segment.duration), 0);
  return {
    videoId: meta.videoId,
    url: meta.url,
    title: meta.title,
    channel: meta.channel,
    description: "",
    category: null,
    thumbnail: meta.thumbnail,
    duration,
    chapters: [],
    segments: segments.map((segment) => ({ start: segment.start, dur: segment.duration, text: segment.text })),
    sourceLang: detectLanguage(text),
    sponsorRanges: [],
  };
}

function slidesSection(slides: SlideItem[]): NotesSection | null {
  const described = slides.filter((slide) => slide.caption || slide.ocrText);
  if (!described.length) return null;
  const items = described.map((slide) => `[${formatTimestamp(slide.timestamp)}] ${slide.caption || slide.ocrText}`);
  return { heading: "Slides & visuals", bullets: items, blocks: [{ type: "bullets", items }] };
}

/**
 * Runs the final review/fact-check pass over the finished notes. Never throws:
 * on failure the unreviewed notes are returned with a warning.
 */
async function applyReview(
  notes: NotesDocument,
  opts: {
    config: Config;
    videoId: string;
    title: string;
    targetLang: string;
    depth: string;
    enabled: boolean;
    format?: string;
    onProgress?: (step: string, pct: number) => void;
  },
): Promise<NotesDocument> {
  if (!opts.enabled) return notes;
  // Structured formats (quiz/flashcards) are rebuilt from a strict parser and
  // cannot round-trip through the prose review pass, so keep them as written.
  const format = (opts.format ?? "").toLowerCase();
  if (format === "quiz" || format === "flashcards") {
    return { ...notes, reviewed: false };
  }
  try {
    const searchOn = isSearchEnabled();
    const maxInputTokens = searchOn ? 9000 : 12000;
    const chunks = chunkReviewText(notesToReviewText(notes), maxInputTokens);
    if (!chunks.length) return notes;
    resetApiCallCount(chunks.length);
    return await reviewNotes(notes, {
      title: opts.title,
      targetLang: opts.targetLang,
      depth: opts.depth,
      maxInputTokens,
      evidenceForChunk: searchOn ? ({ text }) => gatherEvidence(text) : undefined,
      onProgress: (index, total) =>
        opts.onProgress?.(
          `${searchOn ? "Reviewing & fact-checking on the web" : "Reviewing & fact-checking"} (${index + 1}/${total})`,
          Math.round(88 + ((index + 1) / total) * 4),
        ),
      runChunk: async ({ text, index, evidence }) => {
        const result = await reviewChunk({
          config: opts.config,
          text,
          videoId: opts.videoId,
          chunkIndex: index,
          title: opts.title,
          targetLang: opts.targetLang,
          depth: opts.depth,
          evidence,
        });
        return result.text;
      },
    });
  } catch (error) {
    return {
      ...notes,
      reviewWarning: `The final review pass failed (${error instanceof Error ? error.message.slice(0, 120) : "error"}); notes are shown as first written.`,
    };
  }
}

export async function buildNotes(
  segments: TranscriptSegment[],
  meta: VideoMeta,
  options: PdfOptions,
  slides: SlideItem[],
  cfg: LlmConfig,
  onProgress?: (step: string, pct: number) => void,
): Promise<{ notes: NotesDocument; usedAi: boolean }> {
  resetApiCallCount();
  onProgress?.("Preparing the transcript on this device", 4);

  const depth = mapDepth(options.depth);
  const resolvedLang = resolveTargetLanguage(options.language);
  const targetLang = resolvedLang.label;
  const provider = coreProvider(cfg);
  const envKey = provider === "none" ? undefined : envKeyForProvider(provider);
  const resolvedKey = cfg.apiKey?.trim() || envKey || null;
  const config = loadConfig({
    apiKey: resolvedKey,
    apiProvider: provider,
    apiBaseUrl: cfg.baseUrl ?? null,
    apiModel: cfg.model ?? null,
    apiFallbackModels: cfg.fallbackModels ?? [],
    enableLocalLLM: false,
    defaultDepth: depth,
    defaultTargetLang: targetLang,
  });

  const video = toFetchedVideo(segments, meta);

  const emptyFallback = (reason: string) => ({
    notes: {
      ...notesFromCompressed(
        {
          topics: [],
          takeaways: [],
          facts: [],
          stats: {
            segments: segments.length,
            originalChars: 0,
            cleanChars: 0,
            digestChars: 0,
            sentences: 0,
            removedFiller: 0,
            removedDuplicates: 0,
            removedSponsor: 0,
            topics: 0,
            ms: 0,
          },
        },
        meta,
        options,
        slides,
        segments,
      ),
      warning: reason,
    },
    usedAi: false,
  });

  // Split the transcript into as many parts as the token budget needs, so a
  // long video is never crushed into a single call that only covers its
  // opening minutes.
  let leaves: LeafPart[];
  try {
    onProgress?.("Splitting the transcript into budget-sized parts", 8);
    const start = video.segments[0]?.start ?? 0;
    leaves = await buildAdaptiveLeaves(
      video,
      { start, end: Math.max(start + 1, video.duration), segments: video.segments },
      {
        video,
        config,
        depth,
        targetLang,
        useCache: true,
        onProgress: (step, fraction) => onProgress?.(step, Math.round(8 + fraction * 58)),
      },
      MASTERPACK_TOKEN_BUDGET,
    );
  } catch (error) {
    return emptyFallback(error instanceof Error ? error.message : "Local preparation failed.");
  }

  if (!leaves.length) {
    return emptyFallback("No transcript segments survived local cleaning → pick a video with working captions.");
  }
  for (const note of leaves.flatMap((leaf) => leaf.notes)) onProgress?.(note, 66);

  const baseMasterpack =
    leaves.length === 1
      ? leaves[0].masterpack
      : combineMasterpacks(
          leaves.map((leaf) => ({ window: leaf.window, masterpack: leaf.masterpack, prose: "" })),
          video,
          depth,
          targetLang,
        );

  const buildLocalNotes = (): NotesDocument => {
    const notes = masterpackToNotes(baseMasterpack);
    const section = slidesSection(slides);
    if (section) notes.sections.push(section);
    return notes;
  };

  const effectiveCfg: LlmConfig = resolvedKey && !cfg.apiKey ? { ...cfg, apiKey: resolvedKey } : cfg;
  if (!isConfigured(effectiveCfg) || provider === "none") {
    onProgress?.("Building notes from the local masterpack", 100);
    return { notes: appendRevisionPart(buildLocalNotes(), options.studyBrief?.outputFormat ?? options.outputFormat), usedAi: false };
  }

  try {
    let languageMismatch = false;
    let mismatchLang = "";
    const prompt = promptFields(options);

    if (leaves.length > 1) {
      resetApiCallCount(leaves.length);
      const produced: ProducedPart[] = [];
      for (let i = 0; i < leaves.length; i++) {
        onProgress?.(
          `Formatting part ${i + 1}/${leaves.length} (one API call each)`,
          Math.round(72 + (i / leaves.length) * 24),
        );
        const leaf = leaves[i];
        const part = fitForBrief({ masterpack: leaf.masterpack, text: leaf.text }, prompt);
        const result = await formatMasterpack({
          config,
          masterpack: part.masterpack,
          text: part.text,
          depth,
          targetLang,
          chunkIndex: i,
          ...prompt,
        });
        if (result.languageMismatch) {
          languageMismatch = true;
          mismatchLang = result.detectedLang;
        }
        produced.push({ window: leaf.window, masterpack: leaf.masterpack, prose: result.prose });
      }
      onProgress?.("Laying out the document", 98);
      const prose = combineProse(produced, video);
      const combined = combineMasterpacks(produced, video, depth, targetLang);
      const notes = masterpackToNotes(combined, prose, prompt.format);
      const section = slidesSection(slides);
      if (section) notes.sections.push(section);
      if (languageMismatch) {
        notes.languageWarning = `The model answered in "${mismatchLang}" instead of "${targetLang}" — some sentences may not be translated.`;
      }
      const reviewed = await applyReview(notes, {
        config,
        videoId: video.videoId,
        title: meta.title,
        targetLang,
        depth,
        enabled: options.deepReview !== false,
        format: prompt.format,
        onProgress,
      });
      return { notes: appendRevisionPart(reviewed, prompt.format), usedAi: true };
    }

    onProgress?.("Formatting the masterpack (one API call)", 72);
    const only = leaves[0];
    const fittedBase = fitForBrief({ masterpack: only.masterpack, text: only.text }, prompt);
    const result = await formatMasterpack({
      config,
      masterpack: fittedBase.masterpack,
      text: fittedBase.text,
      depth,
      targetLang,
      ...prompt,
    });
    onProgress?.("Laying out the document", 98);
    const notes = masterpackToNotes(fittedBase.masterpack, result.prose, prompt.format);
    const section = slidesSection(slides);
    if (section) notes.sections.push(section);
    if (result.languageMismatch) {
      notes.languageWarning = `The model answered in "${result.detectedLang}" instead of "${targetLang}" — some sentences may not be translated.`;
    }
    const reviewed = await applyReview(notes, {
      config,
      videoId: video.videoId,
      title: meta.title,
      targetLang,
      depth,
      enabled: options.deepReview !== false,
      format: prompt.format,
      onProgress,
    });
    return { notes: appendRevisionPart(reviewed, prompt.format), usedAi: true };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "The AI model failed.";
    return { notes: { ...appendRevisionPart(buildLocalNotes(), options.studyBrief?.outputFormat ?? options.outputFormat), warning: reason }, usedAi: false };
  }
}

/**
 * Probes the configured model (and its fallbacks) once. Returns the model that
 * actually answers, so the job never silently drops to device-only notes.
 */
export async function selectWorkingModel(cfg: LlmConfig): Promise<{ model: string; fallbacks: string[] } | null> {
  if (!isConfigured(cfg)) return null;
  const result = await probeModels(cfg);
  if (!result.ok) return null;
  return { model: result.model, fallbacks: result.fallbacks };
}
