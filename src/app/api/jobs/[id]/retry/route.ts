import { NextResponse } from "next/server";
import { getJobRow } from "@/lib/db";
import { startJob } from "@/lib/jobs";
import { DEFAULT_OPTIONS, type LlmConfig, type PdfOptions, type TranscriptSegment } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const row = getJobRow(id);
  if (!row) return NextResponse.json({ ok: false, error: "Job not found." }, { status: 404 });

  let body: { llm?: LlmConfig } = {};
  try {
    body = (await req.json()) as { llm?: LlmConfig };
  } catch {
    body = {};
  }

  if (!row.segments) {
    return NextResponse.json(
      {
        ok: false,
        error: "This job predates retry support. Load the video again to generate it.",
      },
      { status: 409 },
    );
  }

  let segments: TranscriptSegment[];
  try {
    segments = JSON.parse(row.segments) as TranscriptSegment[];
  } catch {
    return NextResponse.json({ ok: false, error: "Stored transcript is unreadable." }, { status: 409 });
  }
  if (!Array.isArray(segments) || !segments.length) {
    return NextResponse.json({ ok: false, error: "Stored transcript is empty." }, { status: 409 });
  }

  let options: PdfOptions = { ...DEFAULT_OPTIONS };
  if (row.options) {
    try {
      options = { ...DEFAULT_OPTIONS, ...(JSON.parse(row.options) as Partial<PdfOptions>) };
    } catch {
      // keep defaults
    }
  }

  const meta = {
    videoId: row.videoId ?? "",
    title: row.title ?? "YouTube video",
    channel: row.channel ?? "Unknown channel",
    thumbnail: row.thumbnail ?? "",
    durationSeconds: row.duration ?? undefined,
    url: row.url,
  };

  const newId = startJob({
    meta,
    segments,
    options,
    llm: body.llm ?? { provider: "none" },
  });

  return NextResponse.json({ ok: true, id: newId });
}
