import type { TranscriptSegment } from "../types";

const PROMO_LINE = [
  /\bsubscribe\b/i,
  /\bpatreon\b/i,
  /\bsponsor(?:ed|ship)?\b/i,
  /\bdiscount code\b/i,
  /\bpromo code\b/i,
  /\blink in (?:the )?description\b/i,
  /\bbrought to you by\b/i,
  /\blike and subscribe\b/i,
  /\bhit the bell\b/i,
  /\bsmash that like\b/i,
];

const PROMO_URL = /(?:bit\.ly|amzn\.to|patreon\.com|sponsr|geni\.us|shorturl\.at|tinyurl\.com)\S*/gi;

export interface TrimResult {
  segments: TranscriptSegment[];
  sponsorSegments: number;
  promoLines: number;
}

export function trimSponsors(
  segments: TranscriptSegment[],
  ranges: { start: number; end: number }[],
): TrimResult {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  let sponsorSegments = 0;
  let promoLines = 0;
  const kept: TranscriptSegment[] = [];

  for (const segment of segments) {
    const mid = segment.start + segment.dur / 2;
    const inSponsor = sorted.some((range) => mid >= range.start && mid <= range.end);
    if (inSponsor) {
      sponsorSegments++;
      continue;
    }

    let text = segment.text;
    if (PROMO_LINE.some((re) => re.test(text))) {
      promoLines++;
      continue;
    }

    const cleaned = text.replace(PROMO_URL, " ").replace(/\s{2,}/g, " ").trim();
    if (!cleaned) {
      promoLines++;
      continue;
    }
    kept.push({ ...segment, text: cleaned });
  }

  return { segments: kept, sponsorSegments, promoLines };
}
