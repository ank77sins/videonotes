import { complete, isConfigured } from "../llm";
import { extractiveKeyPoints } from "../llm/extractive";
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
  cloud: { brief: 3000, standard: 6000, detailed: 8000 },
  local: { brief: 1800, standard: 2400, detailed: 3000 },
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

const SYSTEM_PROMPT = [
  "ROLE: You are a Transcript-to-Document Structurer. You receive a LOCALLY CLEANED DIGEST of a YouTube video: fluff, filler, duplicates and sponsor reads have already been removed on the user's device, and the material has been grouped into topics with key sentences, keywords and extracted facts.",
  "Your only job is the final polish: rebuild this digest into one coherent, well-structured, PDF-ready document in the requested JSON schema.",
  "ABSOLUTE RULES (never violate):",
  "1. ZERO INFORMATION LOSS. Every fact, number, statistic, name, date, tool, link, code snippet, formula, step, example, warning and caveat in the digest must appear in the output.",
  "2. COMPRESS LANGUAGE, NOT CONTENT. Write clean, tight prose. Never merge two distinct ideas into one vague sentence.",
  "3. NEVER INVENT. Do not add outside knowledge, opinions, examples or improvements. If something is unclear, keep the content but mark it inline as [unclear: best-guess wording].",
  "4. NEVER EVALUATE. Do not praise, critique or comment on the video or the speaker.",
  "5. PRESERVE STRUCTURE OF ARGUMENTS. If the speaker says '3 reasons', output exactly 3. If step order matters, keep the order.",
  "6. DO NOT DROP examples, analogies, caveats, exceptions, warnings, definitions, or asides that carry real information.",
  "7. Present the speaker's unverified claims as claims, e.g. 'The speaker argues that ...'.",
  "8. Use the digest's topic order as the backbone. Merge overlapping topics, but keep every distinct idea.",
  "PROCESS: read the digest topics in order, decide a heading hierarchy, rebuild each section from its points and facts, then verify every fact is placed before answering.",
  "HEADINGS: descriptive of the content, never 'Part 1' or 'Section 2'. The title is a short descriptive H1, not the raw video title.",
  "BLOCK TYPES: use para for explanation (max ~4 lines), bullets for lists and parallel items (max ~2 lines each), steps for ordered procedures, table for comparisons or multi-attribute data.",
  "Bold only key terms and labels, using **double asterisks** inside text. No emojis, no HTML, no LaTeX, no decorative separators.",
  "SELF-CHECK before answering: every number, name and link present; every example and caveat retained; nothing invented; headings describe content; a reader who never watched the video can fully understand it.",
].join(" ");

const SCHEMA_HINT = [
  "Respond with STRICT JSON only, no prose and no code fences, matching exactly:",
  '{"title": string, "overview": string, "keyTakeaways": string[],',
  '"sections": [{"heading": string, "timestamp": number|null,',
  '"blocks": [{"type":"para","text":string} | {"type":"bullets","items":string[]} | {"type":"steps","items":string[]} | {"type":"table","headers":string[],"rows":string[][]}],',
  '"subsections": [{"heading": string, "blocks": [...]}]}],',
  '"questions": [{"q": string, "a": string}], "excluded": string[]}',
  "overview is 2-4 sentences. keyTakeaways has at most 5 bullets, each a fact from the digest. timestamp is total seconds or null. questions only for study-guide or qa styles, otherwise [].",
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
  return [
    SYSTEM_PROMPT,
    `Write in ${options.language}. Target reader: ${options.audience}. Tone: ${options.tone}.`,
    styleInstruction(options.style),
    depthInstruction(options.depth),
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
    "",
    "Locally cleaned digest:",
    digest,
    extra,
  ].join("\n");

  const raw = await withRetry(
    () =>
      complete(
        cfg,
        [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        { temperature: 0.2, maxTokens },
      ),
    3,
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
    const fallback = extractiveKeyPoints(
      compressed.topics.map((t) => t.points.join(" ")).join(" "),
      6,
    );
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

export async function buildNotes(
  segments: TranscriptSegment[],
  meta: VideoMeta,
  options: PdfOptions,
  slides: SlideItem[],
  cfg: LlmConfig,
  onProgress?: (step: string, pct: number) => void,
): Promise<{ notes: NotesDocument; usedAi: boolean }> {
  onProgress?.("Cleaning transcript on this device", 4);

  let compressed: CompressedTranscript;
  try {
    compressed = compressTranscript(segments, { fidelity: options.fidelity });
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Local cleaning failed.";
    return { notes: { ...notesFromCompressed({ topics: [], takeaways: [], facts: [], stats: {
      segments: segments.length, originalChars: 0, cleanChars: 0, digestChars: 0,
      sentences: 0, removedFiller: 0, removedDuplicates: 0, removedSponsor: 0, topics: 0, ms: 0,
    } }, meta, options, slides), warning: reason }, usedAi: false };
  }

  const pct = compressed.stats.originalChars
    ? Math.round((compressed.stats.digestChars / compressed.stats.originalChars) * 100)
    : 100;
  onProgress?.(
    `Cleaned ${compressed.stats.originalChars.toLocaleString()} chars into a ${compressed.stats.digestChars.toLocaleString()}-char digest (${pct}%)`,
    30,
  );

  if (!isConfigured(cfg)) {
    onProgress?.("Building notes from the local digest", 100);
    return { notes: notesFromCompressed(compressed, meta, options, slides), usedAi: false };
  }

  const cloud = isCloud(cfg);
  const digestFidelity = cloud || options.fidelity !== "max" ? options.fidelity : "balanced";
  const digest = renderDigest(compressed, digestFidelity);
  const passes = splitDigest(digest, cloud ? CLOUD_PASS_CHARS : LOCAL_PASS_CHARS);
  const maxTokens = FINAL_TOKENS[cloud ? "cloud" : "local"][options.depth];
  const slideBlock = slidesPromptBlock(slides);

  try {
    const partials: NotesDocument[] = [];
    for (let i = 0; i < passes.length; i++) {
      onProgress?.(
        passes.length > 1 ? `Writing document (part ${i + 1} of ${passes.length})` : "Writing document",
        30 + Math.round(((i + 1) / passes.length) * 65),
      );
      const extra = i === passes.length - 1 ? slideBlock : "";
      const partial = await callMaster(passes[i], meta, options, cfg, maxTokens, {
        index: i,
        total: passes.length,
      }, extra);
      partials.push(partial);
    }

    onProgress?.("Finalising document", 98);
    return { notes: mergePartials(partials), usedAi: true };
  } catch (err) {
    onProgress?.("Falling back to the local digest", 100);
    const reason = err instanceof Error ? err.message : "The AI model failed.";
    return { notes: { ...notesFromCompressed(compressed, meta, options, slides), warning: reason }, usedAi: false };
  }
}
