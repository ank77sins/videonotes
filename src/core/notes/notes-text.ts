import type { NotesBlock, NotesDocument, NotesSection, NotesSubsection } from "../../lib/types";
import { formatTimestamp } from "../../lib/youtube/url";

/**
 * Lossless text form of a NotesDocument, used by the final AI review pass.
 *
 * The review pass needs to read and rewrite the whole document as plain text,
 * so this format must round-trip exactly: serialize -> (model edits) -> parse
 * gives back an equivalent NotesDocument without losing blocks or order.
 *
 * Format:
 *   # <title>
 *   <summary>
 *   ## <heading> [m:ss]
 *   <paragraph>
 *   - <bullet>
 *   1. <step>
 *   > ★ Exam tip: <tip>
 *   | h1 | h2 |
 *   | --- | --- |
 *   | a | b |
 *   ### <subheading>
 *   ...
 *   ## Key takeaways
 *   - <takeaway>
 */

const TIP_PREFIX = "> ★ Exam tip:";
const TAKEAWAY_HEADING = "Key takeaways";

export function examTipLine(text: string): string {
  return `${TIP_PREFIX} ${text.trim()}`;
}

function tableRow(cells: string[]): string {
  return `| ${cells.map((cell) => cell.replace(/\|/g, "/").trim()).join(" | ")} |`;
}

function blockToLines(block: NotesBlock): string[] {
  switch (block.type) {
    case "para":
      return block.text
        .split(/\n{2,}/)
        .map((part) => part.replace(/\s+/g, " ").trim())
        .filter(Boolean);
    case "bullets":
      return block.items.map((item) => `- ${item.replace(/\s+/g, " ").trim()}`);
    case "steps":
      return block.items.map((item, index) => `${index + 1}. ${item.replace(/\s+/g, " ").trim()}`);
    case "tip":
      return [examTipLine(block.text)];
    case "table":
      return [
        tableRow(block.headers),
        `| ${block.headers.map(() => "---").join(" | ")} |`,
        ...block.rows.map((row) => tableRow(row)),
      ];
    case "quiz":
      return block.items.flatMap((item, index) => [
        `${index + 1}. ${item.q}`,
        ...item.options.map((option) => `   - ${option}`),
        `   Answer: ${item.answer}`,
      ]);
    case "flashcards":
      return block.items.map((card) => `- Q: ${card.q} — A: ${card.a}`);
    default:
      return [];
  }
}

function headingLine(prefix: "##" | "###", heading: string, timestamp?: number): string {
  const ts = timestamp !== undefined ? ` [${formatTimestamp(timestamp)}]` : "";
  return `${prefix} ${heading}${ts}`;
}

export function notesToReviewText(notes: NotesDocument): string {
  const lines: string[] = [];
  lines.push(`# ${notes.title ?? "Study notes"}`.trim());
  if (notes.summary?.trim()) {
    lines.push("");
    lines.push(notes.summary.replace(/\s+/g, " ").trim());
  }

  for (const section of notes.sections) {
    if (/^key takeaways$/i.test(section.heading)) continue;
    // The question bank is not prose and must not be rewritten by the editor:
    // a wrong "fix" here would corrupt a question or its answer.
    if (section.part === "questions") continue;
    lines.push("");
    lines.push(headingLine("##", section.heading, section.timestamp));

    const blocks = section.blocks?.length
      ? section.blocks
      : section.bullets.length
        ? ([{ type: "bullets", items: section.bullets }] as NotesBlock[])
        : [];
    for (const block of blocks) {
      const blockLines = blockToLines(block);
      if (!blockLines.length) continue;
      lines.push("");
      lines.push(...blockLines);
    }

    for (const sub of section.subsections ?? []) {
      lines.push("");
      lines.push(headingLine("###", sub.heading));
      const subBlocks = sub.blocks.length
        ? sub.blocks
        : ([{ type: "bullets", items: [] }] as NotesBlock[]);
      for (const block of subBlocks) {
        const blockLines = blockToLines(block);
        if (!blockLines.length) continue;
        lines.push("");
        lines.push(...blockLines);
      }
    }
  }

  if (notes.keyTakeaways.length) {
    lines.push("");
    lines.push(`## ${TAKEAWAY_HEADING}`);
    lines.push("");
    lines.push(...notes.keyTakeaways.map((item) => `- ${item.replace(/\s+/g, " ").trim()}`));
  }

  return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trim()}\n`;
}

function parseTimestampTag(line: string): { text: string; timestamp?: number } {
  const match = /^(.*?)\s*\[(\d{1,2}(?::\d{2}){1,2})(?:\s*-\s*[^\]]+)?\]\s*$/.exec(line.trim());
  if (!match) return { text: line.trim() };
  const parts = match[2].split(":").map(Number);
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return { text: match[1].trim(), timestamp: seconds };
}

function isTableRow(line: string): boolean {
  return /^\s*\|.*\|\s*$/.test(line);
}

function isTableSeparator(line: string): boolean {
  return /^\s*\|(?:\s*:?-{2,}:?\s*\|)+\s*$/.test(line);
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

interface Draft {
  heading: string;
  timestamp?: number;
  blocks: NotesBlock[];
  subsections: NotesSubsection[];
}

function flushParagraph(buffer: string[], target: NotesBlock[]): void {
  if (!buffer.length) return;
  const text = buffer.join(" ").replace(/\s+/g, " ").trim();
  buffer.length = 0;
  if (text) target.push({ type: "para", text });
}

/**
 * Parses the review text back into a NotesDocument. The base document supplies
 * fields the text form does not carry (questions, excluded, warnings).
 */
export function reviewTextToNotes(text: string, base: NotesDocument): NotesDocument {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let title = base.title;
  let summary = "";
  const sections: Draft[] = [];
  const takeaways: string[] = [];

  let current: Draft | null = null;
  let currentSub: NotesSubsection | null = null;
  let paragraph: string[] = [];
  let inTakeaways = false;
  let tableBuffer: string[] = [];

  const target = (): NotesBlock[] => {
    if (currentSub) return currentSub.blocks;
    if (current) return current.blocks;
    return [];
  };

  const flushTable = () => {
    if (tableBuffer.length >= 2) {
      const headers = splitTableRow(tableBuffer[0]);
      const rows = tableBuffer.slice(2).map(splitTableRow).filter((row) => row.some(Boolean));
      if (headers.length && rows.length) {
        target().push({ type: "table", headers, rows });
      }
    } else if (tableBuffer.length === 1) {
      const cells = splitTableRow(tableBuffer[0]);
      if (cells.length) target().push({ type: "para", text: cells.join(" — ") });
    }
    tableBuffer = [];
  };

  for (const raw of lines) {
    const line = raw.trimEnd();
    const trimmed = line.trim();

    if (isTableRow(trimmed)) {
      flushParagraph(paragraph, target());
      tableBuffer.push(trimmed);
      continue;
    }
    if (tableBuffer.length) flushTable();

    if (!trimmed) {
      flushParagraph(paragraph, target());
      continue;
    }

    const h1 = /^#\s+(.+)$/.exec(trimmed);
    if (h1) {
      flushParagraph(paragraph, target());
      title = h1[1].trim();
      continue;
    }

    const h2 = /^##\s+(.+)$/.exec(trimmed);
    if (h2) {
      flushParagraph(paragraph, target());
      const parsed = parseTimestampTag(h2[1]);
      currentSub = null;
      if (/^key takeaways$/i.test(parsed.text)) {
        inTakeaways = true;
        current = null;
        continue;
      }
      inTakeaways = false;
      current = { heading: parsed.text, timestamp: parsed.timestamp, blocks: [], subsections: [] };
      sections.push(current);
      continue;
    }

    const h3 = /^###\s+(.+)$/.exec(trimmed);
    if (h3) {
      flushParagraph(paragraph, target());
      if (!current) {
        current = { heading: "Overview", blocks: [], subsections: [] };
        sections.push(current);
      }
      const parsed = parseTimestampTag(h3[1]);
      currentSub = { heading: parsed.text, blocks: [] };
      current.subsections.push(currentSub);
      continue;
    }

    const tip = /^>\s*★?\s*Exam tip:\s*(.+)$/i.exec(trimmed);
    if (tip) {
      flushParagraph(paragraph, target());
      target().push({ type: "tip", text: tip[1].trim() });
      continue;
    }

    if (inTakeaways) {
      const bullet = /^[-*]\s+(.+)$/.exec(trimmed);
      if (bullet) {
        takeaways.push(bullet[1].trim());
        continue;
      }
    }

    const step = /^\d+[.)]\s+(.+)$/.exec(trimmed);
    if (step) {
      flushParagraph(paragraph, target());
      const blocks = target();
      const last = blocks[blocks.length - 1];
      if (last && last.type === "steps") last.items.push(step[1].trim());
      else blocks.push({ type: "steps", items: [step[1].trim()] });
      continue;
    }

    const bullet = /^[-*]\s+(.+)$/.exec(trimmed);
    if (bullet) {
      flushParagraph(paragraph, target());
      const blocks = target();
      const last = blocks[blocks.length - 1];
      if (last && last.type === "bullets") last.items.push(bullet[1].trim());
      else blocks.push({ type: "bullets", items: [bullet[1].trim()] });
      continue;
    }

    if (!current && !inTakeaways) {
      summary = summary ? `${summary} ${trimmed}` : trimmed;
      continue;
    }

    paragraph.push(trimmed);
  }
  flushTable();
  flushParagraph(paragraph, target());

  const notesSections: NotesSection[] = sections.map((section) => {
    const bulletsBlock = section.blocks.find(
      (block): block is Extract<NotesBlock, { type: "bullets" }> => block.type === "bullets",
    );
    return {
      heading: section.heading,
      timestamp: section.timestamp,
      bullets: bulletsBlock?.items ?? [],
      blocks: section.blocks,
      subsections: section.subsections.length ? section.subsections : undefined,
    };
  });

  return {
    ...base,
    title,
    summary: summary || base.summary,
    sections: notesSections.length ? notesSections : base.sections,
    keyTakeaways: takeaways.length ? takeaways : base.keyTakeaways,
  };
}
