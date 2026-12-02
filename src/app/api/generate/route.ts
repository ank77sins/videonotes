import { NextResponse } from "next/server";
import { getCachedTranscript, saveStudyBrief, sweepStudyBriefs } from "@/lib/db";
import { startJob } from "@/lib/jobs";
import { normalizeBrief } from "@/lib/study/brief";
import { DEFAULT_OPTIONS, type LlmConfig, type PdfOptions, type StudyBrief, type TranscriptSegment, type VideoMeta } from "@/lib/types";
import { parseVideoId } from "@/lib/youtube/url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

interface Body {
  meta?: VideoMeta;
  segments?: TranscriptSegment[];
  options?: Partial<PdfOptions>;
  brief?: Partial<StudyBrief>;
  llm?: LlmConfig;
  cookies?: string;
}

export async function POST(req: Request) {
  let body: Body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request body." }, { status: 400 });
  }

  const url = body.meta?.url ?? "";
  const fromUrl = parseVideoId(url);
  const posted = body.meta?.videoId ?? "";
  const videoId =
    fromUrl ?? (/^[a-zA-Z0-9_-]{11}$/.test(posted) ? posted : null);
  if (!videoId) {
    return NextResponse.json({ ok: false, error: "Invalid video reference." }, { status: 400 });
  }

  const cached = getCachedTranscript<{ segments?: TranscriptSegment[] }>(videoId);
  const postedSegments = Array.isArray(body.segments) ? body.segments : [];
  const segments = cached?.segments?.length ? cached.segments : postedSegments;
  if (!segments.length) {
    return NextResponse.json(
      { ok: false, error: "No transcript available. Load a transcript first." },
      { status: 400 },
    );
  }

  const meta: VideoMeta = {
    videoId,
    title: body.meta?.title || `YouTube video ${videoId}`,
    channel: body.meta?.channel || "Unknown channel",
    thumbnail: body.meta?.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationSeconds: body.meta?.durationSeconds,
    url,
  };

  const brief = body.brief || body.options?.studyBrief
    ? normalizeBrief(body.brief ?? body.options?.studyBrief)
    : undefined;
  const options: PdfOptions = { ...DEFAULT_OPTIONS, ...(body.options ?? {}), studyBrief: brief };
  const llm: LlmConfig = body.llm ?? { provider: "none" };

  sweepStudyBriefs();
  const id = startJob({ meta, segments, options, llm, cookies: body.cookies });
  if (brief) saveStudyBrief(id, videoId, brief);
  return NextResponse.json({ ok: true, id });
}
