import {
  and,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  like,
  lte,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  categories,
  prices,
  productBarcodes,
  products,
  purchases,
  stores,
  type Category,
  type Price,
  type Product,
} from "../schema";
import { now } from "../context";
import { trackDelete, trackInsert, trackUpdate } from "../outbox";
import { listBarcodesForProduct, addBarcodeToProduct } from "./barcodes";
import { deleteImageRecord } from "./images";
import { getDefaultCurrency } from "./meta";
import { getProductPriceStats, type ProductPriceStats, type PriceStatsOptions } from "./prices";
import type { Db } from "../types";

export interface ProductInput {
  name: string;
  brand?: string | null;
  categoryId?: string | null;
  packageQuantity?: number | null;
  packageSize?: string | null;
  unit?: string | null;
  notes?: string | null;
  barcode?: string | null;
  photoImageId?: string | null;
  /** Shelf life in days; new pantry lots derive their use-by date from it. */
  shelfLifeDays?: number | null;
}

export interface ProductUpdate {
  name?: string;
  brand?: string | null;
  categoryId?: string | null;
  packageQuantity?: number | null;
  packageSize?: string | null;
  unit?: string | null;
  notes?: string | null;
  isFavorite?: 0 | 1;
  shelfLifeDays?: number | null;
  /** Replace or clear the product photo (spec: "Replace product photo"). */
  photoImageId?: string | null;
}

export function createProduct(db: Db, input: ProductInput): Product {
  return db.transaction((tx) => {
    const product = trackInsert(tx, products, {
      name: input.name.trim(),
      brand: input.brand?.trim() || null,
      categoryId: input.categoryId ?? null,
      packageQuantity: input.packageQuantity ?? null,
      packageSize: input.packageSize?.trim() || null,
      unit: input.unit ?? null,
      notes: input.notes?.trim() || null,
      photoImageId: input.photoImageId ?? null,
      isFavorite: 0,
      shelfLifeDays: input.shelfLifeDays ?? null,
    });
    if (input.barcode !== null && input.barcode !== undefined && input.barcode !== "") {
      addBarcodeToProduct(tx, {
        productId: product.id,
        barcode: input.barcode,
      });
    }
    return product;
  });
}

export function getProduct(db: Db, id: string): Product | undefined {
  return db
    .select()
    .from(products)
    .where(and(eq(products.id, id), isNull(products.deletedAt)))
    .get();
}

export interface ProductListItem extends Product {
  categoryName: string | null;
  lastPriceMinor: number | null;
  lastCurrency: string | null;
}

export interface ProductSearchOptions {
  limit?: number;
  favoritesOnly?: boolean;
  /** Exact match against the product's live barcode rows. */
  barcode?: string;
  categoryId?: string;
  /** Products with a price observation or a purchase at this store. */
  storeId?: string;
  /** Inclusive purchase-date window. */
  purchasedFrom?: Date;
  purchasedTo?: Date;
  /** Latest recorded shelf price window, always in `currency`. */
  minPriceMinor?: number;
  maxPriceMinor?: number;
  /** Currency for the price window; defaults to the app default currency. */
  currency?: string;
}

/** Library search: not deleted, not archived, name or brand contains query. */
export function searchProducts(
  db: Db,
  query: string,
  options: ProductSearchOptions = {},
): ProductListItem[] {
  const limit = options.limit ?? 50;
  const trimmed = query.trim();
  const conditions: SQL[] = [isNull(products.deletedAt), isNull(products.archivedAt)];

  if (trimmed !== "") {
    const pattern = `%${trimmed.toLowerCase()}%`;
    conditions.push(
      or(
        like(sql`lower(${products.name})`, pattern),
        like(sql`lower(coalesce(${products.brand}, ''))`, pattern),
      )!,
    );
  }
  if (options.favoritesOnly === true) {
    conditions.push(eq(products.isFavorite, 1));
  }
  if (options.barcode !== undefined && options.barcode !== "") {
    conditions.push(
      inArray(
        products.id,
        db
          .select({ id: productBarcodes.productId })
          .from(productBarcodes)
          .where(
            and(
              eq(productBarcodes.barcode, options.barcode),
              isNull(productBarcodes.deletedAt),
            ),
          ),
      ),
    );
  }
  if (options.categoryId !== undefined) {
    conditions.push(eq(products.categoryId, options.categoryId));
  }
  if (options.storeId !== undefined) {
    conditions.push(
      or(
        inArray(
          products.id,
          db
            .select({ id: prices.productId })
            .from(prices)
            .where(and(eq(prices.storeId, options.storeId), isNull(prices.deletedAt))),
        ),
        inArray(
          products.id,
          db
            .select({ id: purchases.productId })
            .from(purchases)
            .where(
              and(eq(purchases.storeId, options.storeId), isNull(purchases.deletedAt)),
            ),
        ),
      )!,
    );
  }
  if (options.purchasedFrom !== undefined || options.purchasedTo !== undefined) {
    const window = [isNull(purchases.deletedAt)];
    if (options.purchasedFrom !== undefined) {
      window.push(gte(purchases.purchasedAt, options.purchasedFrom));
    }
    if (options.purchasedTo !== undefined) {
      window.push(lte(purchases.purchasedAt, options.purchasedTo));
    }
    conditions.push(
      inArray(
        products.id,
        db.select({ id: purchases.productId }).from(purchases).where(and(...window)),
      ),
    );
  }

  const lastPrice = lastPriceSubquery(db);
  if (options.minPriceMinor !== undefined || options.maxPriceMinor !== undefined) {
    // A price window is meaningless across currencies, so it always pins one.
    const currency = options.currency ?? getDefaultCurrency(db);
    conditions.push(eq(lastPrice.currency, currency));
    if (options.minPriceMinor !== undefined) {
      conditions.push(gte(lastPrice.regularPriceMinor, options.minPriceMinor));
    }
    if (options.maxPriceMinor !== undefined) {
      conditions.push(lte(lastPrice.regularPriceMinor, options.maxPriceMinor));
    }
  }

  return db
    .select({
      product: products,
      categoryName: categories.name,
      lastPriceMinor: lastPrice.regularPriceMinor,
      lastCurrency: lastPrice.currency,
    })
    .from(products)
    .leftJoin(categories, eq(categories.id, products.categoryId))
    .leftJoin(
      lastPrice,
      and(eq(lastPrice.productId, products.id), eq(lastPrice.rn, 1)),
    )
    .where(and(...conditions))
    .orderBy(products.name)
    .limit(limit)
    .all()
    .map((row) => ({
      ...row.product,
      categoryName: row.categoryName ?? null,
      lastPriceMinor: row.lastPriceMinor ?? null,
      lastCurrency: row.lastCurrency ?? null,
    }));
}

function lastPriceSubquery(db: Db) {
  return db
    .select({
      productId: prices.productId,
      regularPriceMinor: prices.regularPriceMinor,
      currency: prices.currency,
      capturedAt: prices.capturedAt,
      rn: sql<number>`row_number() over (partition by ${prices.productId} order by ${prices.capturedAt} desc)`.as(
        "rn",
      ),
    })
    .from(prices)
    .where(isNull(prices.deletedAt))
    .as("last_price");
}

export function updateProduct(
  db: Db,
  id: string,
  patch: ProductUpdate,
): Product | undefined {
  return trackUpdate(db, products, id, patch);
}

export function archiveProduct(db: Db, id: string): Product | undefined {
  const product = getProduct(db, id);
  if (product === undefined) {
    return undefined;
  }
  return db.transaction((tx) => {
    // An archived product retires its photo: tombstone the image row and unlink
    // it, so the screen can drop the files (see discardImage in capture/images).
    if (product.photoImageId !== null) {
      deleteImageRecord(tx, product.photoImageId);
    }
    return trackUpdate(tx, products, id, { archivedAt: now(), photoImageId: null });
  });
}

export function unarchiveProduct(db: Db, id: string): Product | undefined {
  return trackUpdate(db, products, id, { archivedAt: null });
}

/** Tombstones the product, its barcodes and its photo; prices/purchases stay for history. */
export function deleteProduct(db: Db, id: string): boolean {
  const product = getProduct(db, id);
  if (product === undefined) {
    return false;
  }
  return db.transaction((tx) => {
    for (const barcode of listBarcodesForProduct(db, id)) {
      trackDelete(tx, productBarcodes, barcode.id);
    }
    if (product.photoImageId !== null) {
      deleteImageRecord(tx, product.photoImageId);
    }
    return trackDelete(tx, products, id);
  });
}

export function getRecentBrands(db: Db, limit = 10): string[] {
  const rows = db
    .selectDistinct({ brand: products.brand })
    .from(products)
    .where(and(isNull(products.deletedAt), isNotNullable(products.brand)))
    .orderBy(desc(products.updatedAt))
    .limit(limit)
    .all();
  return rows
    .map((r) => r.brand)
    .filter((b): b is string => typeof b === "string");
}

export interface ProductDetail {
  product: Product;
  category: Category | null;
  barcodes: string[];
  lastPrice: Price | null;
}

export function getProductDetail(db: Db, id: string): ProductDetail | null {
  const product = getProduct(db, id);
  if (product === undefined) {
    return null;
  }
  const category =
    product.categoryId === null
      ? null
      : (db
          .select()
          .from(categories)
          .where(eq(categories.id, product.categoryId))
          .get() ?? null);
  const barcodes = listBarcodesForProduct(db, id).map((b) => b.barcode);
  const lastPrice =
    db
      .select()
      .from(prices)
      .where(and(eq(prices.productId, id), isNull(prices.deletedAt)))
      .orderBy(desc(prices.capturedAt))
      .limit(1)
      .get() ?? null;
  return { product, category, barcodes, lastPrice };
}

export interface QuickSelectOptions {
  limit?: number;
  storeId?: string;
}

/** Quick select: most recently purchased products, newest purchase first. */
export function listRecentlyPurchasedProducts(
  db: Db,
  options: QuickSelectOptions = {},
): ProductListItem[] {
  const conditions = [isNull(purchases.deletedAt)];
  if (options.storeId !== undefined) {
    conditions.push(eq(purchases.storeId, options.storeId));
  }
  const rows = db
    .select({
      productId: purchases.productId,
      lastPurchasedAt: sql<number>`max(${purchases.purchasedAt})`,
    })
    .from(purchases)
    .where(and(...conditions))
    .groupBy(purchases.productId)
    .orderBy(desc(sql`max(${purchases.purchasedAt})`), purchases.productId)
    .limit(options.limit ?? 20)
    .all();
  return hydrateProductListItems(db, rows.map((row) => row.productId));
}

export interface FrequentProductOptions extends QuickSelectOptions {
  minPurchases?: number;
}

/** Quick select: products bought at least `minPurchases` times, most frequent first. */
export function listFrequentlyPurchasedProducts(
  db: Db,
  options: FrequentProductOptions = {},
): ProductListItem[] {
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
    .limit(options.limit ?? 20)
    .all();
  return hydrateProductListItems(db, rows.map((row) => row.productId));
}

/** Quick select: favourites, reusing the search path's `favoritesOnly` filter. */
export function listFavoriteProducts(
  db: Db,
  options: { limit?: number } = {},
): ProductListItem[] {
  return searchProducts(db, "", {
    limit: options.limit ?? 50,
    favoritesOnly: true,
  });
}

/** Loads list rows for the given ids, preserving the caller's ordering. */
function hydrateProductListItems(db: Db, productIds: string[]): ProductListItem[] {
  if (productIds.length === 0) {
    return [];
  }
  const lastPrice = lastPriceSubquery(db);
  const byId = new Map(
    db
      .select({
        product: products,
        categoryName: categories.name,
        lastPriceMinor: lastPrice.regularPriceMinor,
        lastCurrency: lastPrice.currency,
      })
      .from(products)
      .leftJoin(categories, eq(categories.id, products.categoryId))
      .leftJoin(
        lastPrice,
        and(eq(lastPrice.productId, products.id), eq(lastPrice.rn, 1)),
      )
      .where(
        and(
          isNull(products.deletedAt),
          isNull(products.archivedAt),
          inArray(products.id, productIds),
        ),
      )
      .all()
      .map((row) => [
        row.product.id,
        {
          ...row.product,
          categoryName: row.categoryName ?? null,
          lastPriceMinor: row.lastPriceMinor ?? null,
          lastCurrency: row.lastCurrency ?? null,
        },
      ]),
  );
  return productIds
    .map((id) => byId.get(id))
    .filter((item): item is ProductListItem => item !== undefined);
}

export interface ProductPurchaseStats {
  productId: string;
  purchaseCount: number;
  totalQuantity: number;
  averageQuantity: number;
  firstPurchasedAt: Date | null;
  lastPurchasedAt: Date | null;
  /** Mean gap between purchases in days; null with fewer than two purchases. */
  averageDaysBetweenPurchases: number | null;
  /** Purchases per 30 days across the observed span; null with fewer than two. */
  purchasesPerMonth: number | null;
  favoriteStoreId: string | null;
  favoriteStoreName: string | null;
  favoriteStorePurchaseCount: number;
}

const MS_PER_DAY = 86_400_000;

/** Purchase-history stats for the library detail (spec: Product Library). */
export function getProductPurchaseStats(
  db: Db,
  productId: string,
): ProductPurchaseStats {
  const rows = db
    .select({
      quantity: purchases.quantity,
      purchasedAt: purchases.purchasedAt,
      storeId: purchases.storeId,
    })
    .from(purchases)
    .where(and(eq(purchases.productId, productId), isNull(purchases.deletedAt)))
    .orderBy(purchases.purchasedAt, purchases.id)
    .all();

  const purchaseCount = rows.length;
  const totalQuantity = rows.reduce((sum, row) => sum + row.quantity, 0);
  const firstPurchasedAt = rows[0]?.purchasedAt ?? null;
  const lastPurchasedAt = rows[purchaseCount - 1]?.purchasedAt ?? null;

  const spanDays =
    firstPurchasedAt !== null && lastPurchasedAt !== null
      ? (lastPurchasedAt.getTime() - firstPurchasedAt.getTime()) / MS_PER_DAY
      : 0;
  const averageDaysBetweenPurchases =
    purchaseCount >= 2 ? round2(spanDays / (purchaseCount - 1)) : null;
  const purchasesPerMonth =
    purchaseCount >= 2 && spanDays > 0 ? round2((purchaseCount / spanDays) * 30) : null;

  // Favourite store: most purchases, then most recent purchase, then id.
  const perStore = new Map<string, { count: number; lastAt: number }>();
  for (const row of rows) {
    if (row.storeId === null) {
      continue;
    }
    const entry = perStore.get(row.storeId);
    const at = row.purchasedAt.getTime();
    if (entry === undefined) {
      perStore.set(row.storeId, { count: 1, lastAt: at });
    } else {
      entry.count += 1;
      entry.lastAt = Math.max(entry.lastAt, at);
    }
  }
  const favorite = [...perStore.entries()].sort(
    (a, b) =>
      b[1].count - a[1].count ||
      b[1].lastAt - a[1].lastAt ||
      a[0].localeCompare(b[0]),
  )[0];

  return {
    productId,
    purchaseCount,
    totalQuantity,
    averageQuantity: purchaseCount === 0 ? 0 : round2(totalQuantity / purchaseCount),
    firstPurchasedAt,
    lastPurchasedAt,
    averageDaysBetweenPurchases,
    purchasesPerMonth,
    favoriteStoreId: favorite?.[0] ?? null,
    favoriteStoreName:
      favorite === undefined
        ? null
        : (db
            .select({ name: stores.name })
            .from(stores)
            .where(and(eq(stores.id, favorite[0]), isNull(stores.deletedAt)))
            .get()?.name ?? null),
    favoriteStorePurchaseCount: favorite?.[1].count ?? 0,
  };
}

export interface ProductStats {
  productId: string;
  prices: ProductPriceStats | null;
  purchases: ProductPurchaseStats;
}

/** Everything the library detail needs for one product; null when unknown. */
export function getProductStats(
  db: Db,
  productId: string,
  options: PriceStatsOptions = {},
): ProductStats | null {
  if (getProduct(db, productId) === undefined) {
    return null;
  }
  return {
    productId,
    prices: getProductPriceStats(db, productId, options),
    purchases: getProductPurchaseStats(db, productId),
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function isNotNullable(column: Parameters<typeof isNull>[0]) {
  return sql`${column} is not null`;
}
