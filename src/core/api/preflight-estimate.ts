export interface PreflightEstimate {
  chunkCount: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  estimatedCostUsd: number;
  perChunk: {
    inputTokens: number;
    outputTokens: number;
  };
}

export function estimateJob(
  totalDurationSec: number,
  chunkMinutes: number,
  modelInputRate: number,
  modelOutputRate: number,
): PreflightEstimate {
  const chunkCount = Math.max(1, Math.ceil(totalDurationSec / (chunkMinutes * 60)));

  const wordsPerMinute = 150;
  const wordsPerChunk = chunkMinutes * wordsPerMinute;
  const tokensPerWord = 1.3;
  const rawTokensPerChunk = wordsPerChunk * tokensPerWord;

  const masterpackTokensPerChunk = Math.round(rawTokensPerChunk * 0.2);
  const outputTokensPerChunk = Math.round(masterpackTokensPerChunk * 0.5);

  const totalInput = masterpackTokensPerChunk * chunkCount;
  const totalOutput = outputTokensPerChunk * chunkCount;
  const cost =
    (totalInput / 1_000_000) * modelInputRate +
    (totalOutput / 1_000_000) * modelOutputRate;

  return {
    chunkCount,
    estimatedInputTokens: totalInput,
    estimatedOutputTokens: totalOutput,
    estimatedCostUsd: cost,
    perChunk: {
      inputTokens: masterpackTokensPerChunk,
      outputTokens: outputTokensPerChunk,
    },
  };
}
