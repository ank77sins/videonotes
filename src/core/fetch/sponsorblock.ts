export interface SponsorRange {
  start: number;
  end: number;
  category: string;
}

const API = "https://sponsor.ajay.app/api/skipSegments";
const CATEGORIES = ["sponsor", "selfpromo", "intro"];

export async function getSponsorSegments(videoId: string, timeoutMs = 8000): Promise<SponsorRange[]> {
  const url = `${API}?videoID=${encodeURIComponent(videoId)}&categories=${encodeURIComponent(
    JSON.stringify(CATEGORIES),
  )}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return [];
    const data = (await res.json()) as { segment?: [number, number]; category?: string }[];
    if (!Array.isArray(data)) return [];
    return data
      .filter((item) => Array.isArray(item.segment) && item.segment.length === 2)
      .map((item) => ({
        start: Number(item.segment![0]),
        end: Number(item.segment![1]),
        category: item.category ?? "sponsor",
      }))
      .filter((range) => Number.isFinite(range.start) && Number.isFinite(range.end) && range.end > range.start);
  } catch {
    return [];
  }
}
