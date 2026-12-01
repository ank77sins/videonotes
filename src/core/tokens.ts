import { getEncoding, type Tiktoken } from "js-tiktoken";

let encoder: Tiktoken | null = null;
let encoderFailed = false;

function getEncoder(): Tiktoken | null {
  if (encoder) return encoder;
  if (encoderFailed) return null;
  try {
    encoder = getEncoding("cl100k_base");
    return encoder;
  } catch {
    encoderFailed = true;
    return null;
  }
}

export function countTokens(text: string): number {
  const enc = getEncoder();
  if (!enc) return Math.ceil(text.length / 4);
  try {
    return enc.encode(text).length;
  } catch {
    return Math.ceil(text.length / 4);
  }
}

export function freeEncoder(): void {
  encoder = null;
}
