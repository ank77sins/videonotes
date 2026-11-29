import type { RegisteredFonts } from "../../lib/pdf/fonts";

export const LINK_COLOR = "#4338ca";
export const LINK_BG = "#eef2ff";

export function youtubeTimestampUrl(videoId: string, seconds: number): string {
  const t = Math.max(0, Math.floor(seconds));
  return `https://www.youtube.com/watch?v=${videoId}&t=${t}s`;
}

export interface ChipOptions {
  size?: number;
  color?: string;
  background?: string;
}

export function timestampChip(
  doc: PDFKit.PDFDocument,
  fonts: RegisteredFonts,
  videoId: string,
  seconds: number,
  label: string,
  x: number,
  y: number,
  options: ChipOptions = {},
): number {
  const size = options.size ?? 8;
  const paddingX = 4;
  const height = size + 5;

  doc.font(fonts.bodyBold).fontSize(size);
  const width = doc.widthOfString(label) + paddingX * 2;

  doc.save();
  doc.roundedRect(x, y, width, height, 3).fill(options.background ?? LINK_BG);
  doc.restore();

  doc
    .fillColor(options.color ?? LINK_COLOR)
    .font(fonts.bodyBold)
    .fontSize(size)
    .text(label, x + paddingX, y + (height - size) / 2 - 1, { lineBreak: false });

  doc.link(x, y, width, height, youtubeTimestampUrl(videoId, seconds));
  return width;
}
