import { NextResponse } from "next/server";
import { complete, isConfigured } from "@/lib/llm";
import { detectCategory } from "@/lib/study/question-bank";
import { guessSubjectLocal, tidySubject } from "@/lib/study/subject";
import type { LlmConfig } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Body {
  title?: string;
  channel?: string;
  excerpt?: string;
  llm?: LlmConfig;
}

function parseSubject(raw: string): string {
  const cleaned = raw
    .replace(/^```[a-z]*/i, "")
    .replace(/```$/i, "")
    .replace(/^(subject|answer)\s*[:\-]\s*/i, "")
    .split(/\n/)[0]
    .replace(/["'`.]/g, "")
    .trim();
  return cleaned.slice(0, 120);
}

export async function POST(req: Request) {
  let body: Body;
  try {
    body = (await req.json()) as Body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request body." }, { status: 400 });
  }

  const title = body.title?.trim() ?? "";
  const channel = body.channel?.trim() ?? "";
  const excerpt = body.excerpt?.trim() ?? "";
  const local = guessSubjectLocal(title, channel, excerpt);

  const llm = body.llm;
  if (llm && isConfigured(llm)) {
    try {
      const reply = await complete(
        llm,
        [
          {
            role: "system",
            content:
              "You name the academic subject of a YouTube lecture. " +
              "Use the conventional course name a student would recognise (for an Indian constitution lecture say \"Indian Polity\", not \"Political Science\"). " +
              "Reply with the subject only, 2-6 words, no explanation.",
          },
          {
            role: "user",
            content: `Title: ${title}\nChannel: ${channel}\nTranscript start: ${excerpt.slice(0, 1200)}`,
          },
        ],
        { temperature: 0, maxTokens: 24, timeoutMs: 12000 },
      );
      const subject = tidySubject(parseSubject(reply));
      if (subject) {
        return NextResponse.json({
          ok: true,
          subject,
          category: detectCategory(subject),
          local: false,
        });
      }
    } catch {
      // fall through to the local guess
    }
  }

  return NextResponse.json({ ok: true, ...local });
}
