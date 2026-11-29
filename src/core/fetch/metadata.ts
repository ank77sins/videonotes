import { ytdlpJson } from "@/lib/youtube/ytdlp";
import { canonicalUrl } from "@/lib/youtube/url";
import type { Chapter } from "../types";

export interface VideoMetadata {
  title: string;
  channel: string;
  description: string;
  category: string | null;
  thumbnail: string;
  duration: number;
  chapters: Chapter[];
}

const FALLBACK_TIMEOUT_MS = 15000;

function toChapter(raw: unknown): Chapter | null {
  if (!raw || typeof raw !== "object") return null;
  const item = raw as Record<string, unknown>;
  const start = Number(item.start_time);
  const end = Number(item.end_time);
  const title = typeof item.title === "string" ? item.title.trim() : "";
  if (!Number.isFinite(start) || !title) return null;
  return {
    title,
    start_time: start,
    end_time: Number.isFinite(end) ? end : start,
  };
}

export function chaptersFromDescription(description: string, duration: number): Chapter[] {
  if (!description) return [];
  const lines = description.split(/\r?\n/);
  const found: Chapter[] = [];

  for (const line of lines) {
    const match = line.match(/^\s*(?:[-*\u2022]\s*)?(\d{1,2}):(\d{2})(?::(\d{2}))?\s*[-–—:)]?\s*(.+)$/);
    if (!match) continue;
    const hasHours = match[3] !== undefined;
    const start = hasHours
      ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
      : Number(match[1]) * 60 + Number(match[2]);
    const title = match[4].replace(/[|·]\s*$/, "").trim();
    if (!title || title.length < 2 || title.length > 120) continue;
    found.push({ title, start_time: start, end_time: start });
  }

  if (found.length < 3) return [];

  const sorted = found
    .filter((chapter, index, all) => all.findIndex((c) => c.start_time === chapter.start_time) === index)
    .sort((a, b) => a.start_time - b.start_time);

  for (let i = 0; i < sorted.length; i++) {
    sorted[i].end_time = i + 1 < sorted.length ? sorted[i + 1].start_time : duration;
  }

  return sorted.filter((chapter, index, all) => index === 0 || chapter.end_time > chapter.start_time);
}

interface OEmbed {
  title?: string;
  author_name?: string;
  thumbnail_url?: string;
}

async function oembed(videoId: string, timeoutMs: number): Promise<OEmbed | null> {
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(canonicalUrl(videoId))}&format=json`,
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!res.ok) return null;
    return (await res.json()) as OEmbed;
  } catch {
    return null;
  }
}

async function oembedFallback(videoId: string, timeoutMs?: number): Promise<VideoMetadata | null> {
  const data = await oembed(videoId, timeoutMs ?? FALLBACK_TIMEOUT_MS);
  if (!data?.title) return null;
  return {
    title: data.title,
    channel: data.author_name ?? "Unknown channel",
    description: "",
    category: null,
    thumbnail: data.thumbnail_url ?? `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    duration: 0,
    chapters: [],
  };
}

export async function getMetadata(
  videoId: string,
  options: { timeoutMs?: number } = {},
): Promise<VideoMetadata | null> {
  const url = canonicalUrl(videoId);
  try {
    const raw = await ytdlpJson(
      url,
      { noWarnings: true, noPlaylist: true },
      options.timeoutMs ?? FALLBACK_TIMEOUT_MS,
    );
    if (!raw || typeof raw !== "object") return oembedFallback(videoId, options.timeoutMs);

    const duration = Number(raw.duration) || 0;
    const description = typeof raw.description === "string" ? raw.description : "";
    const ytChapters = Array.isArray(raw.chapters)
      ? (raw.chapters.map(toChapter).filter(Boolean) as Chapter[])
      : [];

    const chapters = ytChapters.length
      ? ytChapters.map((chapter, index, all) => ({
          ...chapter,
          end_time:
            chapter.end_time > chapter.start_time
              ? chapter.end_time
              : all[index + 1]?.start_time ?? duration,
        }))
      : chaptersFromDescription(description, duration);

    return {
      title: typeof raw.title === "string" ? raw.title : `YouTube video ${videoId}`,
      channel: typeof raw.channel === "string" ? raw.channel : "Unknown channel",
      description,
      category: typeof raw.categories?.[0] === "string" ? raw.categories[0] : (raw.category ?? null),
      thumbnail: typeof raw.thumbnail === "string" ? raw.thumbnail : `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
      duration,
      chapters,
    };
  } catch {
    return oembedFallback(videoId, options.timeoutMs);
  }
}
