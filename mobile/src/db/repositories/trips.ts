import { and, asc, count, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import {
  categories,
  imageCutouts,
  products,
  purchases,
  receipts,
  stores,
  trips,
  type Purchase,
  type Receipt,
  type Store,
  type Trip,
} from "../schema";
import { now } from "../context";
import { trackDelete, trackInsert, trackUpdate } from "../outbox";
import { syncPantryForPurchase } from "./pantry";
import type { Db } from "../types";

export interface TripInput {
  storeId?: string | null;
  currency: string;
  budgetMinor?: number | null;
}

/**
 * Returns the active trip if one exists (a device runs one trip at a time),
 * otherwise starts a new one.
 */
export function startTrip(db: Db, input: TripInput): Trip {
  const active = getActiveTrip(db);
  if (active !== undefined) {
    return active;
  }
  return trackInsert(db, trips, {
    storeId: input.storeId ?? null,
    status: "active",
    startedAt: now(),
    endedAt: null,
    currency: input.currency,
    budgetMinor: input.budgetMinor ?? null,
    notes: null,
  });
}

export function getActiveTrip(db: Db): Trip | undefined {
  return db
    .select()
    .from(trips)
    .where(and(eq(trips.status, "active"), isNull(trips.deletedAt)))
    .orderBy(desc(trips.startedAt))
    .limit(1)
    .get();
}

export function completeTrip(db: Db, tripId: string): Trip | undefined {
  const trip = getTrip(db, tripId);
  if (trip === undefined || trip.status !== "active") {
    return undefined;
  }
  return trackUpdate(db, trips, tripId, {
    status: "completed",
    endedAt: now(),
  });
}

export function cancelTrip(db: Db, tripId: string): Trip | undefined {
  const trip = getTrip(db, tripId);
  if (trip === undefined || trip.status !== "active") {
    return undefined;
  }
  return trackUpdate(db, trips, tripId, {
    status: "cancelled",
    endedAt: now(),
  });
}

/** Undo for cancelTrip: the run is in progress again. */
export function reopenTrip(db: Db, tripId: string): Trip | undefined {
  const trip = getTrip(db, tripId);
  if (trip === undefined || trip.status !== "cancelled") {
    return undefined;
  }
  return trackUpdate(db, trips, tripId, { status: "active", endedAt: null });
}

/** Sets or clears (null) the budget of an active trip. */
export function setTripBudget(db: Db, tripId: string, budgetMinor: number | null): Trip | undefined {
  const trip = getTrip(db, tripId);
  if (trip === undefined || trip.status !== "active") {
    return undefined;
  }
  return trackUpdate(db, trips, tripId, { budgetMinor });
}

/**
 * Sets or clears (null) the optional trip notes. Unlike the budget this works
 * on finished trips too — the spec puts notes on the past-trip detail.
 */
export function setTripNotes(
  db: Db,
  tripId: string,
  notes: string | null,
): Trip | undefined {
  if (getTrip(db, tripId) === undefined) {
    return undefined;
  }
  const trimmed = notes?.trim() ?? "";
  return trackUpdate(db, trips, tripId, { notes: trimmed === "" ? null : trimmed });
}

export function getTrip(db: Db, id: string): Trip | undefined {
  return db
    .select()
    .from(trips)
    .where(and(eq(trips.id, id), isNull(trips.deletedAt)))
    .get();
}

export interface AddToTripInput {
  tripId: string;
  productId: string;
  storeId?: string | null;
  currency: string;
  shelfPriceMinor: number;
  expectedUnitPriceMinor?: number | null;
  quantity?: number;
  barcode?: string | null;
}

export interface AddToTripResult {
  purchase: Purchase;
  /** True when an existing line was found and quantity was incremented (spec: duplicate scans). */
  duplicate: boolean;
}

export function addProductToTrip(db: Db, input: AddToTripInput): AddToTripResult {
  return db.transaction((tx) => {
    const existing = tx
      .select()
      .from(purchases)
      .where(
        and(
          eq(purchases.tripId, input.tripId),
          eq(purchases.productId, input.productId),
          isNull(purchases.receiptId),
          isNull(purchases.deletedAt),
        ),
      )
      .limit(1)
      .get();

    if (existing !== undefined) {
      // The package snapshot stays as recorded on the first scan of this line.
      const updated = trackUpdate(tx, purchases, existing.id, {
        quantity: existing.quantity + (input.quantity ?? 1),
      });
      syncPantryForPurchase(tx, updated!, existing.quantity);
      return { purchase: updated!, duplicate: true };
    }

    // Snapshot the package details so a later product edit is detectable
    // (spec: package-size confirmation / detect possible product changes).
    const product = tx
      .select()
      .from(products)
      .where(eq(products.id, input.productId))
      .get();

    const purchase = trackInsert(tx, purchases, {
      productId: input.productId,
      tripId: input.tripId,
      storeId: input.storeId ?? null,
      receiptId: null,
      receiptLineId: null,
      currency: input.currency,
      quantity: input.quantity ?? 1,
      barcode: input.barcode ?? null,
      packageQuantity: product?.packageQuantity ?? null,
      packageSize: product?.packageSize ?? null,
      unit: product?.unit ?? null,
      shelfPriceMinor: input.shelfPriceMinor,
      unitPriceMinor: null,
      expectedUnitPriceMinor: input.expectedUnitPriceMinor ?? null,
      receiptUnitPriceMinor: null,
      receiptLineTotalMinor: null,
      discountMinor: null,
      finalPaidAmountMinor: null,
      taxAmountMinor: null,
      priceDiscrepancyMinor: null,
      purchasedAt: now(),
    });
    // Every confirmed purchase seeds its own pantry lot here — the one place
    // purchase rows are created.
    syncPantryForPurchase(tx, purchase, 0);
    return { purchase, duplicate: false };
  });
}

export function setPurchaseQuantity(
  db: Db,
  purchaseId: string,
  quantity: number,
): Purchase | undefined {
  if (quantity <= 0) {
    removePurchase(db, purchaseId);
    return undefined;
  }
  return db.transaction((tx) => {
    const existing = tx
      .select()
      .from(purchases)
      .where(eq(purchases.id, purchaseId))
      .get();
    const updated = trackUpdate(tx, purchases, purchaseId, { quantity });
    if (existing !== undefined) {
      syncPantryForPurchase(tx, updated!, existing.quantity);
    }
    return updated;
  });
}

export function removePurchase(db: Db, purchaseId: string): boolean {
  return db.transaction((tx) => {
    const existing = tx.select().from(purchases).where(eq(purchases.id, purchaseId)).get();
    const removed = trackDelete(tx, purchases, purchaseId);
    if (removed && existing !== undefined) {
      // Take back the units this line put in the pantry (never resurrects a
      // consumed lot; a lot that hits zero is tombstoned).
      syncPantryForPurchase(tx, { ...existing, quantity: 0 }, existing.quantity);
    }
    return removed;
  });
}

/**
 * Undo for removePurchase: puts the line back as a fresh row. Deletes are soft,
 * but sync rejects updates on a tombstone, so the row has to be inserted again.
 */
export function restorePurchase(db: Db, purchaseId: string): Purchase | undefined {
  return db.transaction((tx) => {
    const removed = tx
      .select()
      .from(purchases)
      .where(and(eq(purchases.id, purchaseId), isNotNull(purchases.deletedAt)))
      .get();
    if (removed === undefined) {
      return undefined;
    }
    // Re-adding the product before the undo leaves one live line: fold the
    // restored quantity back into it instead of ending up with two lines.
    const live = removed.tripId === null
      ? undefined
      : tx
          .select()
          .from(purchases)
          .where(
            and(
              eq(purchases.tripId, removed.tripId),
              eq(purchases.productId, removed.productId),
              isNull(purchases.receiptId),
              isNull(purchases.deletedAt),
            ),
          )
          .limit(1)
          .get();
    if (live !== undefined) {
      const merged = trackUpdate(tx, purchases, live.id, { quantity: live.quantity + removed.quantity });
      syncPantryForPurchase(tx, merged!, live.quantity);
      return merged;
    }
    const restored = trackInsert(tx, purchases, removed);
    // The remove took the units out of the old lot; the restored line (a new
    // row id) seeds a fresh lot of its own.
    syncPantryForPurchase(tx, restored, 0);
    return restored;
  });
}

export interface TripPurchaseLine
  extends Pick<
    Purchase,
    | "id"
    | "productId"
    | "quantity"
    | "currency"
    | "barcode"
    | "shelfPriceMinor"
    | "expectedUnitPriceMinor"
    | "priceDiscrepancyMinor"
  > {
  productName: string;
  productBrand: string | null;
  unit: string | null;
  packageSize: string | null;
  /** The photo snapped for this product during the trip, else the product photo, else null. */
  photoUri: string | null;
  /** Background-removed art for that photo, when this device made one. */
  cutout: { uri: string; width: number; height: number } | null;
}

/**
 * Purchases carry no image: a Snap item saves the photo on the price row
 * (prices.source_image_id) in the same save, so the line's photo is the
 * latest price photo for that product captured since the trip started.
 */
const chosenImage = (column: SQL) => sql<string | null>`coalesce(
  (select ${column} from prices p
     join images i on i.id = p.source_image_id and i.deleted_at is null
    where p.product_id = ${purchases.productId} and p.deleted_at is null
      and p.captured_at >= ${trips.startedAt}
    order by p.captured_at desc limit 1),
  (select ${column} from images i
    where i.id = ${products.photoImageId} and i.deleted_at is null))`;
const photoUri = chosenImage(sql`coalesce(i.thumbnail_uri, i.local_uri)`);
// Same image as photoUri, so a line's cutout always belongs to the photo it shows.
const photoImageId = chosenImage(sql`case when coalesce(i.thumbnail_uri, i.local_uri) is not null then i.id end`);

export function getTripPurchases(db: Db, tripId: string): TripPurchaseLine[] {
  return db
    .select({
      purchase: purchases,
      productName: products.name,
      productBrand: products.brand,
      unit: products.unit,
      packageSize: products.packageSize,
      photoUri,
      cutout: imageCutouts,
    })
    .from(purchases)
    .innerJoin(products, eq(products.id, purchases.productId))
    .innerJoin(trips, eq(trips.id, purchases.tripId))
    .leftJoin(imageCutouts, sql`${imageCutouts.imageId} = ${photoImageId}`)
    .where(and(eq(purchases.tripId, tripId), isNull(purchases.deletedAt)))
    .orderBy(purchases.createdAt)
    .all()
    .map((row) => ({
      id: row.purchase.id,
      productId: row.purchase.productId,
      quantity: row.purchase.quantity,
      currency: row.purchase.currency,
      barcode: row.purchase.barcode,
      shelfPriceMinor: row.purchase.shelfPriceMinor,
      expectedUnitPriceMinor: row.purchase.expectedUnitPriceMinor,
      priceDiscrepancyMinor: row.purchase.priceDiscrepancyMinor,
      productName: row.productName,
      productBrand: row.productBrand ?? null,
      unit: row.unit ?? null,
      packageSize: row.packageSize ?? null,
      photoUri: row.photoUri ?? null,
      cutout: row.cutout === null ? null : { uri: row.cutout.uri, width: row.cutout.width, height: row.cutout.height },
    }));
}

/** Running trip total in integer minor units. Pure; safe offline math. */
export function tripTotalMinor(lines: readonly TripPurchaseLine[]): number {
  return lines.reduce((sum, line) => sum + line.shelfPriceMinor * line.quantity, 0);
}

export interface TripSummaryLine extends Trip {
  storeName: string | null;
  purchaseCount: number;
  totalMinor: number;
}

export function listTrips(
  db: Db,
  options: { status?: Trip["status"]; limit?: number } = {},
): TripSummaryLine[] {
  const conditions = [isNull(trips.deletedAt)];
  if (options.status !== undefined) {
    conditions.push(eq(trips.status, options.status));
  }
  const tripRows = db
    .select()
    .from(trips)
    .where(and(...conditions))
    .orderBy(desc(trips.startedAt))
    .limit(options.limit ?? 50)
    .all();
  if (tripRows.length === 0) {
    return [];
  }

  const tripIds = tripRows.map((t) => t.id);
  const aggregates = new Map(
    db
      .select({
        tripId: purchases.tripId,
        purchaseCount: count(),
        totalMinor: sql<number>`coalesce(sum(${purchases.shelfPriceMinor} * ${purchases.quantity}), 0)`,
      })
      .from(purchases)
      .where(and(isNull(purchases.deletedAt), inArray(purchases.tripId, tripIds)))
      .groupBy(purchases.tripId)
      .all()
      .map((row) => [row.tripId, row]),
  );

  const storeIds = [
    ...new Set(tripRows.map((t) => t.storeId).filter((id): id is string => id !== null)),
  ];
  const storeNames = new Map(
    storeIds.length === 0
      ? []
      : db
          .select({ id: stores.id, name: stores.name })
          .from(stores)
          .where(and(inArray(stores.id, storeIds), isNull(stores.deletedAt)))
          .all()
          .map((row) => [row.id, row.name]),
  );

  return tripRows.map((trip) => {
    const aggregate = aggregates.get(trip.id);
    return {
      ...trip,
      storeName: trip.storeId === null ? null : (storeNames.get(trip.storeId) ?? null),
      purchaseCount: aggregate?.purchaseCount ?? 0,
      totalMinor: Number(aggregate?.totalMinor ?? 0),
    };
  });
}

export function getTripStore(db: Db, trip: Trip): Store | undefined {
  if (trip.storeId === null) {
    return undefined;
  }
  return db
    .select()
    .from(stores)
    .where(and(eq(stores.id, trip.storeId), isNull(stores.deletedAt)))
    .get();
}

export interface TripCategorySpend {
  categoryId: string | null;
  categoryName: string | null;
  totalMinor: number;
  lineCount: number;
  quantity: number;
}

export interface TripMostExpensiveItem {
  purchaseId: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
}

export interface TripSummary {
  trip: Trip;
  store: Store | null;
  currency: string | null;
  /** Distinct purchase lines on the trip. */
  lineCount: number;
  totalQuantity: number;
  totalMinor: number;
  /** Shelf price minus receipt price where the receipt charged less. */
  priceSavingsMinor: number;
  /** Discount lines printed on the trip's receipts. */
  discountMinor: number;
  totalSavingsMinor: number;
  /** Shelf price minus receipt price where the receipt charged more. */
  overchargeMinor: number;
  pricingDiscrepancyCount: number;
  mostExpensiveItem: TripMostExpensiveItem | null;
  spendingByCategory: TripCategorySpend[];
}

/**
 * The post-checkout summary the spec asks for: total spent, item count, total
 * savings, pricing discrepancies, most expensive item and spending by
 * category. Purchases are never aggregated across currencies — when the trip
 * carries a currency only its own purchases are counted.
 */
export function getTripSummary(db: Db, tripId: string): TripSummary | null {
  const trip = getTrip(db, tripId);
  if (trip === undefined) {
    return null;
  }

  const conditions = [eq(purchases.tripId, tripId), isNull(purchases.deletedAt)];
  if (trip.currency !== null) {
    conditions.push(eq(purchases.currency, trip.currency));
  }
  const lines = db
    .select({
      purchase: purchases,
      productName: products.name,
      categoryId: categories.id,
      categoryName: categories.name,
    })
    .from(purchases)
    .innerJoin(products, eq(products.id, purchases.productId))
    .leftJoin(categories, eq(categories.id, products.categoryId))
    .where(and(...conditions))
    .orderBy(asc(purchases.createdAt), asc(purchases.id))
    .all();

  let totalMinor = 0;
  let totalQuantity = 0;
  let priceSavingsMinor = 0;
  let overchargeMinor = 0;
  let pricingDiscrepancyCount = 0;
  let mostExpensiveItem: TripMostExpensiveItem | null = null;
  const byCategory = new Map<string, TripCategorySpend>();

  for (const row of lines) {
    const purchase = row.purchase;
    const lineTotalMinor = purchase.shelfPriceMinor * purchase.quantity;
    totalMinor += lineTotalMinor;
    totalQuantity += purchase.quantity;

    if (purchase.priceDiscrepancyMinor !== null && purchase.priceDiscrepancyMinor !== 0) {
      pricingDiscrepancyCount += 1;
      const delta = purchase.priceDiscrepancyMinor * purchase.quantity;
      if (delta > 0) {
        overchargeMinor += delta;
      } else {
        priceSavingsMinor += -delta;
      }
    }

    if (mostExpensiveItem === null || lineTotalMinor > mostExpensiveItem.lineTotalMinor) {
      mostExpensiveItem = {
        purchaseId: purchase.id,
        productId: purchase.productId,
        productName: row.productName,
        quantity: purchase.quantity,
        unitPriceMinor: purchase.shelfPriceMinor,
        lineTotalMinor,
      };
    }

    const key = row.categoryId ?? "";
    const bucket = byCategory.get(key);
    if (bucket === undefined) {
      byCategory.set(key, {
        categoryId: row.categoryId ?? null,
        categoryName: row.categoryName ?? null,
        totalMinor: lineTotalMinor,
        lineCount: 1,
        quantity: purchase.quantity,
      });
    } else {
      bucket.totalMinor += lineTotalMinor;
      bucket.lineCount += 1;
      bucket.quantity += purchase.quantity;
    }
  }

  const discountMinor = db
    .select({
      total: sql<number>`coalesce(sum(coalesce(${receipts.discountMinor}, 0)), 0)`,
    })
    .from(receipts)
    .where(and(eq(receipts.tripId, tripId), isNull(receipts.deletedAt)))
    .get()?.total;

  return {
    trip,
    store: getTripStore(db, trip) ?? null,
    currency: trip.currency,
    lineCount: lines.length,
    totalQuantity,
    totalMinor,
    priceSavingsMinor,
    discountMinor: Number(discountMinor ?? 0),
    totalSavingsMinor: priceSavingsMinor + Number(discountMinor ?? 0),
    overchargeMinor,
    pricingDiscrepancyCount,
    mostExpensiveItem,
    spendingByCategory: [...byCategory.values()].sort(
      (a, b) =>
        b.totalMinor - a.totalMinor ||
        (a.categoryId ?? "").localeCompare(b.categoryId ?? ""),
    ),
  };
}

export interface TripDetail {
  trip: Trip;
  store: Store | null;
  /** Purchased items, in the order they were scanned. */
  lines: TripPurchaseLine[];
  receipts: Receipt[];
  totalMinor: number;
  notes: string | null;
}

/** Past-trip detail: store, purchased items, receipts and optional notes. */
export function getTripDetail(db: Db, tripId: string): TripDetail | null {
  const trip = getTrip(db, tripId);
  if (trip === undefined) {
    return null;
  }
  const lines = getTripPurchases(db, tripId);
  return {
    trip,
    store: getTripStore(db, trip) ?? null,
    lines,
    receipts: db
      .select()
      .from(receipts)
      .where(and(eq(receipts.tripId, tripId), isNull(receipts.deletedAt)))
      .orderBy(desc(receipts.capturedAt))
      .all(),
    totalMinor: tripTotalMinor(lines),
    notes: trip.notes,
  };
}
