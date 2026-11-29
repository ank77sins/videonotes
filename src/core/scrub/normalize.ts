import type { Block, TranscriptSegment } from "../types";

const TARGET_CHARS = 150;
const GAP_SECONDS = 12;

export function normalizeBlocks(segments: TranscriptSegment[], targetChars = TARGET_CHARS): Block[] {
  const blocks: Block[] = [];
  let buf = "";
  let start = 0;
  let end = 0;
  let hasText = false;

  const flush = () => {
    const text = buf.replace(/\s+/g, " ").trim();
    if (text) blocks.push({ text, start, end: Math.max(end, start) });
    buf = "";
    hasText = false;
  };

  for (const segment of segments) {
    const text = segment.text.replace(/\s+/g, " ").trim();
    if (!text) continue;

    const gap = hasText ? segment.start - end : 0;
    if (hasText && gap > GAP_SECONDS) flush();

    if (!hasText) {
      start = segment.start;
      hasText = true;
    }

    buf += `${buf ? " " : ""}${text}`;
    end = segment.start + segment.dur;

    if (buf.length >= targetChars) flush();
  }
  flush();

  return blocks;
}
