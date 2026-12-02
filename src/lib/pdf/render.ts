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
  ink: "#0f172a",
  body: "#1e293b",
  muted: "#64748b",
  faint: "#94a3b8",
  accent: "#4338ca",
  accentSoft: "#eef2ff",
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
  doc.rect(0, 0, w, 10).fill(COLORS.accent);
  doc.rect(PAGE.margin, 92, 46, 4).fill(COLORS.accent);

  writeText(doc, fonts, "STUDY NOTES", {
    x: PAGE.margin,
    y: 112,
    width: CONTENT_WIDTH,
    size: 9,
    bold: true,
    color: COLORS.accent,
  });

  writeText(doc, fonts, title, {
    x: PAGE.margin,
    y: 140,
    width: CONTENT_WIDTH,
    size: 28,
    bold: true,
    color: COLORS.ink,
    lineGap: 5,
  });

  doc.y = Math.min(doc.y + 10, h - 420);

  writeText(doc, fonts, meta.channel, {
    x: PAGE.margin,
    width: CONTENT_WIDTH,
    size: 12,
    color: COLORS.muted,
  });

  const facts: [string, string][] = [];
  if (meta.durationSeconds) facts.push(["Duration", formatTimestamp(meta.durationSeconds)]);
  if (notes.sections.length) facts.push(["Sections", String(notes.sections.length)]);
  if (options.subject?.trim()) facts.push(["Subject", options.subject.trim()]);
  if (options.level?.trim()) facts.push(["Level", options.level.trim()]);
  if (options.audience?.trim() && !/^SUBJECT:/i.test(options.audience)) {
    facts.push(["Audience", options.audience]);
  }
  facts.push(["Language", options.language]);
  facts.push(["Source", input.usedAi ? "AI-structured from the transcript" : "Offline extractive"]);

  let y = doc.y + 34;
  rule(doc, y);
  y += 22;
  for (const [label, value] of facts) {
    writeText(doc, fonts, label.toUpperCase(), {
      x: PAGE.margin,
      y,
      width: 110,
      size: 8,
      bold: true,
      color: COLORS.faint,
    });
    writeText(doc, fonts, value, {
      x: PAGE.margin + 120,
      y: y - 2,
      width: CONTENT_WIDTH - 120,
      size: 10,
      color: COLORS.body,
    });
    y += 22;
  }
  rule(doc, y);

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

function drawContents(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  sections: NotesSection[],
  pageOf: number[],
  tocPageIndexes: number[],
  includeTimestamps: boolean,
): void {
  sections.forEach((section, i) => {
    const slot = Math.floor(i / TOC_PER_PAGE);
    const pageIndex = tocPageIndexes[Math.min(slot, tocPageIndexes.length - 1)];
    if (pageIndex === undefined) return;

    const onFirstPage = i % TOC_PER_PAGE === 0;
    if (onFirstPage) {
      doc.switchToPage(pageIndex);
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
    } else {
      doc.switchToPage(pageIndex);
    }

    const label = `${i + 1}.  ${section.heading}`;
    const pageLabel = String(pageOf[i] ?? 0);
    const y = doc.y;

    doc.font(fonts.body).fontSize(10.5);
    const labelWidth = doc.widthOfString(label);
    const pageWidth = doc.widthOfString(pageLabel);
    const maxLabel = CONTENT_WIDTH - pageWidth - 30;
    const text = labelWidth > maxLabel ? `${label.slice(0, Math.floor(maxLabel / 5.4))}…` : label;

    writeText(doc, fonts, text, {
      x: PAGE.margin,
      y,
      width: maxLabel,
      size: 10.5,
      color: COLORS.body,
    });

    if (includeTimestamps && section.timestamp !== undefined) {
      const ts = formatTimestamp(section.timestamp);
      doc.font(fonts.body).fontSize(8);
      const tsWidth = doc.widthOfString(ts);
      writeText(doc, fonts, ts, {
        x: PAGE.margin + CONTENT_WIDTH - pageWidth - tsWidth - 14,
        y: y + 1.5,
        width: tsWidth,
        size: 8,
        color: COLORS.faint,
      });
    }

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
  });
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

  writeText(doc, fonts, String(number).padStart(2, "0"), {
    x: PAGE.margin,
    y: doc.y,
    width: 30,
    size: 15,
    bold: true,
    color: COLORS.accent,
  });

  writeRich(doc, fonts, title, {
    x: PAGE.margin + 32,
    y: doc.y,
    width: CONTENT_WIDTH - 32,
    size: 15,
    bold: true,
    color: COLORS.ink,
    lineGap: 2.5,
  });

  if (timestamp !== undefined) {
    doc.moveDown(0.1);
    writeText(doc, fonts, formatTimestamp(timestamp), {
      x: PAGE.margin + 32,
      width: CONTENT_WIDTH - 32,
      size: 8.5,
      color: COLORS.faint,
    });
  }

  doc.moveDown(0.45);
  rule(doc, doc.y, COLORS.rule);
  doc.moveDown(0.7);
}

function subHeading(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, text: string): void {
  ensureSpace(doc, 70);
  doc.moveDown(0.55);
  writeRich(doc, fonts, text, {
    x: PAGE.margin,
    width: CONTENT_WIDTH,
    size: 11.5,
    bold: true,
    color: COLORS.ink,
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

function bullet(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, text: string): void {
  ensureSpace(doc, 26);
  const y = doc.y;
  doc.fillColor(COLORS.accent).font(fonts.bodyBold).fontSize(9).text("•", PAGE.margin + 3, y + 1, {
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
        .fillColor(bold ? COLORS.ink : COLORS.body)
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
  drawRow(headers, true, COLORS.panel);
  rows.forEach((row, index) => drawRow(row, false, index % 2 === 1 ? "#fbfcfe" : undefined));
  doc.moveDown(0.7);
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
    else if (block.type === "table") table(doc, fonts, block.headers, block.rows);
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
  const innerWidth = CONTENT_WIDTH - 34;
  doc.font(fonts.body).fontSize(BODY_SIZE);
  const heights = items.map((item) =>
    doc.heightOfString(stripBold(item), { width: innerWidth - 16, lineGap: BODY_LEADING }),
  );
  const boxHeight = 40 + heights.reduce((sum, h) => sum + h + 8, 0);

  if (startY + boxHeight > pageBottom(doc)) doc.addPage();

  const top = doc.y;
  doc.rect(PAGE.margin, top, CONTENT_WIDTH, boxHeight).fill(COLORS.accentSoft);
  doc.rect(PAGE.margin, top, 3, boxHeight).fill(COLORS.accent);

  writeText(doc, fonts, "KEY TAKEAWAYS", {
    x: PAGE.margin + 18,
    y: top + 13,
    width: CONTENT_WIDTH - 36,
    size: 8.5,
    bold: true,
    color: COLORS.accent,
  });

  let y = top + 30;
  for (let i = 0; i < items.length; i++) {
    doc.fillColor(COLORS.accent).font(fonts.bodyBold).fontSize(8.5).text("•", PAGE.margin + 18, y + 1, {
      width: 10,
      lineBreak: false,
    });
    writeRich(doc, fonts, items[i], {
      x: PAGE.margin + 32,
      y,
      width: CONTENT_WIDTH - 52,
      size: 9.8,
      color: COLORS.body,
      lineGap: 2.6,
    });
    y += heights[i] + 8;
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

    doc
      .fillColor(COLORS.muted)
      .font(fonts.bodyBold)
      .fontSize(8)
      .text(`Page ${i - firstBodyIndex + 1} of ${total}`, PAGE.margin, doc.page.height - 36, {
        width: CONTENT_WIDTH,
        align: "right",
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
  const tocPages = Math.max(1, Math.ceil(sections.length / TOC_PER_PAGE));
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
    writeRich(doc, fonts, notes.summary, {
      x: PAGE.margin,
      width: CONTENT_WIDTH,
      size: 11,
      color: COLORS.body,
      lineGap: 3.6,
    });
    doc.moveDown(0.5);
  }

  takeawaysBox(doc, fonts, notes.keyTakeaways);

  const pageOf: number[] = [];
  sections.forEach((section, index) => {
    pageOf[index] = doc.bufferedPageRange().count - firstBodyIndex + 1;
    sectionHeading(
      doc,
      fonts,
      index + 1,
      section.heading,
      options.includeTimestamps ? section.timestamp : undefined,
    );
    if (section.blocks?.length) renderBlocks(doc, fonts, section.blocks);
    else section.bullets.forEach((item) => bullet(doc, fonts, item));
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
