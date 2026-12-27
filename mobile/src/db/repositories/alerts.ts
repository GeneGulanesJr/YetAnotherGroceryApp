import { and, desc, eq, isNull } from "drizzle-orm";
import { priceAlerts, prices, products, type PriceAlert } from "../schema";
import { trackDelete, trackInsert, trackUpdate } from "../outbox";
import type { Db } from "../types";

/**
 * Price alerts (specs.md "Price alerts"): one target price per product and
 * currency. Whether an alert is "triggered" is never stored — it is derived
 * from the latest observed price, so it re-arms when the price moves.
 */

export interface PriceAlertInput {
  productId: string;
  currency: string;
  targetMinor: number;
}

export function getPriceAlert(
  db: Db,
  productId: string,
  currency: string,
): PriceAlert | undefined {
  return db
    .select()
    .from(priceAlerts)
    .where(
      and(
        eq(priceAlerts.productId, productId),
        eq(priceAlerts.currency, currency),
        isNull(priceAlerts.deletedAt),
      ),
    )
    .orderBy(desc(priceAlerts.updatedAt))
    .limit(1)
    .get();
}

/** Creates the alert, or retargets the live one for that product + currency. */
export function setPriceAlert(db: Db, input: PriceAlertInput): PriceAlert {
  const targetMinor = Math.trunc(input.targetMinor);
  if (!Number.isFinite(targetMinor) || targetMinor <= 0) {
    throw new Error("Target price must be greater than zero");
  }
  const existing = getPriceAlert(db, input.productId, input.currency);
  if (existing !== undefined) {
    return trackUpdate(db, priceAlerts, existing.id, { targetMinor })!;
  }
  return trackInsert(db, priceAlerts, {
    productId: input.productId,
    currency: input.currency,
    targetMinor,
  });
}

export function removePriceAlert(db: Db, id: string): boolean {
  return trackDelete(db, priceAlerts, id);
}

export interface PriceAlertLine extends PriceAlert {
  productName: string | null;
  latestMinor: number | null;
  triggered: boolean;
}

/** Alerts with the latest observed price, most likely to fire first. */
export function listPriceAlerts(db: Db): PriceAlertLine[] {
  const rows = db
    .select({ alert: priceAlerts, productName: products.name })
    .from(priceAlerts)
    .leftJoin(products, eq(products.id, priceAlerts.productId))
    .where(isNull(priceAlerts.deletedAt))
    .orderBy(desc(priceAlerts.updatedAt))
    .all();

  return rows
    .map((row) => {
      const latest = db
        .select({ regularPriceMinor: prices.regularPriceMinor })
        .from(prices)
        .where(
          and(
            eq(prices.productId, row.alert.productId),
            eq(prices.currency, row.alert.currency),
            isNull(prices.deletedAt),
          ),
        )
        .orderBy(desc(prices.capturedAt), desc(prices.id))
        .limit(1)
        .get();
      const latestMinor = latest?.regularPriceMinor ?? null;
      return {
        ...row.alert,
        productName: row.productName ?? null,
        latestMinor,
        triggered: latestMinor !== null && latestMinor <= row.alert.targetMinor,
      };
    })
    .sort((a, b) => Number(b.triggered) - Number(a.triggered));
}
