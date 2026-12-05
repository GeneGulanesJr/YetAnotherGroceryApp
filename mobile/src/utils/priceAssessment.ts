/**
 * Shelf-price assessment against a product's own price history
 * (specs.md: "Difference from historical average price", "Below / Average /
 * Above average", "Good deal indicator based on historical pricing").
 *
 * Pure and deterministic: every comparison is integer math on minor units, so
 * the same history always yields the same verdict on device and in tests.
 * No OCR involvement — the caller supplies the confirmed price.
 */

export type PriceVerdict = "below" | "average" | "above";

export interface PriceAssessmentInput {
  /** The candidate shelf price in integer minor units. */
  priceMinor: number;
  /** Historical shelf prices in the same currency, any order. */
  historyMinor: readonly number[];
}

export interface PriceAssessmentResult {
  priceMinor: number;
  observationCount: number;
  lowestPriceMinor: number;
  highestPriceMinor: number;
  averagePriceMinor: number;
  /** Candidate minus historical average; negative when the price is cheaper. */
  differenceFromAverageMinor: number;
  verdict: PriceVerdict;
  /** At or near the historical low. */
  goodDeal: boolean;
}

/** A price within this share of the average still reads as "average". */
export const AVERAGE_BAND_PERCENT = 5;

/** A price within this share above the historical low counts as a good deal. */
export const GOOD_DEAL_MARGIN_PERCENT = 2;

/**
 * Compares a candidate price against historical observations.
 * Returns null when there is no usable history (nothing to compare against).
 */
export function assessPriceAgainstHistory(
  input: PriceAssessmentInput,
): PriceAssessmentResult | null {
  const history = input.historyMinor.filter(
    (value) => Number.isFinite(value) && value > 0,
  );
  if (history.length === 0 || !Number.isFinite(input.priceMinor)) {
    return null;
  }

  const lowestPriceMinor = Math.min(...history);
  const highestPriceMinor = Math.max(...history);
  const total = history.reduce((sum, value) => sum + value, 0);
  const averagePriceMinor = Math.round(total / history.length);
  const priceMinor = Math.round(input.priceMinor);

  // Integer comparisons (×100) keep the band edges free of float drift.
  const verdict: PriceVerdict =
    priceMinor * 100 < averagePriceMinor * (100 - AVERAGE_BAND_PERCENT)
      ? "below"
      : priceMinor * 100 > averagePriceMinor * (100 + AVERAGE_BAND_PERCENT)
        ? "above"
        : "average";

  return {
    priceMinor,
    observationCount: history.length,
    lowestPriceMinor,
    highestPriceMinor,
    averagePriceMinor,
    differenceFromAverageMinor: priceMinor - averagePriceMinor,
    verdict,
    goodDeal: priceMinor * 100 <= lowestPriceMinor * (100 + GOOD_DEAL_MARGIN_PERCENT),
  };
}
