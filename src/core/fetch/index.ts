import type { FetchedVideo } from "../types";
import { canonicalUrl, parseVideoId } from "@/lib/youtube/url";
import { getTranscript } from "./transcript";
import { getMetadata } from "./metadata";
import { getSponsorSegments } from "./sponsorblock";
import { detectLanguage } from "./language-detect";
import { assertSupported } from "./reject";

export interface FetchOptions {
  cookiesPath?: string;
  onWarn?: (message: string) => void;
}

export async function fetchVideo(input: string, options: FetchOptions = {}): Promise<FetchedVideo> {
  const videoId = parseVideoId(input);
  if (!videoId) throw new Error(`Not a recognisable YouTube URL or video id: ${input}`);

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

  assertSupported({
    category: metadata?.category ?? null,
    duration,
    text: fullText,
  });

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
    sourceLang: detectLanguage(fullText),
    sponsorRanges: sponsorRanges.map((range) => ({ start: range.start, end: range.end })),
  };
}
