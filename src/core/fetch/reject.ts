export class UnsupportedVideoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedVideoError";
  }
}

export const UNSUPPORTED_MESSAGE =
  "This video appears to be music or has no usable captions. Not supported.";

export function countWords(text: string): number {
  return (text.match(/[\p{L}\p{N}']+/gu) ?? []).length;
}

export function assertSupported(input: {
  category: string | null;
  duration: number;
  text: string;
}): void {
  const category = (input.category ?? "").toLowerCase();
  if (category === "music") {
    throw new UnsupportedVideoError(UNSUPPORTED_MESSAGE);
  }

  const words = countWords(input.text);
  if (input.duration > 180 && words < 200) {
    throw new UnsupportedVideoError(UNSUPPORTED_MESSAGE);
  }

  if (words < 20) {
    throw new UnsupportedVideoError(UNSUPPORTED_MESSAGE);
  }
}
