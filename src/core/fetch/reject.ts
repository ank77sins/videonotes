export class UnsupportedVideoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedVideoError";
  }
}

export const UNSUPPORTED_MESSAGE =
  "[FETCH] Unsupported video: this looks like music or has no usable speech → pick a talk, lecture or tutorial with captions.";

export function countWords(text: string): number {
  return (text.match(/[\p{L}\p{N}']+/gu) ?? []).length;
}

export function assertWithinLength(duration: number, maxVideoMinutes: number, allowLong = false): void {
  const limit = maxVideoMinutes * 60;
  if (limit > 0 && duration > limit && !allowLong) {
    const mins = Math.round(duration / 60);
    throw new UnsupportedVideoError(
      `[FETCH] Video is ${mins} min, over the ${maxVideoMinutes}-minute cap: very long videos blow the token and CPU budget → re-run with --allow-long (or raise maxVideoMinutes) if you really want it.`,
    );
  }
}

export function assertSupported(input: {
  category: string | null;
  duration: number;
  text: string;
}): void {
  const category = (input.category ?? "").toLowerCase();
  if (category === "music") {
    throw new UnsupportedVideoError(
      "[FETCH] Music video rejected: the category is Music, which has no study content → use a lecture, talk or tutorial instead.",
    );
  }

  const words = countWords(input.text);
  if (input.duration > 180 && words < 200) {
    throw new UnsupportedVideoError(
      `[FETCH] Too little speech: ${words} words over ${Math.round(input.duration / 60)} min → this is probably music or an ambient video; pick a spoken talk.`,
    );
  }

  if (words < 20) {
    throw new UnsupportedVideoError(
      `[FETCH] Transcript too short: only ${words} words of speech → the video is too short or the captions are broken; pick a longer talk.`,
    );
  }
}
