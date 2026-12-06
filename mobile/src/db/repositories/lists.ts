import { and, asc, count, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  prices,
  products,
  purchases,
  shoppingListItems,
  shoppingLists,
  stores,
  trips,
  type ShoppingList,
  type ShoppingListItem,
  type Trip,
} from "../schema";
import { now } from "../context";
import { trackDelete, trackInsert, trackUpdate } from "../outbox";
import { getActiveTrip } from "./trips";
import { getDefaultCurrency } from "./meta";
import type { Db } from "../types";

export interface ListInput {
  name: string;
  storeId?: string | null;
  currency?: string | null;
}

export function createList(db: Db, input: ListInput): ShoppingList {
  return trackInsert(db, shoppingLists, {
    name: input.name.trim(),
    storeId: input.storeId ?? null,
    currency: input.currency ?? null,
    estimatedTotalMinor: null,
    tripId: null,
  });
}

export function renameList(db: Db, id: string, name: string): ShoppingList | undefined {
  return trackUpdate(db, shoppingLists, id, { name: name.trim() });
}

export function deleteList(db: Db, id: string): boolean {
  const list = getList(db, id);
  if (list === undefined) {
    return false;
  }
  return db.transaction((tx) => {
    for (const item of listItems(db, id)) {
      trackDelete(tx, shoppingListItems, item.id);
    }
    return trackDelete(tx, shoppingLists, id);
  });
}

export function getList(db: Db, id: string): ShoppingList | undefined {
  return db
    .select()
    .from(shoppingLists)
    .where(and(eq(shoppingLists.id, id), isNull(shoppingLists.deletedAt)))
    .get();
}

export interface ListItemInput {
  listId: string;
  productId?: string | null;
  name?: string | null;
  quantity?: number;
  unit?: string | null;
  estimatedPriceMinor?: number | null;
  currency?: string | null;
}

export function addListItem(db: Db, input: ListItemInput): ShoppingListItem {
  if (
    (input.productId === null || input.productId === undefined) &&
    (input.name === null || input.name === undefined || input.name.trim() === "")
  ) {
    throw new Error("List item needs a product or a free-text name");
  }
  return trackInsert(db, shoppingListItems, {
    listId: input.listId,
    productId: input.productId ?? null,
    name: input.name?.trim() || null,
    quantity: input.quantity ?? 1,
    unit: input.unit ?? null,
    purchased: 0,
    storeId: null,
    currency: input.currency ?? null,
    estimatedPriceMinor: input.estimatedPriceMinor ?? null,
  });
}

export function removeListItem(db: Db, itemId: string): boolean {
  return trackDelete(db, shoppingListItems, itemId);
}

export function setListItemQuantity(
  db: Db,
  itemId: string,
  quantity: number,
): ShoppingListItem | undefined {
  if (quantity <= 0) {
    removeListItem(db, itemId);
    return undefined;
  }
  return trackUpdate(db, shoppingListItems, itemId, { quantity });
}

export function setListItemPurchased(
  db: Db,
  itemId: string,
  purchased: boolean,
): ShoppingListItem | undefined {
  return trackUpdate(db, shoppingListItems, itemId, { purchased: purchased ? 1 : 0 });
}

export interface ListItemLine extends ShoppingListItem {
  productName: string | null;
}

export function listItems(db: Db, listId: string): ListItemLine[] {
  return db
    .select({ item: shoppingListItems, productName: products.name })
    .from(shoppingListItems)
    .leftJoin(products, eq(products.id, shoppingListItems.productId))
    .where(
      and(eq(shoppingListItems.listId, listId), isNull(shoppingListItems.deletedAt)),
    )
    .orderBy(asc(shoppingListItems.createdAt))
    .all()
    .map((row) => ({ ...row.item, productName: row.productName ?? null }));
}

export interface ListSummaryLine extends ShoppingList {
  itemCount: number;
  openCount: number;
  estimatedTotalMinor: number;
}

export function listLists(db: Db): ListSummaryLine[] {
  const listRows = db
    .select()
    .from(shoppingLists)
    .where(isNull(shoppingLists.deletedAt))
    .orderBy(desc(shoppingLists.updatedAt))
    .all();
  if (listRows.length === 0) {
    return [];
  }

  const listIds = listRows.map((l) => l.id);
  const aggregates = new Map(
    db
      .select({
        listId: shoppingListItems.listId,
        itemCount: count(),
        openCount: sql<number>`sum(case when ${shoppingListItems.purchased} = 0 then 1 else 0 end)`,
        estimatedTotalMinor: sql<number>`coalesce(sum(coalesce(${shoppingListItems.estimatedPriceMinor}, 0) * ${shoppingListItems.quantity}), 0)`,
      })
      .from(shoppingListItems)
      .where(
        and(
          isNull(shoppingListItems.deletedAt),
          inArray(shoppingListItems.listId, listIds),
        ),
      )
      .groupBy(shoppingListItems.listId)
      .all()
      .map((row) => [row.listId, row]),
  );

  return listRows.map((list) => {
    const aggregate = aggregates.get(list.id);
    return {
      ...list,
      itemCount: aggregate?.itemCount ?? 0,
      openCount: Number(aggregate?.openCount ?? 0),
      estimatedTotalMinor: Number(aggregate?.estimatedTotalMinor ?? 0),
    };
  });
}

/**
 * Converts a list into a shopping trip: the trip inherits the list's store
 * and currency, and the list is linked to the trip. Items stay as a
 * checklist; purchases are recorded by scanning during the trip.
 */
export function convertListToTrip(
  db: Db,
  listId: string,
): { trip: Trip; list: ShoppingList } | null {
  const list = getList(db, listId);
  if (list === undefined) {
    return null;
  }
  if (getActiveTrip(db) !== undefined) {
    throw new Error("An active trip already exists; complete or cancel it first");
  }
  return db.transaction((tx) => {
    const trip = trackInsert(tx, trips, {
      storeId: list.storeId,
      status: "active",
      startedAt: now(),
      endedAt: null,
      currency: list.currency,
      budgetMinor: null,
      notes: null,
    });
    const updated = trackUpdate(tx, shoppingLists, listId, { tripId: trip.id });
    return { trip, list: updated! };
  });
}

export interface QuantitySuggestion {
  productId: string;
  purchaseCount: number;
  totalQuantity: number;
  averageQuantity: number;
  /** Mean quantity rounded to a whole number, never below one. */
  suggestedQuantity: number;
}

/** Suggested list quantity derived from the product's purchase history. */
export function suggestQuantityForProduct(
  db: Db,
  productId: string,
): QuantitySuggestion {
  const row = db
    .select({
      purchaseCount: sql<number>`count(*)`,
      totalQuantity: sql<number>`coalesce(sum(${purchases.quantity}), 0)`,
    })
    .from(purchases)
    .where(and(eq(purchases.productId, productId), isNull(purchases.deletedAt)))
    .get();

  const purchaseCount = Number(row?.purchaseCount ?? 0);
  const totalQuantity = Number(row?.totalQuantity ?? 0);
  const averageQuantity =
    purchaseCount === 0 ? 0 : Math.round((totalQuantity / purchaseCount) * 100) / 100;

  return {
    productId,
    purchaseCount,
    totalQuantity,
    averageQuantity,
    suggestedQuantity: Math.max(1, Math.round(averageQuantity)),
  };
}

export interface ProductSuggestion {
  productId: string;
  productName: string;
  brand: string | null;
  unit: string | null;
  purchaseCount: number;
  lastPurchasedAt: Date;
  averageQuantity: number;
  suggestedQuantity: number;
  estimatedPriceMinor: number | null;
  currency: string | null;
}

export interface SuggestProductsOptions {
  /** Exclude products already on this list; omitted → exclude products on any live list. */
  listId?: string;
  limit?: number;
  minPurchases?: number;
  storeId?: string;
}

/**
 * Frequently purchased products that are not on a list yet (spec: "Automatically
 * suggest frequently purchased products"). Most frequent first, then most
 * recently purchased.
 */
export function suggestFrequentProducts(
  db: Db,
  options: SuggestProductsOptions = {},
): ProductSuggestion[] {
  const conditions = [isNull(purchases.deletedAt)];
  if (options.storeId !== undefined) {
    conditions.push(eq(purchases.storeId, options.storeId));
  }

  const rows = db
    .select({
      productId: purchases.productId,
      purchaseCount: sql<number>`count(*)`,
      lastPurchasedAt: sql<number>`max(${purchases.purchasedAt})`,
    })
    .from(purchases)
    .where(and(...conditions))
    .groupBy(purchases.productId)
    .having(sql`count(*) >= ${options.minPurchases ?? 2}`)
    .orderBy(
      desc(sql`count(*)`),
      desc(sql`max(${purchases.purchasedAt})`),
      purchases.productId,
    )
    .all();

  const onList = new Set(
    db
      .select({ productId: shoppingListItems.productId })
      .from(shoppingListItems)
      .where(
        and(
          isNull(shoppingListItems.deletedAt),
          eq(shoppingListItems.purchased, 0),
          options.listId === undefined
            ? sql`1 = 1`
            : eq(shoppingListItems.listId, options.listId),
        ),
      )
      .all()
      .map((row) => row.productId)
      .filter((id): id is string => id !== null),
  );

  const suggestions: ProductSuggestion[] = [];
  for (const row of rows) {
    if (onList.has(row.productId)) {
      continue;
    }
    const product = db
      .select()
      .from(products)
      .where(
        and(
          eq(products.id, row.productId),
          isNull(products.deletedAt),
          isNull(products.archivedAt),
        ),
      )
      .get();
    if (product === undefined) {
      continue;
    }
    const latest = db
      .select({ currency: prices.currency, minor: prices.regularPriceMinor })
      .from(prices)
      .where(and(eq(prices.productId, product.id), isNull(prices.deletedAt)))
      .orderBy(desc(prices.capturedAt), desc(prices.id))
      .limit(1)
      .get();
    const quantity = suggestQuantityForProduct(db, product.id);

    suggestions.push({
      productId: product.id,
      productName: product.name,
      brand: product.brand,
      unit: product.unit,
      purchaseCount: Number(row.purchaseCount),
      lastPurchasedAt: new Date(Number(row.lastPurchasedAt)),
      averageQuantity: quantity.averageQuantity,
      suggestedQuantity: quantity.suggestedQuantity,
      estimatedPriceMinor: latest?.minor ?? null,
      currency: latest?.currency ?? null,
    });
    if (suggestions.length >= (options.limit ?? 10)) {
      break;
    }
  }
  return suggestions;
}

export interface ListStoreEstimate {
  /** null = "latest recorded price, any store" baseline. */
  storeId: string | null;
  storeName: string | null;
  currency: string;
  estimatedTotalMinor: number;
  pricedItemCount: number;
  unpricedItemCount: number;
  /** True when every product-backed line could be priced. */
  complete: boolean;
}

export interface EstimateListTotalOptions {
  /** A store only prices a line with at least this many purchases of that product. */
  minPurchasesPerProduct?: number;
}

/**
 * Estimated list total. The baseline entry uses each product's latest recorded
 * shelf price; store entries use that store's purchase history and only appear
 * when the history is deep enough (spec: "Display estimated total by store when
 * enough purchase history exists"). Totals never mix currencies.
 */
export function estimateListTotalByStore(
  db: Db,
  listId: string,
  options: EstimateListTotalOptions = {},
): ListStoreEstimate[] {
  const list = getList(db, listId);
  if (list === undefined) {
    return [];
  }
  const currency = list.currency ?? getDefaultCurrency(db);
  const items = listItems(db, listId).filter((item) => item.productId !== null);
  const productIds = [...new Set(items.map((item) => item.productId!))];
  const minPurchases = options.minPurchasesPerProduct ?? 2;

  const baseline: ListStoreEstimate = {
    storeId: null,
    storeName: null,
    currency,
    estimatedTotalMinor: 0,
    pricedItemCount: 0,
    unpricedItemCount: 0,
    complete: false,
  };
  for (const item of items) {
    const latest = db
      .select({ minor: prices.regularPriceMinor })
      .from(prices)
      .where(
        and(
          eq(prices.productId, item.productId!),
          eq(prices.currency, currency),
          isNull(prices.deletedAt),
        ),
      )
      .orderBy(desc(prices.capturedAt), desc(prices.id))
      .limit(1)
      .get();
    if (latest === undefined) {
      baseline.unpricedItemCount += 1;
      continue;
    }
    baseline.estimatedTotalMinor += latest.minor * item.quantity;
    baseline.pricedItemCount += 1;
  }
  baseline.complete = baseline.unpricedItemCount === 0;

  const estimates: ListStoreEstimate[] = [];
  if (productIds.length > 0) {
    const storeRows = db
      .selectDistinct({ storeId: purchases.storeId })
      .from(purchases)
      .where(
        and(
          inArray(purchases.productId, productIds),
          eq(purchases.currency, currency),
          isNull(purchases.deletedAt),
          sql`${purchases.storeId} is not null`,
        ),
      )
      .all();

    for (const { storeId } of storeRows) {
      if (storeId === null) {
        continue;
      }
      const estimate: ListStoreEstimate = {
        storeId,
        storeName:
          db
            .select({ name: stores.name })
            .from(stores)
            .where(and(eq(stores.id, storeId), isNull(stores.deletedAt)))
            .get()?.name ?? null,
        currency,
        estimatedTotalMinor: 0,
        pricedItemCount: 0,
        unpricedItemCount: 0,
        complete: false,
      };
      for (const item of items) {
        const row = db
          .select({
            minor: purchases.shelfPriceMinor,
            purchaseCount: sql<number>`count(*)`,
          })
          .from(purchases)
          .where(
            and(
              eq(purchases.productId, item.productId!),
              eq(purchases.storeId, storeId),
              eq(purchases.currency, currency),
              isNull(purchases.deletedAt),
            ),
          )
          .orderBy(desc(purchases.purchasedAt), desc(purchases.id))
          .limit(1)
          .get();
        if (row === undefined || Number(row.purchaseCount) < minPurchases) {
          estimate.unpricedItemCount += 1;
          continue;
        }
        estimate.estimatedTotalMinor += row.minor * item.quantity;
        estimate.pricedItemCount += 1;
      }
      if (estimate.pricedItemCount > 0) {
        estimate.complete = estimate.unpricedItemCount === 0;
        estimates.push(estimate);
      }
    }
  }

  estimates.sort(
    (a, b) =>
      a.estimatedTotalMinor - b.estimatedTotalMinor ||
      (a.storeId ?? "").localeCompare(b.storeId ?? ""),
  );
  return [baseline, ...estimates];
}
