import { and, desc, eq, isNull } from "drizzle-orm";
import { prices, type Price } from "../schema";
import { now } from "../context";
import { trackInsert } from "../outbox";
import {
  assessPriceAgainstHistory,
  type PriceAssessmentResult,
} from "../../utils/priceAssessment";
import type { Db } from "../types";

export interface PriceInput {
  productId: string;
  storeId?: string | null;
  currency: string;
  regularPriceMinor: number;
  promotionalPriceMinor?: number | null;
  loyaltyPriceMinor?: number | null;
  expectedCheckoutPriceMinor?: number | null;
  minPromoQuantity?: number | null;
  taxIncluded?: boolean | null;
  sourceImageId?: string | null;
  capturedAt?: Date;
  ocrRawText?: string | null;
  ocrConfidence?: number | null;
}

export function recordPrice(db: Db, input: PriceInput): Price {
  return trackInsert(db, prices, {
    productId: input.productId,
    storeId: input.storeId ?? null,
    currency: input.currency,
    regularPriceMinor: input.regularPriceMinor,
    promotionalPriceMinor: input.promotionalPriceMinor ?? null,
    loyaltyPriceMinor: input.loyaltyPriceMinor ?? null,
    expectedCheckoutPriceMinor: input.expectedCheckoutPriceMinor ?? null,
    unitPriceMinor: null,
    unitPriceUnit: null,
    minPromoQuantity: input.minPromoQuantity ?? null,
    taxIncluded: input.taxIncluded === null || input.taxIncluded === undefined ? null : (input.taxIncluded ? 1 : 0),
    capturedAt: input.capturedAt ?? now(),
    sourceImageId: input.sourceImageId ?? null,
    ocrRawText: input.ocrRawText ?? null,
    ocrConfidence: input.ocrConfidence ?? null,
  });
}

/** Latest shelf-price observation for a product (optionally store-scoped). */
export function latestPriceForProduct(
  db: Db,
  productId: string,
  storeId?: string,
): Price | undefined {
  const conditions = [
    eq(prices.productId, productId),
    isNull(prices.deletedAt),
  ];
  if (storeId !== undefined) {
    conditions.push(eq(prices.storeId, storeId));
  }
  return db
    .select()
    .from(prices)
    .where(and(...conditions))
    .orderBy(desc(prices.capturedAt))
    .limit(1)
    .get();
}

export function priceHistoryForProduct(
  db: Db,
  productId: string,
  limit = 20,
): Price[] {
  return db
    .select()
    .from(prices)
    .where(and(eq(prices.productId, productId), isNull(prices.deletedAt)))
    .orderBy(desc(prices.capturedAt))
    .limit(limit)
    .all();
}

export interface ProductPriceStats {
  productId: string;
  currency: string;
  observationCount: number;
  lowestPriceMinor: number;
  highestPriceMinor: number;
  averagePriceMinor: number;
  /** Same value as the lowest price — the best price ever recorded. */
  bestPriceMinor: number;
  /** When that best price was first recorded. */
  bestPriceRecordedAt: Date;
  latestPriceMinor: number;
  latestCapturedAt: Date;
  previousPriceMinor: number | null;
  previousCapturedAt: Date | null;
  /** Latest minus previous observation; null when there is only one. */
  priceMovementMinor: number | null;
  /** Latest minus average — the "current price difference from average". */
  differenceFromAverageMinor: number;
}

export interface PriceStatsOptions {
  storeId?: string;
  /** Pins the currency; defaults to the latest observation's currency. */
  currency?: string;
}

/**
 * Library price stats for one product. Observations are never mixed across
 * currencies: when `currency` is omitted the latest observation's currency
 * wins and older observations in other currencies are ignored.
 */
export function getProductPriceStats(
  db: Db,
  productId: string,
  options: PriceStatsOptions = {},
): ProductPriceStats | null {
  const conditions = [eq(prices.productId, productId), isNull(prices.deletedAt)];
  if (options.storeId !== undefined) {
    conditions.push(eq(prices.storeId, options.storeId));
  }
  // Newest first; createdAt/id break ties so the result is deterministic.
  const rows = db
    .select()
    .from(prices)
    .where(and(...conditions))
    .orderBy(desc(prices.capturedAt), desc(prices.createdAt), desc(prices.id))
    .all();

  const currency = options.currency ?? rows[0]?.currency;
  if (currency === undefined) {
    return null;
  }
  const observations = rows.filter((row) => row.currency === currency);
  if (observations.length === 0) {
    return null;
  }

  const latest = observations[0];
  const previous = observations[1] ?? null;
  const lowestPriceMinor = Math.min(...observations.map((row) => row.regularPriceMinor));
  const highestPriceMinor = Math.max(...observations.map((row) => row.regularPriceMinor));
  const total = observations.reduce((sum, row) => sum + row.regularPriceMinor, 0);
  const averagePriceMinor = Math.round(total / observations.length);
  // Oldest observation that reached the low — "date best price was recorded".
  const bestPriceRecordedAt = observations
    .filter((row) => row.regularPriceMinor === lowestPriceMinor)
    .reduce((oldest, row) => (row.capturedAt < oldest ? row.capturedAt : oldest), latest.capturedAt);

  return {
    productId,
    currency,
    observationCount: observations.length,
    lowestPriceMinor,
    highestPriceMinor,
    averagePriceMinor,
    bestPriceMinor: lowestPriceMinor,
    bestPriceRecordedAt,
    latestPriceMinor: latest.regularPriceMinor,
    latestCapturedAt: latest.capturedAt,
    previousPriceMinor: previous === null ? null : previous.regularPriceMinor,
    previousCapturedAt: previous === null ? null : previous.capturedAt,
    priceMovementMinor:
      previous === null ? null : latest.regularPriceMinor - previous.regularPriceMinor,
    differenceFromAverageMinor: latest.regularPriceMinor - averagePriceMinor,
  };
}

/**
 * Verdict for a candidate shelf price against the product's own history
 * (spec: below / average / above + good-deal indicator). Returns null when
 * there is no history to compare against.
 */
export function assessProductPrice(
  db: Db,
  productId: string,
  priceMinor: number,
  options: PriceStatsOptions = {},
): PriceAssessmentResult | null {
  const conditions = [eq(prices.productId, productId), isNull(prices.deletedAt)];
  if (options.storeId !== undefined) {
    conditions.push(eq(prices.storeId, options.storeId));
  }
  const rows = db
    .select({ currency: prices.currency, regularPriceMinor: prices.regularPriceMinor })
    .from(prices)
    .where(and(...conditions))
    .orderBy(desc(prices.capturedAt), desc(prices.createdAt), desc(prices.id))
    .all();

  const currency = options.currency ?? rows[0]?.currency;
  if (currency === undefined) {
    return null;
  }
  const historyMinor = rows
    .filter((row) => row.currency === currency)
    .map((row) => row.regularPriceMinor);

  return assessPriceAgainstHistory({ priceMinor, historyMinor });
}
