import fs from "node:fs";
import PDFDocument from "pdfkit";
import type { Masterpack } from "../types";
import { registerFonts, type RegisteredFonts } from "../../lib/pdf/fonts";
import { writeText } from "../../lib/pdf/text";
import { formatTimestamp } from "../../lib/youtube/url";
import { timestampChip } from "./timestamp-links";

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

export interface RenderMasterpackInput {
  masterpack: Masterpack;
  channel: string;
  prose?: string;
  outPath: string;
}

function pageBottom(doc: PDFKit.PDFDocument): number {
  return doc.page.height - PAGE.margin;
}

function ensureSpace(doc: PDFKit.PDFDocument, needed: number): void {
  if (doc.y + needed > pageBottom(doc)) doc.addPage();
}

function rule(doc: PDFKit.PDFDocument, y: number, color = COLORS.rule): void {
  doc.save().strokeColor(color).lineWidth(0.7).moveTo(PAGE.margin, y).lineTo(PAGE.margin + CONTENT_WIDTH, y).stroke().restore();
}

function cover(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, mp: Masterpack, channel: string): void {
  doc.save();
  doc.rect(0, 0, doc.page.width, 180).fill(COLORS.accent);
  doc.restore();

  doc.fillColor(COLORS.white).font(fonts.bodyBold).fontSize(9);
  doc.text("VIDEONOTES", PAGE.margin, 52, { characterSpacing: 2 });

  doc.fillColor(COLORS.white).font(fonts.bodyBold).fontSize(26);
  doc.text(mp.title, PAGE.margin, 78, { width: CONTENT_WIDTH, lineGap: 2 });

  doc.fillColor("#c7d2fe").font(fonts.body).fontSize(10);
  doc.text(
    `${channel}  ·  ${formatTimestamp(mp.duration)}  ·  ${mp.depth} notes`,
    PAGE.margin,
    150,
    { width: CONTENT_WIDTH },
  );

  doc.y = 220;
  const stats: [string, string][] = [
    ["Language", `${mp.sourceLang} -> ${mp.targetLang}`],
    ["Source", `${mp.compression.originalChars.toLocaleString()} chars`],
    ["Masterpack", `${mp.compression.masterpackChars.toLocaleString()} chars`],
    ["Compression", mp.compression.savings],
    ["Est. tokens", mp.compression.estimatedTokens.toLocaleString()],
  ];

  const boxHeight = stats.length * 22 + 24;
  doc.save();
  doc.roundedRect(PAGE.margin, doc.y, CONTENT_WIDTH, boxHeight, 8).fill(COLORS.panel);
  doc.restore();

  let y = doc.y + 14;
  for (const [label, value] of stats) {
    doc.fillColor(COLORS.muted).font(fonts.body).fontSize(9);
    doc.text(label, PAGE.margin + 16, y, { width: 140, lineBreak: false });
    doc.fillColor(COLORS.ink).font(fonts.bodyBold).fontSize(9);
    doc.text(value, PAGE.margin + 160, y, { width: CONTENT_WIDTH - 176, lineBreak: false });
    y += 22;
  }

  doc.y = y + 18;
  doc.fillColor(COLORS.muted).font(fonts.body).fontSize(8.5);
  doc.text(`https://www.youtube.com/watch?v=${mp.videoId}`, PAGE.margin, doc.y, {
    width: CONTENT_WIDTH,
  });
  doc.link(PAGE.margin, doc.y - 2, CONTENT_WIDTH, 14, `https://www.youtube.com/watch?v=${mp.videoId}`);
  doc.moveDown(0.3);
  doc.fillColor(COLORS.faint).font(fonts.body).fontSize(8);
  doc.text(
    `Generated ${new Date().toLocaleDateString("en-GB", { year: "numeric", month: "long", day: "numeric" })}`,
    PAGE.margin,
    doc.y,
    { width: CONTENT_WIDTH },
  );

  const fluff = mp.droppedFluff;
  doc.y = pageBottom(doc) - 70;
  rule(doc, doc.y);
  doc.moveDown(0.5);
  doc.fillColor(COLORS.faint).font(fonts.body).fontSize(8);
  doc.text(
    `Removed before summarising: ${fluff.sponsorSegments} sponsor segments, ${fluff.fillerWordsRemoved} filler words, ${fluff.duplicateLines} duplicate lines, ${fluff.passingMentions} passing mentions.`,
    PAGE.margin,
    doc.y,
    { width: CONTENT_WIDTH, lineGap: 1.5 },
  );
}

function contentsPage(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, mp: Masterpack): void {
  doc.addPage();
  doc.fillColor(COLORS.ink).font(fonts.bodyBold).fontSize(18);
  doc.text("Contents", PAGE.margin, PAGE.margin);
  doc.moveDown(0.4);
  rule(doc, doc.y);
  doc.moveDown(0.8);

  mp.outline.forEach((chapter, index) => {
    ensureSpace(doc, 22);
    const rowY = doc.y;
    doc.fillColor(COLORS.accent).font(fonts.bodyBold).fontSize(9);
    doc.text(`${index + 1}.`, PAGE.margin, rowY, { width: 22, lineBreak: false });
    doc.fillColor(COLORS.ink).font(fonts.bodyBold).fontSize(10);
    doc.text(chapter.chapter, PAGE.margin + 24, rowY, { width: CONTENT_WIDTH - 100 });
    doc.fillColor(COLORS.muted).font(fonts.body).fontSize(8.5);
    doc.text(
      `${formatTimestamp(chapter.timeRange[0])} - ${formatTimestamp(chapter.timeRange[1])}`,
      PAGE.margin + CONTENT_WIDTH - 90,
      rowY,
      { width: 90, align: "right" },
    );
    doc.link(
      PAGE.margin,
      rowY,
      CONTENT_WIDTH,
      16,
      `https://www.youtube.com/watch?v=${mp.videoId}&t=${Math.floor(chapter.timeRange[0])}s`,
    );
    doc.y = rowY + 16;
    doc.moveDown(0.5);
  });
}

function looksLikeCode(paragraph: string): boolean {
  if (/^\s*```/.test(paragraph)) return true;
  const body = paragraph.replace(/^```[a-zA-Z0-9]*\n?/, "").replace(/```\s*$/, "");
  const lines = body.split("\n").filter((line) => line.trim());
  if (!lines.length) return false;
  const codeLines = lines.filter((line) =>
    /=>|::|[{};]\s*$|^\s*(function|const|let|var|class|def|import|export|return|SELECT|INSERT|CREATE|print|console\.|if\s*\(|for\s*\()/.test(line),
  ).length;
  return codeLines / lines.length > 0.4;
}

function proseSection(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, prose: string): void {
  doc.addPage();
  doc.fillColor(COLORS.ink).font(fonts.bodyBold).fontSize(16);
  doc.text("Overview", PAGE.margin, PAGE.margin);
  doc.moveDown(0.4);
  rule(doc, doc.y);
  doc.moveDown(0.8);

  const paragraphs = prose
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter(Boolean);

  for (const paragraph of paragraphs) {
    const heading = /^#{1,6}\s+(.*)$/.exec(paragraph);
    if (heading) {
      ensureSpace(doc, 40);
      doc.moveDown(0.4);
      doc.fillColor(COLORS.ink).font(fonts.bodyBold).fontSize(12);
      writeText(doc, fonts, heading[1], {
        x: PAGE.margin,
        width: CONTENT_WIDTH,
        size: 12,
        bold: true,
        color: COLORS.ink,
      });
      doc.moveDown(0.3);
      continue;
    }
    ensureSpace(doc, 36);
    const tip = /^>\s*★?\s*Exam tip:\s*(.+)$/i.exec(paragraph.replace(/\n/g, " ").trim());
    if (tip) {
      const tipText = tip[1].trim();
      doc.font(fonts.body).fontSize(9.8);
      const height = doc.heightOfString(tipText, { width: CONTENT_WIDTH - 36, lineGap: 2.4 }) + 26;
      ensureSpace(doc, height + 8);
      const top = doc.y;
      doc.save();
      doc.roundedRect(PAGE.margin, top, CONTENT_WIDTH, height, 6).fill(COLORS.amberSoft);
      doc.rect(PAGE.margin, top, 4, height).fill(COLORS.amberBorder);
      doc.restore();
      doc.fillColor(COLORS.amber).font(fonts.bodyBold).fontSize(7.5);
      doc.text("★ EXAM TIP", PAGE.margin + 18, top + 8, { width: CONTENT_WIDTH - 36 });
      writeText(doc, fonts, tipText, {
        x: PAGE.margin + 18,
        y: top + 20,
        width: CONTENT_WIDTH - 36,
        size: 9.8,
        color: COLORS.body,
        lineGap: 2.4,
      });
      doc.y = top + height + 6;
      doc.moveDown(0.4);
      continue;
    }
    if (looksLikeCode(paragraph)) {
      const code = paragraph
        .replace(/^```[a-zA-Z0-9]*\n?/, "")
        .replace(/```\s*$/, "")
        .replace(/\*\*(.+?)\*\*/g, "$1");
      ensureSpace(doc, 60);
      const startY = doc.y;
      const lines = code.split("\n").length;
      doc.save();
      doc.roundedRect(PAGE.margin - 4, startY - 4, CONTENT_WIDTH + 8, Math.min(520, lines * 12 + 12), 4).fill(COLORS.panel);
      doc.restore();
      doc.fillColor(COLORS.body).font(fonts.mono).fontSize(8.8);
      doc.text(code, PAGE.margin, startY, {
        width: CONTENT_WIDTH,
        lineGap: 2,
        align: "left",
      });
      doc.moveDown(0.6);
      continue;
    }
    writeText(doc, fonts, paragraph.replace(/\*\*(.+?)\*\*/g, "$1"), {
      x: PAGE.margin,
      width: CONTENT_WIDTH,
      size: BODY_SIZE,
      color: COLORS.body,
      lineGap: 3.2,
      align: "justify",
    });
    doc.moveDown(0.55);
  }
}

function mentionsRow(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  videoId: string,
  mentions: { t: number; gist: string }[],
): void {
  if (!mentions.length) return;
  const size = 8;
  const height = size + 5;
  let x = PAGE.margin;
  let y = doc.y;

  for (const mention of mentions) {
    const label = `${formatTimestamp(mention.t)} ${mention.gist}`;
    doc.font(fonts.bodyBold).fontSize(size);
    const width = doc.widthOfString(label) + 8;
    if (x + width > PAGE.margin + CONTENT_WIDTH) {
      x = PAGE.margin;
      y += height + 4;
      if (y + height > pageBottom(doc)) {
        doc.addPage();
        y = PAGE.margin;
      }
    }
    timestampChip(doc, fonts, videoId, mention.t, label, x, y, { size });
    x += width + 5;
  }

  doc.y = y + height + 4;
}

function outlineSection(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, mp: Masterpack): void {
  mp.outline.forEach((chapter, chapterIndex) => {
    doc.addPage();

    doc.fillColor(COLORS.accent).font(fonts.bodyBold).fontSize(9);
    doc.text(`CHAPTER ${chapterIndex + 1}`, PAGE.margin, PAGE.margin);
    doc.moveDown(0.25);

    writeText(doc, fonts, chapter.chapter, {
      x: PAGE.margin,
      width: CONTENT_WIDTH,
      size: 19,
      bold: true,
      color: COLORS.ink,
      lineGap: 2,
    });
    doc.moveDown(0.2);
    doc.fillColor(COLORS.muted).font(fonts.body).fontSize(8.5);
    doc.text(
      `${formatTimestamp(chapter.timeRange[0])} - ${formatTimestamp(chapter.timeRange[1])}`,
      PAGE.margin,
      doc.y,
    );
    doc.moveDown(0.5);
    rule(doc, doc.y);
    doc.moveDown(0.8);

    chapter.subtopics.forEach((subtopic) => {
      ensureSpace(doc, 80);

      writeText(doc, fonts, subtopic.title, {
        x: PAGE.margin,
        width: CONTENT_WIDTH,
        size: 12.5,
        bold: true,
        color: COLORS.accent,
      });
      doc.moveDown(0.15);
      doc.fillColor(COLORS.faint).font(fonts.body).fontSize(8);
      doc.text(
        `${formatTimestamp(subtopic.timeRange[0])} - ${formatTimestamp(subtopic.timeRange[1])}`,
        PAGE.margin,
        doc.y,
      );
      doc.moveDown(0.4);

      for (const point of subtopic.keyPoints) {
        ensureSpace(doc, 30);
        const startY = doc.y;
        doc.save().fillColor(COLORS.accent).circle(PAGE.margin + 3, startY + 5.5, 1.8).fill().restore();
        writeText(doc, fonts, point, {
          x: PAGE.margin + 14,
          y: startY,
          width: CONTENT_WIDTH - 14,
          size: BODY_SIZE,
          color: COLORS.body,
          lineGap: 3,
        });
        doc.moveDown(0.35);
      }

      if (subtopic.allMentions.length > 1) {
        ensureSpace(doc, 40);
        doc.fillColor(COLORS.faint).font(fonts.bodyBold).fontSize(7.5);
        doc.text("ALSO MENTIONED", PAGE.margin, doc.y);
        doc.moveDown(0.25);
        mentionsRow(doc, fonts, mp.videoId, subtopic.allMentions);
      }

      doc.moveDown(0.9);
    });
  });
}

function addFooters(doc: PDFKit.PDFDocument, fonts: RegisteredFonts, title: string): void {
  const range = doc.bufferedPageRange();
  const total = range.count;

  for (let i = 0; i < total; i++) {
    doc.switchToPage(range.start + i);
    if (i === 0) continue;
    const savedBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;

    doc
      .fillColor(COLORS.faint)
      .font(fonts.body)
      .fontSize(7.5)
      .text(title, PAGE.margin, doc.page.height - 36, {
        width: CONTENT_WIDTH - 80,
        lineBreak: false,
      });

    doc
      .fillColor(COLORS.muted)
      .font(fonts.bodyBold)
      .fontSize(8)
      .text(`Page ${i + 1} of ${total}`, PAGE.margin, doc.page.height - 36, {
        width: CONTENT_WIDTH,
        align: "right",
        lineBreak: false,
      });

    doc.page.margins.bottom = savedBottom;
  }
}

export async function renderMasterpackPdf(input: RenderMasterpackInput): Promise<void> {
  const { masterpack: mp, channel, prose, outPath } = input;

  const doc = new PDFDocument({
    size: PAGE.size,
    margins: { top: PAGE.margin, bottom: PAGE.margin, left: PAGE.margin, right: PAGE.margin },
    bufferPages: true,
    autoFirstPage: false,
    info: {
      Title: mp.title,
      Author: channel,
      Subject: "Study notes generated from a YouTube video",
      Creator: "VideoNotes",
    },
  });

  const fonts = registerFonts(doc);
  const stream = fs.createWriteStream(outPath);
  doc.pipe(stream);

  doc.addPage();
  cover(doc, fonts, mp, channel);

  if (mp.outline.length) contentsPage(doc, fonts, mp);
  if (prose && prose.trim()) proseSection(doc, fonts, prose);
  outlineSection(doc, fonts, mp);

  addFooters(doc, fonts, mp.title);

  doc.end();

  await new Promise<void>((resolve, reject) => {
    stream.on("finish", () => resolve());
    stream.on("error", reject);
  });
}
