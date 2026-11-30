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
    message = `[API] Masterpack too large: ~${tokens} tokens is over the ${failAt}-token hard limit → use --force to send it anyway, or lower the depth.`;
  } else if (warned) {
    message = `[API] Large masterpack: ~${tokens} tokens, above the ${warnAt}-token warning threshold.${tokens > failAt ? " Sending anyway because --force was set." : ""}`;
  } else {
    message = `[API] Masterpack is ~${tokens} tokens, within budget.`;
  }

  return { tokens, warnAt, failAt, warned, blocked, message };
}

export interface TokenBudgetTableInput {
  originalTokens: number;
  masterpackTokens: number;
  apiTargetTokens: number;
  warnAt: number;
  failAt: number;
}

function pad(value: string, width: number, align: "left" | "right" = "left"): string {
  if (value.length >= width) return value.slice(0, width);
  return align === "right" ? value.padStart(width) : value.padEnd(width);
}

export function formatTokenBudgetTable(input: TokenBudgetTableInput): string {
  const savings =
    input.originalTokens > 0
      ? Math.max(0, Math.round((1 - input.masterpackTokens / input.originalTokens) * 100))
      : 0;

  const rows: [string, string][] = [
    ["Original transcript", `${input.originalTokens.toLocaleString()} tokens`],
    ["Masterpack", `${input.masterpackTokens.toLocaleString()} tokens`],
    ["Saved", `${savings}%`],
    ["Depth target", `${input.apiTargetTokens.toLocaleString()} tokens`],
    ["Warn / hard limit", `${input.warnAt.toLocaleString()} / ${input.failAt.toLocaleString()}`],
  ];

  const labelWidth = Math.max(...rows.map(([label]) => label.length), 20);
  const valueWidth = Math.max(...rows.map(([, value]) => value.length), 22);
  const inner = labelWidth + 3 + valueWidth;
  const top = `┌${"─".repeat(inner + 2)}┐`;
  const bottom = `└${"─".repeat(inner + 2)}┘`;
  const divider = `├${"─".repeat(labelWidth + 2)}┬${"─".repeat(valueWidth + 2)}┤`;
  const title = `│ ${pad("TOKEN BUDGET", inner)} │`;

  const body = rows
    .map(
      ([label, value]) =>
        `│ ${pad(label, labelWidth)} │ ${pad(value, valueWidth, "right")} │`,
    )
    .join("\n");

  return [top, title, divider, body, bottom].join("\n");
}

