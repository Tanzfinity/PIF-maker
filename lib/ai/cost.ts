/** Cost of a provider call in micro-pounds (1 GBP = 1,000,000), from configured per-1k-token prices. */
export type TokenPrices = { inputMicroGbpPer1k: number; outputMicroGbpPer1k: number };

export function costMicroGbp(inputTokens: number, outputTokens: number, p: TokenPrices): number {
  return Math.ceil((inputTokens * p.inputMicroGbpPer1k + outputTokens * p.outputMicroGbpPer1k) / 1000);
}

/**
 * Conservative upper bound on input tokens for a prompt of `chars` characters. Ordinary English
 * text is about 4 characters per token; 2 leaves room for numbers, symbols and non-Latin text.
 */
export const WORST_CASE_CHARS_PER_TOKEN = 2;

/**
 * Worst-case cost of one run, reserved against the monthly ceiling before the provider is called
 * (D25). The output can never exceed `maxOutputTokens` because the request caps it.
 */
export function worstCaseCostMicroGbp(promptChars: number, maxOutputTokens: number, p: TokenPrices): number {
  return costMicroGbp(Math.ceil(promptChars / WORST_CASE_CHARS_PER_TOKEN), maxOutputTokens, p);
}
