/** Cost of a provider call in micro-pounds (1 GBP = 1,000,000), from configured per-1k-token prices. */
export type TokenPrices = { inputMicroGbpPer1k: number; outputMicroGbpPer1k: number };

export function costMicroGbp(inputTokens: number, outputTokens: number, p: TokenPrices): number {
  return Math.ceil((inputTokens * p.inputMicroGbpPer1k + outputTokens * p.outputMicroGbpPer1k) / 1000);
}
