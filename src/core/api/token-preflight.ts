import { countTokens } from "../tokens";

export interface PreflightOptions {
  warnAt?: number;
  failAt?: number;
  force?: boolean;
}

export interface PreflightResult {
  tokens: number;
  warnAt: number;
  failAt: number;
  warned: boolean;
  blocked: boolean;
  message: string;
}

export const DEFAULT_WARN_TOKENS = 8000;
export const DEFAULT_FAIL_TOKENS = 16000;

export function preflightTokens(text: string, options: PreflightOptions = {}): PreflightResult {
  const warnAt = options.warnAt ?? DEFAULT_WARN_TOKENS;
  const failAt = options.failAt ?? DEFAULT_FAIL_TOKENS;
  const tokens = countTokens(text);

  const warned = tokens > warnAt;
  const blocked = tokens > failAt && !options.force;

  let message: string;
  if (blocked) {
    message = `Masterpack is ~${tokens} tokens, over the ${failAt}-token hard limit. Use --force to send it anyway.`;
  } else if (warned) {
    message = `Masterpack is ~${tokens} tokens, above the ${warnAt}-token warning threshold.${tokens > failAt ? " Sending anyway because --force was set." : ""}`;
  } else {
    message = `Masterpack is ~${tokens} tokens, within budget.`;
  }

  return { tokens, warnAt, failAt, warned, blocked, message };
}
