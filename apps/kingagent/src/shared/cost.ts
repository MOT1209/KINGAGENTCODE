// Cost estimates come only from prices the user entered: KingAgent has no price list of its own,
// and a wrong built-in price would make the limit lie.

/** US dollars per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
}

export const priceKey = (providerId: string, model: string): string => `${providerId}/${model}`;

export const costOf = (tokens: { input: number; output: number }, price: ModelPrice): number => (tokens.input * price.input + tokens.output * price.output) / 1_000_000;

export const formatCost = (usd: number): string => `$${usd > 0 && usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;
