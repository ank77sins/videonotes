import PDFDocument from "pdfkit";
import fs from "node:fs";
import sharp from "sharp";
import type {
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
import { registerFonts, type RegisteredFonts } from "./fonts";
import { writeText } from "./text";

const COLORS = {
  ink: "#0b1220",
  body: "#1f2937",
  muted: "#5b6b82",
  faint: "#93a2b8",
  accent: "#4f46e5",
  accentDeep: "#3730a3",
  accentSoft: "#eef2ff",
  teal: "#0d9488",
  tealSoft: "#ecfdf5",
  amber: "#b45309",
  amberSoft: "#fffbeb",
  amberBorder: "#f59e0b",
  rule: "#e2e8f0",
  panel: "#f8fafc",
  white: "#ffffff",
};

const PAGE = { size: "A4" as const, margin: 56 };
const CONTENT_WIDTH = 595.28 - PAGE.margin * 2;
const BODY_SIZE = 10.5;
const BODY_LEADING = 3.4;
const TOC_PER_PAGE = 24;

export interface RenderInput {
  notes: NotesDocument;
  meta: VideoMeta;
  options: PdfOptions;
  slides: SlideItem[];
  transcript: TranscriptSegment[];
  usedAi: boolean;
  outPath: string;
}

function pageBottom(doc: PDFKit.PDFDocument): number {
  return doc.page.height - PAGE.margin;
}

function ensureSpace(doc: PDFKit.PDFDocument, needed: number): void {
  if (doc.y + needed > pageBottom(doc)) doc.addPage();
}

function stripBold(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, "$1").replace(/\*\*/g, "");
}

function hasNonLatin(text: string): boolean {
  return /[^\u0000-\u024F\u2010-\u2027]/.test(text);
}

interface RichOptions {
  x?: number;
  y?: number;
  width: number;
  size?: number;
  bold?: boolean;
  color?: string;
  lineGap?: number;
  align?: "left" | "center" | "right" | "justify";
}

function writeRich(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  text: string,
  opts: RichOptions,
): void {
  const clean = text.trim();
  if (!clean) return;

  if (!clean.includes("**") || hasNonLatin(clean)) {
    writeText(doc, fonts, stripBold(clean), opts);
    return;
  }

  const parts = clean.split("**");
  const lastNonEmpty = parts.reduce((acc, part, i) => (part ? i : acc), 0);
  const size = opts.size ?? BODY_SIZE;
  let first = true;

  parts.forEach((part, index) => {
    if (!part) return;
    const bold = index % 2 === 1 || Boolean(opts.bold);
    doc.font(bold ? fonts.bodyBold : fonts.body).fontSize(size);
    if (opts.color) doc.fillColor(opts.color);
    const options: PDFKit.Mixins.TextOptions = {
      width: opts.width,
      lineGap: opts.lineGap ?? BODY_LEADING,
      align: opts.align ?? "left",
      continued: index !== lastNonEmpty,
    };
    if (first) {
      doc.text(part, opts.x ?? doc.x, opts.y ?? doc.y, options);
      first = false;
    } else {
      doc.text(part, options);
    }
  });
}

function rule(doc: PDFKit.PDFDocument, y: number, color = COLORS.rule, width = CONTENT_WIDTH): void {
  doc
    .strokeColor(color)
    .lineWidth(0.8)
    .moveTo(PAGE.margin, y)
    .lineTo(PAGE.margin + width, y)
    .stroke();
}

/* ---------------------------------------------------------------- cover --- */

function cover(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, input: RenderInput): void {
  const { meta, options, notes } = input;
  const w = doc.page.width;
  const h = doc.page.height;
  const title = options.coverTitle?.trim() || notes.title || meta.title;

  doc.rect(0, 0, w, h).fill(COLORS.white);

  // Layered accent band: indigo base with a teal ribbon and a soft fade strip.
  doc.rect(0, 0, w, 176).fill(COLORS.accentDeep);
  doc.rect(0, 176, w, 6).fill(COLORS.teal);
  doc.rect(0, 176, w * 0.42, 6).fill(COLORS.amberBorder);

  writeText(doc, fonts, "STUDY NOTES", {
    x: PAGE.margin,
    y: 44,
    width: CONTENT_WIDTH,
    size: 9,
    bold: true,
    color: "#c7d2fe",
  });

  writeText(doc, fonts, title, {
    x: PAGE.margin,
    y: 68,
    width: CONTENT_WIDTH,
    size: 27,
    bold: true,
    color: COLORS.white,
    lineGap: 5,
  });

  writeText(doc, fonts, `${meta.channel}  ·  ${formatTimestamp(meta.durationSeconds ?? 0)}`, {
    x: PAGE.margin,
    y: 150,
    width: CONTENT_WIDTH,
    size: 10,
    color: "#c7d2fe",
  });

  let y = 214;

  // Metadata chips: Subject / Level / Language.
  const chips: string[] = [];
  if (options.subject?.trim()) chips.push(options.subject.trim());
  if (options.level?.trim()) chips.push(options.level.trim());
  if (options.language?.trim()) chips.push(options.language.trim());

  let chipX = PAGE.margin;
  const chipH = 22;
  for (const label of chips) {
    doc.font(fonts.bodyBold).fontSize(8.5);
    const chipW = doc.widthOfString(label.toUpperCase()) + 22;
    if (chipX + chipW > PAGE.margin + CONTENT_WIDTH) break;
    doc.save();
    doc.roundedRect(chipX, y, chipW, chipH, 11).fill(COLORS.accentSoft);
    doc.restore();
    writeText(doc, fonts, label.toUpperCase(), {
      x: chipX + 11,
      y: y + 6,
      width: chipW - 18,
      size: 8,
      bold: true,
      color: COLORS.accentDeep,
    });
    chipX += chipW + 8;
  }
  y += chipH + 26;

  const facts: [string, string][] = [];
  if (meta.durationSeconds) facts.push(["Duration", formatTimestamp(meta.durationSeconds)]);
  if (notes.sections.length) facts.push(["Sections", String(notes.sections.length)]);
  if (options.audience?.trim() && !/^SUBJECT:/i.test(options.audience)) {
    facts.push(["Audience", options.audience]);
  }
  facts.push(["Language", options.language]);
  facts.push([
    "Source",
    input.usedAi
      ? notes.webVerified
        ? "AI-structured, web-verified & reviewed"
        : notes.reviewed
          ? "AI-structured, reviewed & fact-checked"
          : "AI-structured from the transcript"
      : "Offline extractive",
  ]);

  // Summary panel.
  const panelHeight = facts.length * 22 + 26;
  doc.save();
  doc.roundedRect(PAGE.margin, y, CONTENT_WIDTH, panelHeight, 10).fill(COLORS.panel);
  doc.restore();
  doc.rect(PAGE.margin, y + 12, 4, panelHeight - 24).fill(COLORS.teal);

  y += 15;
  for (const [label, value] of facts) {
    writeText(doc, fonts, label.toUpperCase(), {
      x: PAGE.margin + 18,
      y,
      width: 110,
      size: 8,
      bold: true,
      color: COLORS.faint,
    });
    writeText(doc, fonts, value, {
      x: PAGE.margin + 132,
      y: y - 2,
      width: CONTENT_WIDTH - 148,
      size: 10,
      color: COLORS.body,
    });
    y += 22;
  }

  if (notes.reviewed) {
    y += 8;
    const label = notes.webVerified ? "✓ WEB-VERIFIED" : "✓ REVIEWED & CHECKED";
    doc.save();
    doc.roundedRect(PAGE.margin, y, 132, 24, 12).fill(COLORS.tealSoft);
    doc.restore();
    writeText(doc, fonts, label, {
      x: PAGE.margin + 12,
      y: y + 7,
      width: 120,
      size: 8,
      bold: true,
      color: COLORS.teal,
    });
  }

  if (options.author?.trim()) {
    writeText(doc, fonts, `Prepared by ${options.author}`, {
      x: PAGE.margin,
      y: h - 150,
      width: CONTENT_WIDTH,
      size: 10,
      color: COLORS.muted,
    });
  }
  writeText(doc, fonts, meta.url, {
    x: PAGE.margin,
    y: h - 118,
    width: CONTENT_WIDTH,
    size: 8.5,
    color: COLORS.faint,
  });
  writeText(doc, fonts, "Generated with VideoNotes", {
    x: PAGE.margin,
    y: h - 92,
    width: CONTENT_WIDTH,
    size: 8.5,
    color: COLORS.faint,
  });

  if (input.notes.warning) {
    writeText(
      doc,
      fonts,
      `Note: AI structuring was unavailable (${input.notes.warning.slice(0, 120)}). This document was built offline from the raw transcript.`,
      {
        x: PAGE.margin,
        y: h - 62,
        width: CONTENT_WIDTH,
        size: 8,
        color: COLORS.faint,
        lineGap: 2,
      },
    );
  } else if (input.notes.reviewWarning) {
    writeText(doc, fonts, `Note: ${input.notes.reviewWarning.slice(0, 160)}`, {
      x: PAGE.margin,
      y: h - 62,
      width: CONTENT_WIDTH,
      size: 8,
      color: COLORS.amber,
      lineGap: 2,
    });
  } else if (input.notes.languageWarning) {
    writeText(doc, fonts, `Note: ${input.notes.languageWarning.slice(0, 160)}`, {
      x: PAGE.margin,
      y: h - 62,
      width: CONTENT_WIDTH,
      size: 8,
      color: COLORS.faint,
      lineGap: 2,
    });
  }
}

/* ------------------------------------------------------------- contents --- */

const PART_META: Record<
  "questions" | "notes" | "revision",
  { kicker: string; title: string; tocLabel: string }
> = {
  questions: {
    kicker: "Part 1",
    title: "Question Bank — every question the teacher asked",
    tocLabel: "Part 1 — Question Bank",
  },
  notes: {
    kicker: "Part 2",
    title: "Video Notes — what was taught, in order",
    tocLabel: "Part 2 — Video Notes",
  },
  revision: {
    kicker: "Part 3",
    title: "Topic-wise Revision Cheatsheet",
    tocLabel: "Part 3 — Topic-wise Revision",
  },
};

function partDivider(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  kicker: string,
  title: string,
): void {
  doc.addPage();
  const top = PAGE.margin;
  doc.save();
  doc.roundedRect(PAGE.margin, top, CONTENT_WIDTH, 104, 10).fill(COLORS.accentSoft);
  doc.rect(PAGE.margin, top, 5, 104).fill(COLORS.accent);
  doc.restore();
  writeText(doc, fonts, kicker.toUpperCase(), {
    x: PAGE.margin + 26,
    y: top + 24,
    width: CONTENT_WIDTH - 52,
    size: 9,
    bold: true,
    color: COLORS.accent,
  });
  writeText(doc, fonts, title, {
    x: PAGE.margin + 26,
    y: top + 44,
    width: CONTENT_WIDTH - 52,
    size: 17,
    bold: true,
    color: COLORS.ink,
    lineGap: 3,
  });
  doc.y = top + 132;
}

function drawContents(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  sections: NotesSection[],
  pageOf: number[],
  tocPageIndexes: number[],
  includeTimestamps: boolean,
): void {
  type Row = { kind: "part"; label: string } | { kind: "section"; index: number };
  const rows: Row[] = [];
  let lastPart: "questions" | "notes" | "revision" | null = null;
  sections.forEach((section, index) => {
    const part = section.part ?? "notes";
    if (part !== lastPart) {
      rows.push({ kind: "part", label: PART_META[part].tocLabel });
      lastPart = part;
    }
    rows.push({ kind: "section", index });
  });

  let line = 0;
  for (const row of rows) {
    const slot = Math.floor(line / TOC_PER_PAGE);
    const lineOnPage = line % TOC_PER_PAGE;
    const pageIndex = tocPageIndexes[Math.min(slot, tocPageIndexes.length - 1)];
    line++;
    if (pageIndex === undefined) continue;

    doc.switchToPage(pageIndex);
    if (lineOnPage === 0) {
      doc.y = PAGE.margin;
      writeText(doc, fonts, "Contents", {
        x: PAGE.margin,
        y: PAGE.margin,
        width: CONTENT_WIDTH,
        size: 18,
        bold: true,
        color: COLORS.ink,
      });
      doc.y = PAGE.margin + 30;
      rule(doc, doc.y);
      doc.y += 16;
    }

    if (row.kind === "part") {
      const y = doc.y + 4;
      writeText(doc, fonts, row.label.toUpperCase(), {
        x: PAGE.margin,
        y,
        width: CONTENT_WIDTH,
        size: 8.5,
        bold: true,
        color: COLORS.accentDeep,
      });
      doc.y = y + 18;
      continue;
    }

    const i = row.index;
    const section = sections[i];
    // The number is drawn in its own column, so the label must not repeat it.
    const timestamp =
      includeTimestamps && section.timestamp !== undefined
        ? `  (${formatTimestamp(section.timestamp)})`
        : "";
    const label = `${section.heading}${timestamp}`;
    const pageLabel = String(pageOf[i] ?? 0);
    const y = doc.y;

    doc.font(fonts.body).fontSize(10.5);
    const labelWidth = doc.widthOfString(label);
    const pageWidth = doc.widthOfString(pageLabel);
    const maxLabel = CONTENT_WIDTH - pageWidth - 30;
    const text = labelWidth > maxLabel ? `${label.slice(0, Math.floor(maxLabel / 5.4))}…` : label;

    writeText(doc, fonts, `${i + 1}.`, {
      x: PAGE.margin,
      y,
      width: 24,
      size: 10.5,
      bold: true,
      color: COLORS.accent,
    });

    writeText(doc, fonts, text, {
      x: PAGE.margin,
      y,
      width: maxLabel,
      size: 10.5,
      color: COLORS.body,
    });

    const dotsStart = PAGE.margin + Math.min(labelWidth, maxLabel) + 8;
    const dotsEnd = PAGE.margin + CONTENT_WIDTH - pageWidth - 8;
    if (dotsEnd > dotsStart) {
      doc
        .save()
        .dash(1, { space: 2.6 })
        .strokeColor(COLORS.rule)
        .lineWidth(1)
        .moveTo(dotsStart, y + 8)
        .lineTo(dotsEnd, y + 8)
        .stroke()
        .undash()
        .restore();
    }

    writeText(doc, fonts, pageLabel, {
      x: PAGE.margin + CONTENT_WIDTH - pageWidth,
      y,
      width: pageWidth,
      size: 10.5,
      bold: true,
      color: COLORS.accent,
    });

    doc.y = y + 22;
  }
}

/* ----------------------------------------------------------------- body --- */

function sectionHeading(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  number: number,
  title: string,
  timestamp?: number,
): void {
  ensureSpace(doc, 110);
  doc.moveDown(1.1);

  const badgeY = doc.y;
  doc.save();
  doc.roundedRect(PAGE.margin, badgeY, 34, 24, 6).fill(COLORS.accent);
  doc.restore();
  writeText(doc, fonts, String(number).padStart(2, "0"), {
    x: PAGE.margin,
    y: badgeY + 6,
    width: 34,
    size: 11,
    bold: true,
    color: COLORS.white,
    align: "center",
  });

  writeRich(doc, fonts, title, {
    x: PAGE.margin + 46,
    y: badgeY,
    width: CONTENT_WIDTH - 46,
    size: 15,
    bold: true,
    color: COLORS.ink,
    lineGap: 2.5,
  });

  if (timestamp !== undefined) {
    doc.moveDown(0.1);
    writeText(doc, fonts, `▶ ${formatTimestamp(timestamp)}`, {
      x: PAGE.margin + 46,
      width: CONTENT_WIDTH - 46,
      size: 8.5,
      bold: true,
      color: COLORS.teal,
    });
  }

  doc.moveDown(0.45);
  const ruleY = doc.y;
  doc.save();
  doc.rect(PAGE.margin, ruleY, 54, 2).fill(COLORS.teal);
  doc.restore();
  rule(doc, ruleY, COLORS.rule);
  doc.moveDown(0.7);
}

function subHeading(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, text: string): void {
  ensureSpace(doc, 70);
  doc.moveDown(0.55);
  writeText(doc, fonts, "▍", {
    x: PAGE.margin,
    y: doc.y,
    width: 14,
    size: 11.5,
    bold: true,
    color: COLORS.teal,
  });
  writeRich(doc, fonts, text, {
    x: PAGE.margin + 14,
    width: CONTENT_WIDTH - 14,
    size: 11.5,
    bold: true,
    color: COLORS.accentDeep,
  });
  doc.moveDown(0.35);
}

function paragraph(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, text: string): void {
  ensureSpace(doc, 34);
  writeRich(doc, fonts, text, {
    x: PAGE.margin,
    width: CONTENT_WIDTH,
    size: BODY_SIZE,
    color: COLORS.body,
    lineGap: BODY_LEADING,
  });
  doc.moveDown(0.5);
}

function tipBlock(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, text: string): void {
  const innerWidth = CONTENT_WIDTH - 40;
  doc.font(fonts.body).fontSize(9.8);
  const textHeight = doc.heightOfString(stripBold(text), { width: innerWidth, lineGap: 2.4 });
  const boxHeight = textHeight + 30;
  ensureSpace(doc, boxHeight + 8);
  doc.moveDown(0.3);

  const top = doc.y;
  doc.save();
  doc.roundedRect(PAGE.margin, top, CONTENT_WIDTH, boxHeight, 6).fill(COLORS.amberSoft);
  doc.rect(PAGE.margin, top, 4, boxHeight).fill(COLORS.amberBorder);
  doc.restore();

  writeText(doc, fonts, "★ EXAM TIP", {
    x: PAGE.margin + 18,
    y: top + 9,
    width: innerWidth,
    size: 7.5,
    bold: true,
    color: COLORS.amber,
  });

  writeRich(doc, fonts, text, {
    x: PAGE.margin + 18,
    y: top + 21,
    width: innerWidth,
    size: 9.8,
    color: COLORS.body,
    lineGap: 2.4,
  });

  doc.y = top + boxHeight + 6;
}

function bullet(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, text: string): void {
  ensureSpace(doc, 26);
  const y = doc.y;
  doc.fillColor(COLORS.teal).font(fonts.bodyBold).fontSize(9).text("•", PAGE.margin + 3, y + 1, {
    width: 12,
    lineBreak: false,
  });
  writeRich(doc, fonts, text, {
    x: PAGE.margin + 18,
    y,
    width: CONTENT_WIDTH - 18,
    size: BODY_SIZE,
    color: COLORS.body,
    lineGap: BODY_LEADING,
  });
  doc.moveDown(0.22);
}

function steps(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, items: string[]): void {
  items.forEach((item, index) => {
    ensureSpace(doc, 28);
    const y = doc.y;
    writeText(doc, fonts, `${index + 1}.`, {
      x: PAGE.margin + 2,
      y,
      width: 18,
      size: BODY_SIZE,
      bold: true,
      color: COLORS.accent,
    });
    writeRich(doc, fonts, item, {
      x: PAGE.margin + 22,
      y,
      width: CONTENT_WIDTH - 22,
      size: BODY_SIZE,
      color: COLORS.body,
      lineGap: BODY_LEADING,
    });
    doc.moveDown(0.22);
  });
  doc.moveDown(0.2);
}

function table(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  headers: string[],
  rows: string[][],
): void {
  const cols = headers.length;
  const padding = 7;
  const colWidth = CONTENT_WIDTH / cols;
  const fontSize = cols > 4 ? 8.5 : 9.2;

  const rowHeight = (cells: string[], bold: boolean): number => {
    let max = 0;
    for (let i = 0; i < cols; i++) {
      const cell = stripBold(cells[i] ?? "") || " ";
      const height = doc
        .font(bold ? fonts.bodyBold : fonts.body)
        .fontSize(fontSize)
        .heightOfString(cell, { width: colWidth - padding * 2 });
      max = Math.max(max, height);
    }
    return max + padding * 2;
  };

  const drawRow = (cells: string[], bold: boolean, fill?: string) => {
    const height = rowHeight(cells, bold);
    ensureSpace(doc, height + 6);
    const top = doc.y;
    if (fill) doc.rect(PAGE.margin, top, CONTENT_WIDTH, height).fill(fill);
    for (let i = 0; i < cols; i++) {
      const cell = stripBold(cells[i] ?? "");
      doc
        .fillColor(bold ? COLORS.accentDeep : COLORS.body)
        .font(bold ? fonts.bodyBold : fonts.body)
        .fontSize(fontSize)
        .text(cell, PAGE.margin + i * colWidth + padding, top + padding, {
          width: colWidth - padding * 2,
          lineGap: 1.6,
        });
    }
    doc.y = top + height;
    doc
      .strokeColor(COLORS.rule)
      .lineWidth(0.7)
      .moveTo(PAGE.margin, doc.y)
      .lineTo(PAGE.margin + CONTENT_WIDTH, doc.y)
      .stroke();
  };

  doc.moveDown(0.3);
  ensureSpace(doc, 46);
  drawRow(headers, true, COLORS.accentSoft);
  rows.forEach((row, index) => drawRow(row, false, index % 2 === 1 ? COLORS.tealSoft : undefined));
  doc.moveDown(0.7);
}

function quizBlock(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  items: { q: string; options: string[]; answer: string }[],
): void {
  items.forEach((item, index) => {
    ensureSpace(doc, 70);
    writeRich(doc, fonts, `${index + 1}. ${item.q}`, {
      x: PAGE.margin,
      width: CONTENT_WIDTH,
      size: BODY_SIZE,
      bold: true,
      color: COLORS.ink,
      lineGap: BODY_LEADING,
    });
    doc.moveDown(0.2);
    item.options.forEach((option) => bullet(doc, fonts, option));
    doc.moveDown(0.4);
  });
  if (items.length) {
    ensureSpace(doc, 40);
    doc.moveDown(0.6);
    writeText(doc, fonts, "Answer key", {
      x: PAGE.margin,
      width: CONTENT_WIDTH,
      size: 12,
      bold: true,
      color: COLORS.accentDeep,
    });
    doc.moveDown(0.3);
    writeRich(
      doc,
      fonts,
      items.map((item, index) => `${index + 1}. ${item.answer}`).join("   "),
      { x: PAGE.margin, width: CONTENT_WIDTH, size: 9.8, color: COLORS.muted, lineGap: 2.6 },
    );
    doc.moveDown(0.7);
  }
}

/**
 * The question bank: every question the teacher asked, in spoken order, with
 * its options and the correct answer directly underneath so it reads like a
 * practice paper instead of a hidden answer key.
 */
function quizBankBlock(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  items: { q: string; options: string[]; answer: string; timestamp?: number }[],
): void {
  items.forEach((item, index) => {
    ensureSpace(doc, 96);
    const ts = item.timestamp !== undefined ? `   (${formatTimestamp(item.timestamp)})` : "";
    writeRich(doc, fonts, `${index + 1}. ${item.q}${ts}`, {
      x: PAGE.margin,
      width: CONTENT_WIDTH,
      size: BODY_SIZE,
      bold: true,
      color: COLORS.ink,
      lineGap: BODY_LEADING,
    });
    doc.moveDown(0.2);
    item.options.forEach((option) => bullet(doc, fonts, option));
    if (item.answer) {
      ensureSpace(doc, 32);
      writeRich(doc, fonts, `✓ Answer: ${item.answer}`, {
        x: PAGE.margin + 18,
        width: CONTENT_WIDTH - 18,
        size: BODY_SIZE,
        bold: true,
        color: COLORS.teal,
        lineGap: BODY_LEADING,
      });
      doc.moveDown(0.2);
    }
    doc.moveDown(0.6);
  });
}

function flashcardsBlock(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  items: { q: string; a: string }[],
): void {
  items.forEach((card, index) => {
    ensureSpace(doc, 48);
    writeRich(doc, fonts, `${index + 1}. Q: ${card.q}`, {
      x: PAGE.margin,
      width: CONTENT_WIDTH,
      size: BODY_SIZE,
      bold: true,
      color: COLORS.ink,
      lineGap: BODY_LEADING,
    });
    doc.moveDown(0.2);
    writeRich(doc, fonts, `A: ${card.a}`, {
      x: PAGE.margin + 14,
      width: CONTENT_WIDTH - 14,
      size: 9.8,
      color: COLORS.muted,
      lineGap: 2.8,
    });
    doc.moveDown(0.6);
  });
}

function renderBlocks(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  blocks: NotesBlock[] | undefined,
): void {
  if (!blocks?.length) return;
  for (const block of blocks) {
    if (block.type === "para") paragraph(doc, fonts, block.text);
    else if (block.type === "bullets") block.items.forEach((item) => bullet(doc, fonts, item));
    else if (block.type === "steps") steps(doc, fonts, block.items);
    else if (block.type === "tip") tipBlock(doc, fonts, block.text);
    else if (block.type === "table") table(doc, fonts, block.headers, block.rows);
    else if (block.type === "quiz") quizBlock(doc, fonts, block.items);
    else if (block.type === "flashcards") flashcardsBlock(doc, fonts, block.items);
  }
}

function renderSubsections(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  list: NotesSubsection[] | undefined,
): void {
  if (!list?.length) return;
  for (const sub of list) {
    subHeading(doc, fonts, sub.heading);
    renderBlocks(doc, fonts, sub.blocks);
  }
}

function takeawaysBox(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  items: string[],
): void {
  if (!items.length) return;
  ensureSpace(doc, 40);
  doc.moveDown(0.5);

  const startY = doc.y;
  const innerWidth = CONTENT_WIDTH - 66;
  doc.font(fonts.body).fontSize(BODY_SIZE);
  const heights = items.map((item) =>
    doc.heightOfString(stripBold(item), { width: innerWidth, lineGap: BODY_LEADING }),
  );
  const rowHeights = heights.map((h) => Math.max(30, h + 14));
  const boxHeight = 44 + rowHeights.reduce((sum, h) => sum + h + 8, 0);

  if (startY + boxHeight > pageBottom(doc)) doc.addPage();

  const top = doc.y;
  doc.save();
  doc.roundedRect(PAGE.margin, top, CONTENT_WIDTH, boxHeight, 10).fill(COLORS.accentSoft);
  doc.rect(PAGE.margin, top, 4, boxHeight).fill(COLORS.accent);
  doc.restore();

  writeText(doc, fonts, "KEY TAKEAWAYS", {
    x: PAGE.margin + 20,
    y: top + 15,
    width: CONTENT_WIDTH - 40,
    size: 8.5,
    bold: true,
    color: COLORS.accent,
  });

  let y = top + 34;
  for (let i = 0; i < items.length; i++) {
    const rowH = rowHeights[i];
    doc.save();
    doc.circle(PAGE.margin + 27, y + 9, 8).fill(COLORS.accent);
    doc.restore();
    writeText(doc, fonts, String(i + 1), {
      x: PAGE.margin + 19,
      y: y + 5,
      width: 16,
      size: 8,
      bold: true,
      color: COLORS.white,
      align: "center",
    });
    writeRich(doc, fonts, items[i], {
      x: PAGE.margin + 44,
      y: y + 2,
      width: innerWidth,
      size: 9.8,
      color: COLORS.body,
      lineGap: 2.6,
    });
    y += rowH + 8;
  }

  doc.y = top + boxHeight + 10;
}

function questions(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, notes: NotesDocument): void {
  if (!notes.questions?.length) return;
  ensureSpace(doc, 90);
  doc.moveDown(0.9);
  writeText(doc, fonts, "Review Questions", {
    x: PAGE.margin,
    width: CONTENT_WIDTH,
    size: 15,
    bold: true,
    color: COLORS.ink,
  });
  doc.moveDown(0.3);
  rule(doc, doc.y);
  doc.moveDown(0.7);

  notes.questions.forEach((qa, i) => {
    ensureSpace(doc, 54);
    writeRich(doc, fonts, `${i + 1}. ${qa.q}`, {
      x: PAGE.margin,
      width: CONTENT_WIDTH,
      size: BODY_SIZE,
      bold: true,
      color: COLORS.ink,
    });
    doc.moveDown(0.25);
    writeRich(doc, fonts, qa.a, {
      x: PAGE.margin + 16,
      width: CONTENT_WIDTH - 16,
      size: 9.8,
      color: COLORS.muted,
      lineGap: 2.8,
    });
    doc.moveDown(0.7);
  });
}

async function slidesGallery(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  slides: SlideItem[],
): Promise<void> {
  if (!slides.length) return;
  doc.addPage();
  writeText(doc, fonts, "Slides & Visuals", {
    x: PAGE.margin,
    y: PAGE.margin,
    width: CONTENT_WIDTH,
    size: 18,
    bold: true,
    color: COLORS.ink,
  });
  doc.y = PAGE.margin + 30;
  rule(doc, doc.y);
  doc.moveDown(0.8);

  for (const slide of slides) {
    try {
      if (!fs.existsSync(slide.imagePath)) continue;
      const info = await sharp(slide.imagePath).metadata();
      const iw = info.width ?? CONTENT_WIDTH;
      const ih = info.height ?? 300;
      const scale = Math.min(CONTENT_WIDTH / iw, 300 / ih, 1);
      const drawW = iw * scale;
      const drawH = ih * scale;

      ensureSpace(doc, drawH + 80);
      const x = PAGE.margin + (CONTENT_WIDTH - drawW) / 2;
      doc.image(slide.imagePath, x, doc.y, { width: drawW, height: drawH });
      doc.y += drawH + 8;

      writeText(doc, fonts, `Slide ${slide.index + 1}  ·  ${formatTimestamp(slide.timestamp)}`, {
        x: PAGE.margin,
        width: CONTENT_WIDTH,
        size: 8.5,
        bold: true,
        color: COLORS.muted,
      });
      doc.moveDown(0.25);

      const caption = slide.caption || slide.ocrText;
      if (caption) {
        writeText(doc, fonts, caption, {
          x: PAGE.margin,
          width: CONTENT_WIDTH,
          size: 9.5,
          color: COLORS.body,
          lineGap: 2.4,
        });
      }
      doc.moveDown(0.9);
    } catch {
      // skip unreadable image
    }
  }
}

function transcriptAppendix(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  segments: TranscriptSegment[],
): void {
  if (!segments.length) return;
  doc.addPage();
  writeText(doc, fonts, "Full Transcript", {
    x: PAGE.margin,
    y: PAGE.margin,
    width: CONTENT_WIDTH,
    size: 18,
    bold: true,
    color: COLORS.ink,
  });
  doc.y = PAGE.margin + 30;
  rule(doc, doc.y);
  doc.moveDown(0.8);

  for (const seg of segments) {
    ensureSpace(doc, 22);
    const y = doc.y;
    writeText(doc, fonts, formatTimestamp(seg.start), {
      x: PAGE.margin,
      y,
      width: 44,
      size: 8,
      bold: true,
      color: COLORS.faint,
    });
    writeText(doc, fonts, seg.text, {
      x: PAGE.margin + 48,
      y,
      width: CONTENT_WIDTH - 48,
      size: 9.2,
      color: COLORS.body,
      lineGap: 2,
    });
    doc.moveDown(0.18);
  }
}

/* --------------------------------------------------------------- footer --- */

function addFooters(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  title: string,
  firstBodyIndex: number,
): void {
  const range = doc.bufferedPageRange();
  const total = range.count - firstBodyIndex;

  for (let i = firstBodyIndex; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const savedBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;

    doc
      .strokeColor(COLORS.rule)
      .lineWidth(0.7)
      .moveTo(PAGE.margin, doc.page.height - 46)
      .lineTo(PAGE.margin + CONTENT_WIDTH, doc.page.height - 46)
      .stroke();

    doc
      .fillColor(COLORS.faint)
      .font(fonts.body)
      .fontSize(8)
      .text(title.slice(0, 58), PAGE.margin, doc.page.height - 36, {
        width: CONTENT_WIDTH * 0.72,
        lineBreak: false,
      });

    const pageLabel = `Page ${i - firstBodyIndex + 1} of ${total}`;
    doc.font(fonts.bodyBold).fontSize(8);
    const pageWidth = doc.widthOfString(pageLabel) + 18;
    doc.save();
    doc
      .roundedRect(PAGE.margin + CONTENT_WIDTH - pageWidth, doc.page.height - 41, pageWidth, 16, 8)
      .fill(COLORS.accentSoft);
    doc.restore();
    doc
      .fillColor(COLORS.accentDeep)
      .font(fonts.bodyBold)
      .fontSize(8)
      .text(pageLabel, PAGE.margin + CONTENT_WIDTH - pageWidth, doc.page.height - 37, {
        width: pageWidth,
        align: "center",
        lineBreak: false,
      });

    doc.page.margins.bottom = savedBottom;
  }
}

/* --------------------------------------------------------------- render --- */

export async function renderPdf(input: RenderInput): Promise<void> {
  const { notes, meta, options, slides, transcript, usedAi } = input;
  const title = options.coverTitle?.trim() || notes.title || meta.title;

  const doc = new PDFDocument({
    size: PAGE.size,
    margins: { top: PAGE.margin, bottom: PAGE.margin, left: PAGE.margin, right: PAGE.margin },
    bufferPages: true,
    autoFirstPage: false,
    info: {
      Title: title,
      Author: options.author || meta.channel,
      Subject: "Study notes generated from a YouTube video",
      Creator: "VideoNotes",
    },
  });

  const fonts = registerFonts(doc);
  const stream = fs.createWriteStream(input.outPath);
  doc.pipe(stream);

  doc.addPage();
  cover(doc, fonts, input);

  const sections = notes.sections;
  // Two extra TOC lines for the part headers.
  const tocPages = Math.max(1, Math.ceil((sections.length + 2) / TOC_PER_PAGE));
  const tocPageIndexes: number[] = [];
  for (let i = 0; i < tocPages; i++) {
    doc.addPage();
    tocPageIndexes.push(doc.bufferedPageRange().count - 1);
  }

  doc.addPage();
  const firstBodyIndex = doc.bufferedPageRange().count - 1;

  writeText(doc, fonts, notes.title || title, {
    x: PAGE.margin,
    y: PAGE.margin,
    width: CONTENT_WIDTH,
    size: 20,
    bold: true,
    color: COLORS.ink,
    lineGap: 3,
  });
  doc.moveDown(0.25);
  writeText(doc, fonts, `${meta.channel}  ·  ${meta.url}`, {
    x: PAGE.margin,
    width: CONTENT_WIDTH,
    size: 8.5,
    color: COLORS.faint,
  });
  doc.moveDown(0.55);
  rule(doc, doc.y);
  doc.moveDown(0.8);

  if (notes.summary) {
    const summaryText = notes.summary;
    doc.font(fonts.body).fontSize(10.8);
    const summaryHeight = doc.heightOfString(stripBold(summaryText), {
      width: CONTENT_WIDTH - 36,
      lineGap: 3.4,
    });
    const boxTop = doc.y;
    doc.save();
    doc.roundedRect(PAGE.margin, boxTop, CONTENT_WIDTH, summaryHeight + 24, 8).fill(COLORS.tealSoft);
    doc.rect(PAGE.margin, boxTop, 4, summaryHeight + 24).fill(COLORS.teal);
    doc.restore();
    writeRich(doc, fonts, summaryText, {
      x: PAGE.margin + 18,
      y: boxTop + 12,
      width: CONTENT_WIDTH - 36,
      size: 10.8,
      color: COLORS.body,
      lineGap: 3.4,
    });
    doc.y = boxTop + summaryHeight + 24;
    doc.moveDown(0.5);
  }

  takeawaysBox(doc, fonts, notes.keyTakeaways);

  const pageOf: number[] = [];
  let currentPart: "questions" | "notes" | "revision" | null = null;
  sections.forEach((section, index) => {
    const part = section.part ?? "notes";
    if (part !== currentPart) {
      const meta = PART_META[part];
      partDivider(doc, fonts, meta.kicker, meta.title);
      currentPart = part;
    }
    sectionHeading(
      doc,
      fonts,
      index + 1,
      section.heading,
      options.includeTimestamps ? section.timestamp : undefined,
    );
    // The heading may itself have started a new page, so read the page number
    // after drawing it rather than before. The footer prints
    // `pageIndex - firstBodyIndex + 1`, so the TOC must use the same formula.
    pageOf[index] = doc.bufferedPageRange().count - 1 - firstBodyIndex + 1;
    if (part === "questions" && section.blocks?.length) {
      for (const block of section.blocks) {
        if (block.type === "quiz") quizBankBlock(doc, fonts, block.items);
        else renderBlocks(doc, fonts, [block]);
      }
    } else if (section.blocks?.length) {
      renderBlocks(doc, fonts, section.blocks);
    } else {
      section.bullets.forEach((item) => bullet(doc, fonts, item));
    }
    renderSubsections(doc, fonts, section.subsections);
  });

  questions(doc, fonts, notes);

  if (notes.excluded?.length) {
    ensureSpace(doc, 46);
    doc.moveDown(0.8);
    rule(doc, doc.y);
    doc.moveDown(0.6);
    writeText(doc, fonts, "Excluded non-content segments", {
      x: PAGE.margin,
      width: CONTENT_WIDTH,
      size: 8.5,
      bold: true,
      color: COLORS.muted,
    });
    doc.moveDown(0.2);
    writeText(doc, fonts, notes.excluded.join("  ·  "), {
      x: PAGE.margin,
      width: CONTENT_WIDTH,
      size: 9,
      color: COLORS.muted,
      lineGap: 2.4,
    });
    doc.moveDown(0.5);
  }

  await slidesGallery(doc, fonts, slides);
  if (options.includeTranscript) transcriptAppendix(doc, fonts, transcript);

  drawContents(doc, fonts, sections, pageOf, tocPageIndexes, options.includeTimestamps);
  addFooters(doc, fonts, title, firstBodyIndex);

  doc.end();

  await new Promise<void>((resolve, reject) => {
    stream.on("finish", () => resolve());
    stream.on("error", reject);
  });
}
