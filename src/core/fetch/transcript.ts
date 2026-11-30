import { fetchTranscript } from "@/lib/youtube/transcript";
import { parseVideoId } from "@/lib/youtube/url";
import type { CaptionType, TranscriptSegment } from "../types";

export class NoCaptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoCaptionsError";
  }
}

export interface TranscriptResult {
  videoId: string;
  segments: TranscriptSegment[];
  source: "youtube" | "ytdlp";
  sourceCaptionType: CaptionType;
}

export async function getTranscript(input: string, cookiesPath?: string): Promise<TranscriptResult> {
  const videoId = parseVideoId(input);
  if (!videoId) {
    throw new NoCaptionsError(
      `[FETCH] Could not read the video id: "${input}" is not a YouTube URL or id → paste a full youtube.com/watch?v=… link or the 11-character id.`,
    );
  }

  const result = await fetchTranscript(videoId, cookiesPath);
  if (!result.segments.length || result.source === "none") {
    const detail = result.error ? ` ${result.error.message} ${result.error.guidance ?? ""}`.trim() : "";
    throw new NoCaptionsError(
      `[FETCH] No captions available: this video has no usable subtitles.${detail} → try a video with captions, or pass --cookies for a members-only video.`,
    );
  }

  return {
    videoId,
    source: result.source,
    sourceCaptionType: result.isGenerated ? "auto" : "manual",
    segments: result.segments.map((s) => ({
      start: s.start,
      dur: s.duration ?? 0,
      text: s.text.replace(/\s+/g, " ").trim(),
    })),
  };
}
