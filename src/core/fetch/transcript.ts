import { fetchTranscript } from "@/lib/youtube/transcript";
import { parseVideoId } from "@/lib/youtube/url";
import type { TranscriptSegment } from "../types";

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
}

export async function getTranscript(input: string, cookiesPath?: string): Promise<TranscriptResult> {
  const videoId = parseVideoId(input);
  if (!videoId) {
    throw new NoCaptionsError(`Not a recognisable YouTube URL or video id: ${input}`);
  }

  const result = await fetchTranscript(videoId, cookiesPath);
  if (!result.segments.length || result.source === "none") {
    const detail = result.error ? ` ${result.error.message} ${result.error.guidance ?? ""}`.trim() : "";
    throw new NoCaptionsError(`No captions available for this video.${detail}`);
  }

  return {
    videoId,
    source: result.source,
    segments: result.segments.map((s) => ({
      start: s.start,
      dur: s.duration ?? 0,
      text: s.text.replace(/\s+/g, " ").trim(),
    })),
  };
}
