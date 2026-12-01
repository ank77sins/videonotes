import type { FetchedVideo } from "../types";
import { canonicalUrl, parseVideoId } from "@/lib/youtube/url";
import { getTranscript } from "./transcript";
import { getMetadata } from "./metadata";
import { getSponsorSegments } from "./sponsorblock";
import { detectLanguageWithConfidence } from "./language-detect";
import { detectContentFlags } from "./content-flags";
import { assertSupported, assertWithinLength } from "./reject";

export interface FetchOptions {
  cookiesPath?: string;
  onWarn?: (message: string) => void;
  maxVideoMinutes?: number;
  allowLong?: boolean;
  sourceLangOverride?: string;
  sourceLangFallback?: string;
}

export async function fetchVideo(input: string, options: FetchOptions = {}): Promise<FetchedVideo> {
  const videoId = parseVideoId(input);
  if (!videoId) {
    throw new Error(
      `[FETCH] Could not read the video id: "${input}" is not a YouTube URL or id → paste a full youtube.com/watch?v=… link or the 11-character id.`,
    );
  }

  const warn = options.onWarn ?? (() => {});

  const [transcript, metadata, sponsorRanges] = await Promise.all([
    getTranscript(input, options.cookiesPath),
    getMetadata(videoId),
    getSponsorSegments(videoId),
  ]);

  if (!metadata) warn("Could not read video metadata (yt-dlp). Continuing without chapters.");

  const fullText = transcript.segments.map((segment) => segment.text).join(" ");
  const duration =
    metadata?.duration && metadata.duration > 0
      ? metadata.duration
      : transcript.segments.reduce((max, segment) => Math.max(max, segment.start + segment.dur), 0);

  assertWithinLength(duration, options.maxVideoMinutes ?? 180, options.allowLong);

  assertSupported({
    category: metadata?.category ?? null,
    duration,
    text: fullText,
  });

  const guess = detectLanguageWithConfidence(fullText);
  const fallback = options.sourceLangFallback || "en";
  const sourceLang =
    options.sourceLangOverride?.trim() ||
    (guess.lang === "und" || guess.confidence < 0.6 ? fallback : guess.lang);
  const contentFlags = detectContentFlags(fullText, sourceLang);

  return {
    videoId,
    url: canonicalUrl(videoId),
    title: metadata?.title ?? `YouTube video ${videoId}`,
    channel: metadata?.channel ?? "Unknown channel",
    description: metadata?.description ?? "",
    category: metadata?.category ?? null,
    thumbnail: metadata?.thumbnail ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    duration,
    chapters: metadata?.chapters ?? [],
    segments: transcript.segments,
    sourceLang,
    sourceCaptionType: transcript.sourceCaptionType,
    contentFlags,
    sponsorRanges: sponsorRanges.map((range) => ({ start: range.start, end: range.end })),
  };
}
