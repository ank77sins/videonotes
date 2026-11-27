import { complete, isConfigured } from "../llm";
import { extractiveKeyPoints, extractiveSummary } from "../llm/extractive";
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

interface Tuning {
  chunkChars: number;
  maxChunks: number;
  callChars: number;
  singlePassChars: number;
  concurrency: number;
  chunkTokens: number;
  finalTokens: Record<PdfOptions["depth"], number>;
}

const CLOUD_TUNING: Tuning = {
  chunkChars: 9000,
  maxChunks: 40,
  callChars: 24000,
  singlePassChars: 45000,
  concurrency: 6,
  chunkTokens: 1200,
  finalTokens: { brief: 3500, standard: 6000, detailed: 8000 },
};

const LOCAL_TUNING: Tuning = {
  chunkChars: 6000,
  maxChunks: 10,
  callChars: 12000,
  singlePassChars: 18000,
  concurrency: 2,
  chunkTokens: 700,
  finalTokens: { brief: 1800, standard: 2400, detailed: 3000 },
};

const MAX_FINAL_BODY_CHARS = 90000;

function isCloud(cfg: LlmConfig): boolean {
  return cfg.provider !== "ollama" && cfg.provider !== "none";
}

function tuningFor(cfg: LlmConfig): Tuning {
  return isCloud(cfg) ? CLOUD_TUNING : LOCAL_TUNING;
}

interface Chunk {
  text: string;
  start: number;
}

function buildChunks(segments: TranscriptSegment[], size: number): Chunk[] {
  const chunks: Chunk[] = [];
  let buf = "";
  let start = segments[0]?.start ?? 0;

  for (const seg of segments) {
    if (buf.length === 0) start = seg.start;
    buf += `[${formatTimestamp(seg.start)}] ${seg.text}\n`;
    if (buf.length >= size) {
      chunks.push({ text: buf.trim(), start });
      buf = "";
    }
  }
  if (buf.trim()) chunks.push({ text: buf.trim(), start });
  return chunks;
}

interface PackResult {
  chunks: Chunk[];
  truncated: boolean;
}

function packChunks(chunks: Chunk[], tuning: Tuning): PackResult {
  const total = chunks.reduce((sum, c) => sum + c.text.length, 0);
  const perChunk = Math.min(
    tuning.callChars,
    Math.max(tuning.chunkChars, Math.ceil(total / tuning.maxChunks)),
  );

  const groups: Chunk[] = [];
  let buf = "";
  let start = chunks[0]?.start ?? 0;
  for (const chunk of chunks) {
    if (!buf.length) start = chunk.start;
    if (buf.length && buf.length + chunk.text.length > perChunk) {
      groups.push({ text: buf.trim(), start });
      buf = chunk.text;
      start = chunk.start;
      continue;
    }
    buf += `${buf ? "\n" : ""}${chunk.text}`;
  }
  if (buf.trim()) groups.push({ text: buf.trim(), start });

  if (groups.length <= tuning.maxChunks) return { chunks: groups, truncated: false };

  const sampled: Chunk[] = [];
  const step = groups.length / tuning.maxChunks;
  for (let i = 0; i < tuning.maxChunks; i++) {
    const index = Math.min(groups.length - 1, Math.floor(i * step));
    sampled.push(groups[index]);
  }
  return { chunks: sampled, truncated: true };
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

function styleInstruction(style: PdfOptions["style"]): string {
  switch (style) {
    case "outline":
      return "Emphasis: a hierarchical outline. Prefer short bullet blocks over paragraphs; nest detail under subsections.";
    case "study-guide":
      return "Emphasis: a study guide. Explain key concepts, keep definitions, and add review questions with answers.";
    case "qa":
      return "Emphasis: a Q&A document. Organise sections as questions with thorough answers, and fill the questions array.";
    default:
      return "Emphasis: detailed lecture notes. Explanatory paragraphs plus bullets, steps and tables.";
  }
}

function depthInstruction(depth: PdfOptions["depth"]): string {
  switch (depth) {
    case "brief":
      return "Length: brief. 3-6 sections. Keep every fact but compress wording hard.";
    case "detailed":
      return "Length: thorough. 6-12 sections, keep examples, numbers and caveats in full.";
    default:
      return "Length: balanced. 4-9 sections.";
  }
}

const CHUNK_SYSTEM = [
  "You are a Transcript-to-Document Structurer working on ONE slice of a YouTube transcript.",
  "Rebuild this slice as a dense, factual outline in Markdown.",
  "ZERO INFORMATION LOSS: keep every fact, number, statistic, name, date, tool, link, code snippet, formula, step, example, analogy, warning, caveat and definition.",
  "Compress language only: drop filler (um, you know, basically), false starts and repeated sentences. Never invent anything.",
  "Mark garbled ASR as [unclear: best-guess wording]. Skip sponsor reads and subscribe requests.",
  "Use '## ' for topic headings that describe the content (never 'Part 1'), '- ' for bullets, and numbered lists for ordered steps.",
  "Output Markdown only. No preamble, no commentary.",
].join(" ");

const SYSTEM_PROMPT = [
  "ROLE: You are a Transcript-to-Document Structurer. You convert raw YouTube video transcripts into clean, section-wise, PDF-ready documents.",
  "ABSOLUTE RULES (never violate):",
  "1. ZERO INFORMATION LOSS. Every fact, number, statistic, name, date, tool, link, code snippet, formula, step, example, warning and caveat in the transcript must appear in the output.",
  "2. COMPRESS LANGUAGE, NOT CONTENT. Remove filler (um, you know, so basically), false starts, repeated sentences and verbal padding. Never merge two distinct ideas into one vague sentence.",
  "3. NEVER INVENT. Do not add outside knowledge, opinions, examples or improvements. If the transcript is unclear or garbled, keep the content but mark it inline as [unclear: best-guess wording].",
  "4. NEVER EVALUATE. Do not praise, critique or comment on the video or the speaker.",
  "5. PRESERVE STRUCTURE OF ARGUMENTS. If the speaker says '3 reasons', output exactly 3. If step order matters, keep the order.",
  "6. DO NOT DROP examples, analogies (tighten but keep), caveats, exceptions, warnings, definitions, or asides that carry real information.",
  "7. EXCLUDE sponsor reads, channel promos and subscribe requests; list what you excluded in the excluded array.",
  "8. Present the speaker's unverified claims as claims, e.g. 'The speaker argues that ...'.",
  "PROCESS: CLEAN the text, SEGMENT it by topic shifts (not by time), OUTLINE a heading hierarchy so every idea has a home, REBUILD each section, then VERIFY before answering.",
  "HEADINGS: descriptive of the content, never 'Part 1' or 'Section 2'. The title is a short descriptive H1, not the raw video title.",
  "BLOCK TYPES: use para for explanation (max ~4 lines), bullets for lists and parallel items (max ~2 lines each), steps for ordered procedures, table for comparisons or multi-attribute data.",
  "Bold only key terms and labels, using **double asterisks** inside text. No emojis, no HTML, no LaTeX, no decorative separators.",
  "SELF-CHECK before answering: every number, name and link present; every example and caveat retained; nothing invented; headings describe content; no paragraph or bullet over the length limit; a reader who never watched the video can fully understand it.",
].join(" ");

const SCHEMA_HINT = [
  "Respond with STRICT JSON only, no prose and no code fences, matching exactly:",
  '{"title": string, "overview": string, "keyTakeaways": string[],',
  '"sections": [{"heading": string, "timestamp": number|null,',
  '"blocks": [{"type":"para","text":string} | {"type":"bullets","items":string[]} | {"type":"steps","items":string[]} | {"type":"table","headers":string[],"rows":string[][]}],',
  '"subsections": [{"heading": string, "blocks": [...]}]}],',
  '"questions": [{"q": string, "a": string}], "excluded": string[]}',
  "overview is 2-4 sentences. keyTakeaways has at most 5 bullets, each a fact from the transcript. timestamp is total seconds or null. questions only for study-guide or qa styles, otherwise [].",
].join(" ");

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function withRetry<T>(fn: () => Promise<T>, attempts = 3): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) await sleep(800 * (i + 1));
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Request failed.");
}

async function mapChunks(
  chunks: Chunk[],
  cfg: LlmConfig,
  tuning: Tuning,
  onProgress?: (done: number, total: number) => void,
): Promise<string[]> {
  const out: string[] = new Array(chunks.length).fill("");
  let done = 0;

  const summarizeChunk = async (index: number): Promise<void> => {
    const chunk = chunks[index];
    try {
      out[index] = await withRetry(() =>
        complete(
          cfg,
          [
            { role: "system", content: CHUNK_SYSTEM },
            { role: "user", content: chunk.text },
          ],
          { temperature: 0.1, maxTokens: tuning.chunkTokens },
        ),
      );
    } catch {
      out[index] = `(the part starting ${formatTimestamp(chunk.start)} could not be processed)`;
    }
    done++;
    onProgress?.(done, chunks.length);
  };

  let next = 0;
  const worker = async () => {
    while (next < chunks.length) {
      const index = next++;
      await summarizeChunk(index);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(tuning.concurrency, chunks.length) }, () => worker()),
  );
  return out;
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

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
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

async function synthesize(
  chunkNotes: string[],
  meta: VideoMeta,
  options: PdfOptions,
  slides: SlideItem[],
  cfg: LlmConfig,
  tuning: Tuning,
): Promise<NotesDocument> {
  const joined = chunkNotes.filter(Boolean).join("\n\n");
  const bodies = [joined.slice(0, MAX_FINAL_BODY_CHARS)];
  if (joined.length > MAX_FINAL_BODY_CHARS) {
    bodies.push(joined.slice(0, Math.floor(MAX_FINAL_BODY_CHARS * 0.6)));
  }

  const system = [
    SYSTEM_PROMPT,
    `Write in ${options.language}. Target reader: ${options.audience}. Tone: ${options.tone}.`,
    styleInstruction(options.style),
    depthInstruction(options.depth),
    options.includeTimestamps
      ? "Set each section's timestamp field to the moment that section starts."
      : "Set every section timestamp to null and do not write timestamps inside the text.",
    SCHEMA_HINT,
  ].join(" ");

  let lastError: unknown;
  for (const body of bodies) {
    const user = [
      `Video: "${meta.title}" by ${meta.channel}.`,
      "The transcript was processed in order. Rebuild it into one coherent, de-duplicated document: merge overlapping sections, keep the original order of ideas, and state repeated information once in the most logical place.",
      "",
      "Source material:",
      body,
      slidesPromptBlock(slides),
    ].join("\n");

    try {
      const raw = await withRetry(
        () =>
          complete(
            cfg,
            [
              { role: "system", content: system },
              { role: "user", content: user },
            ],
            { temperature: 0.2, maxTokens: tuning.finalTokens[options.depth] },
          ),
        2,
      );
      const parsed = safeJson<Record<string, unknown>>(raw);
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
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("The AI model failed.");
}

const STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "this", "you", "your", "are", "was", "but", "not", "have",
  "has", "had", "they", "them", "there", "then", "than", "what", "when", "where", "which", "who",
  "how", "why", "will", "would", "can", "could", "should", "about", "into", "from", "just", "like",
  "get", "got", "one", "two", "also", "because", "really", "very", "much", "some", "more", "most",
  "other", "only", "out", "now", "here", "its", "our", "his", "her", "she", "him", "were", "been",
  "being", "does", "did", "doing", "all", "any", "each", "such", "these", "those",
]);

function labelFromText(text: string, fallback: string): string {
  const counts = new Map<string, number>();
  for (const word of text.toLowerCase().match(/[a-z][a-z'-]{3,}/g) ?? []) {
    if (STOPWORDS.has(word)) continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const top = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([word]) => word.charAt(0).toUpperCase() + word.slice(1));
  return top.length ? top.join(", ") : fallback;
}

function extractiveNotes(
  segments: TranscriptSegment[],
  meta: VideoMeta,
  options: PdfOptions,
  slides: SlideItem[],
): NotesDocument {
  const fullText = segments.map((s) => s.text).join(" ");
  const bucketSeconds = 300;
  const total = segments.length ? segments[segments.length - 1].start : 0;
  const sections: NotesSection[] = [];

  for (let start = 0; start <= total; start += bucketSeconds) {
    const inBucket = segments.filter((s) => s.start >= start && s.start < start + bucketSeconds);
    if (!inBucket.length) continue;
    const text = inBucket.map((s) => s.text).join(" ");
    const bullets = extractiveKeyPoints(text, 6);
    if (!bullets.length) continue;
    sections.push({
      heading: labelFromText(text, `From ${formatTimestamp(start)}`),
      timestamp: start,
      bullets,
      blocks: [{ type: "bullets", items: bullets }],
    });
  }

  const seenHeadings = new Set<string>();
  for (const section of sections) {
    let heading = section.heading;
    if (seenHeadings.has(heading)) heading = `${heading} (${formatTimestamp(section.timestamp ?? 0)})`;
    seenHeadings.add(heading);
    section.heading = heading;
  }

  const described = slides.filter((s) => s.caption || s.ocrText);
  if (described.length) {
    const items = described.map((s) => {
      const label = `[${formatTimestamp(s.timestamp)}]`;
      const content = s.caption || s.ocrText;
      return `${label} ${content}`;
    });
    sections.push({
      heading: "Slides & visuals",
      bullets: items,
      blocks: [{ type: "bullets", items }],
    });
  }

  const norm = (t: string) => t.toLowerCase().replace(/\W+/g, " ").trim();
  const dedupeWithin = (items: string[]) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of items) {
      const key = norm(item);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  };

  const summary =
    extractiveSummary(fullText, options.depth === "brief" ? 4 : 7) || `Notes for ${meta.title}.`;
  const keyTakeaways = dedupeWithin(extractiveKeyPoints(fullText, 5));
  const dedupedSections = sections
    .map((section) => {
      const bullets = dedupeWithin(section.bullets);
      const kept = bullets.length ? bullets : section.bullets.slice(0, 1);
      return { ...section, bullets: kept, blocks: [{ type: "bullets" as const, items: kept }] };
    })
    .filter((section) => section.bullets.length > 0);

  if (!dedupedSections.length) {
    const fallback = dedupeWithin(extractiveKeyPoints(fullText, 6));
    if (fallback.length) {
      dedupedSections.push({
        heading: "Overview",
        bullets: fallback,
        blocks: [{ type: "bullets", items: fallback }],
      });
    }
  }

  const questions =
    options.style === "qa"
      ? extractiveKeyPoints(fullText, 6).map((point, i) => ({
          q: `Key point ${i + 1}: what is the main idea?`,
          a: point,
        }))
      : [];

  return {
    summary,
    keyTakeaways,
    sections: dedupedSections,
    questions,
  };
}

export async function buildNotes(
  segments: TranscriptSegment[],
  meta: VideoMeta,
  options: PdfOptions,
  slides: SlideItem[],
  cfg: LlmConfig,
  onProgress?: (step: string, pct: number) => void,
): Promise<{ notes: NotesDocument; usedAi: boolean }> {
  const fallback = () => extractiveNotes(segments, meta, options, slides);

  if (!isConfigured(cfg)) {
    onProgress?.("Summarizing transcript (basic mode)", 100);
    return { notes: fallback(), usedAi: false };
  }

  const tuning = tuningFor(cfg);
  const totalChars = segments.reduce((sum, s) => sum + s.text.length, 0);

  try {
    if (totalChars <= tuning.singlePassChars) {
      onProgress?.("Writing notes", 10);
      const single = buildChunks(segments, tuning.singlePassChars)
        .map((c) => c.text)
        .join("\n")
        .slice(0, MAX_FINAL_BODY_CHARS);
      const notes = await synthesize([single], meta, options, slides, cfg, tuning);
      onProgress?.("Writing notes", 100);
      return { notes, usedAi: true };
    }

    const rawChunks = buildChunks(segments, tuning.chunkChars);
    const { chunks } = packChunks(rawChunks, tuning);

    onProgress?.(`Reading ${chunks.length} transcript sections`, 0);
    const chunkNotes = await mapChunks(chunks, cfg, tuning, (done, total) =>
      onProgress?.(`Reading ${total} transcript sections`, Math.round((done / total) * 100)),
    );

    const usable = chunkNotes.filter((note) => note && !note.startsWith("(the part")).length;
    if (!usable) throw new Error("Every transcript section failed to process.");

    onProgress?.("Assembling final document", 50);
    const notes = await synthesize(chunkNotes, meta, options, slides, cfg, tuning);
    onProgress?.("Assembling final document", 100);
    return { notes, usedAi: true };
  } catch (err) {
    onProgress?.("Falling back to basic notes", 100);
    const reason = err instanceof Error ? err.message : "The AI model failed.";
    return { notes: { ...fallback(), warning: reason }, usedAi: false };
  }
}
