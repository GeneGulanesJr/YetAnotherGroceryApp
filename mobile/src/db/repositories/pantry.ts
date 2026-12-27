import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import {
  pantryItems,
  products,
  purchases,
  type PantryItem,
  type Purchase,
} from "../schema";
import { now } from "../context";
import { trackDelete, trackInsert, trackUpdate } from "../outbox";
import type { Db, Executor } from "../types";

/**
 * Pantry inventory (specs.md "Pantry inventory"). One row per purchase lot, so
 * lots with different expiry dates never collapse into a single counter.
 * Consuming always takes from the earliest-expiring lot first (FEFO); a lot
 * that hits zero is tombstoned, and re-adding the product inserts a fresh row
 * (sync rejects updates on tombstones and inserts of existing ids).
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export interface PantryLotInput {
  productId: string;
  quantity?: number;
  /** Explicit use-by date. When omitted the product's shelf life fills it in. */
  expiresAt?: Date | null;
  purchasedAt?: Date;
}

export function addPantryLot(db: Db, input: PantryLotInput): PantryItem {
  const purchasedAt = input.purchasedAt ?? now();
  return trackInsert(db, pantryItems, {
    productId: input.productId,
    purchaseId: null,
    quantity: positiveQuantity(input.quantity ?? 1),
    expiresAt: input.expiresAt ?? deriveExpiry(db, input.productId, purchasedAt),
    purchasedAt,
  });
}

export function getPantryItem(db: Db, id: string): PantryItem | undefined {
  return db
    .select()
    .from(pantryItems)
    .where(and(eq(pantryItems.id, id), isNull(pantryItems.deletedAt)))
    .get();
}

/** Plain quantity edit on a domain column; zero (or less) tombstones the lot. */
export function setPantryLotQuantity(
  db: Db,
  id: string,
  quantity: number,
): PantryItem | undefined {
  if (quantity <= 0) {
    removePantryLot(db, id);
    return undefined;
  }
  return trackUpdate(db, pantryItems, id, { quantity: Math.trunc(quantity) });
}

export function setPantryLotExpiry(
  db: Db,
  id: string,
  expiresAt: Date | null,
): PantryItem | undefined {
  return trackUpdate(db, pantryItems, id, { expiresAt });
}

export function removePantryLot(db: Db, id: string): boolean {
  return trackDelete(db, pantryItems, id);
}

/**
 * Live lots in consumption order: soonest expiry first, undated lots last,
 * then oldest purchase so two lots dated the same day use the older one.
 */
export function pantryLotsFefo(db: Executor, productId?: string): PantryItem[] {
  const conditions = [isNull(pantryItems.deletedAt)];
  if (productId !== undefined) {
    conditions.push(eq(pantryItems.productId, productId));
  }
  return db
    .select()
    .from(pantryItems)
    .where(and(...conditions))
    .orderBy(
      sql`${pantryItems.expiresAt} is null`,
      asc(pantryItems.expiresAt),
      asc(pantryItems.purchasedAt),
      asc(pantryItems.id),
    )
    .all();
}

export interface ConsumeResult {
  /** Units actually taken off the pantry (0 when nothing was left). */
  consumed: number;
  /** Lots touched, in the order they were consumed. */
  lotIds: string[];
}

/** Decrements a product's pantry, earliest-expiring lot first. */
export function consumePantryProduct(
  db: Db,
  productId: string,
  count = 1,
): ConsumeResult {
  const wanted = positiveQuantity(count);
  return db.transaction((tx) => {
    let remaining = wanted;
    const lotIds: string[] = [];
    for (const lot of pantryLotsFefo(tx, productId)) {
      if (remaining === 0) {
        break;
      }
      const take = Math.min(lot.quantity, remaining);
      remaining -= take;
      lotIds.push(lot.id);
      if (lot.quantity - take <= 0) {
        trackDelete(tx, pantryItems, lot.id);
      } else {
        trackUpdate(tx, pantryItems, lot.id, { quantity: lot.quantity - take });
      }
    }
    return { consumed: wanted - remaining, lotIds };
  });
}

/**
 * Mirrors a purchase row's quantity change into the pantry. Called from the
 * one shared purchase write path (`addProductToTrip`, both the fresh line and
 * the duplicate-scan branch) and from `setPurchaseQuantity`, so a purchase
 * seeds exactly one lot and later quantity bumps grow that same lot instead of
 * double-counting.
 *
 * When the lot for that purchase is already gone (all consumed), a positive
 * delta starts a fresh row: tombstones are never resurrected.
 */
export function syncPantryForPurchase(
  tx: Executor,
  purchase: Purchase,
  previousQuantity: number,
): PantryItem | undefined {
  const delta = purchase.quantity - previousQuantity;
  if (delta === 0) {
    return undefined;
  }
  const lot = tx
    .select()
    .from(pantryItems)
    .where(and(eq(pantryItems.purchaseId, purchase.id), isNull(pantryItems.deletedAt)))
    .orderBy(asc(pantryItems.createdAt), asc(pantryItems.id))
    .get();

  if (delta > 0) {
    if (lot !== undefined) {
      return trackUpdate(tx, pantryItems, lot.id, { quantity: lot.quantity + delta });
    }
    return trackInsert(tx, pantryItems, {
      productId: purchase.productId,
      purchaseId: purchase.id,
      quantity: delta,
      expiresAt: deriveExpiry(tx, purchase.productId, purchase.purchasedAt),
      purchasedAt: purchase.purchasedAt,
    });
  }

  // The line shrank: give the units back from its own lot, never below zero.
  if (lot === undefined) {
    return undefined;
  }
  const left = lot.quantity + delta;
  if (left <= 0) {
    trackDelete(tx, pantryItems, lot.id);
    return undefined;
  }
  return trackUpdate(tx, pantryItems, lot.id, { quantity: left });
}

export interface PantryLine {
  productId: string;
  productName: string;
  /** SUM(quantity) across live lots. */
  totalQuantity: number;
  /** Soonest known use-by date across live lots; null when no lot is dated. */
  expiresAt: Date | null;
  lotCount: number;
}

/** Inventory list: one line per product, soonest-expiring first, undated last. */
export function listPantry(db: Db): PantryLine[] {
  return db
    .select({
      productId: pantryItems.productId,
      productName: products.name,
      totalQuantity: sql<number>`coalesce(sum(${pantryItems.quantity}), 0)`,
      expiresAt: sql<number | null>`min(${pantryItems.expiresAt})`,
      lotCount: count(),
    })
    .from(pantryItems)
    .innerJoin(products, eq(products.id, pantryItems.productId))
    .where(isNull(pantryItems.deletedAt))
    .groupBy(pantryItems.productId, products.name)
    .having(sql`coalesce(sum(${pantryItems.quantity}), 0) > 0`)
    .orderBy(
      sql`min(${pantryItems.expiresAt}) is null`,
      asc(sql`min(${pantryItems.expiresAt})`),
      asc(products.name),
      asc(pantryItems.productId),
    )
    .all()
    .map((row) => ({
      productId: row.productId,
      productName: row.productName,
      totalQuantity: Number(row.totalQuantity),
      expiresAt: row.expiresAt === null ? null : new Date(Number(row.expiresAt)),
      lotCount: Number(row.lotCount),
    }));
}

export interface RestockSuggestion {
  productId: string;
  productName: string;
  /** Mean gap between purchases, in days. */
  cadenceDays: number;
  daysSinceLast: number;
  overdue: boolean;
}

/**
 * Personalized recommendations (specs.md "Personalized recommendations"):
 * products bought often enough to have a rhythm, most overdue first, and only
 * those with nothing left in the pantry.
 */
export function dueForRestock(db: Db, limit = 5): RestockSuggestion[] {
  const rows = db
    .select({
      productId: purchases.productId,
      productName: products.name,
      purchaseCount: count(),
      firstAt: sql<number>`min(${purchases.purchasedAt})`,
      lastAt: sql<number>`max(${purchases.purchasedAt})`,
    })
    .from(purchases)
    .innerJoin(products, eq(products.id, purchases.productId))
    .where(isNull(purchases.deletedAt))
    .groupBy(purchases.productId, products.name)
    .having(sql`count(*) >= 2`)
    .all();

  const inPantry = new Set(pantryLotsFefo(db).map((lot) => lot.productId));
  const nowMs = now().getTime();
  const suggestions: RestockSuggestion[] = [];
  for (const row of rows) {
    if (inPantry.has(row.productId)) {
      continue;
    }
    const purchasesCount = Number(row.purchaseCount);
    const first = Number(row.firstAt);
    const last = Number(row.lastAt);
    const cadenceMs = (last - first) / (purchasesCount - 1);
    if (cadenceMs <= 0) {
      continue;
    }
    const cadenceDays = Math.round(cadenceMs / DAY_MS);
    if (cadenceDays < 1) {
      continue; // Same-day repeats are one shopping run, not a rhythm.
    }
    const daysSinceLast = Math.floor((nowMs - last) / DAY_MS);
    if (daysSinceLast < cadenceDays) {
      continue;
    }
    suggestions.push({
      productId: row.productId,
      productName: row.productName,
      cadenceDays,
      daysSinceLast,
      overdue: true,
    });
  }
  return suggestions
    .sort((a, b) => b.daysSinceLast - b.cadenceDays - (a.daysSinceLast - a.cadenceDays))
    .slice(0, limit);
}

/** Expiry a new lot gets on its own: purchasedAt + the product's shelf life. */
function deriveExpiry(db: Executor, productId: string, purchasedAt: Date): Date | null {
  const row = db
    .select({ shelfLifeDays: products.shelfLifeDays })
    .from(products)
    .where(eq(products.id, productId))
    .get();
  const days = row?.shelfLifeDays ?? null;
  if (days === null || days <= 0) {
    return null;
  }
  return new Date(purchasedAt.getTime() + days * DAY_MS);
}

function positiveQuantity(value: number): number {
  return Math.max(1, Math.trunc(value));
}
