/**
 * Analytics aggregations (GET /analytics/*) — SQL ported 1:1 from
 * `web-desktop/src/lib/data-source.ts` (DesktopSqliteDataSource), which is the
 * reference implementation the dashboards are built against:
 * - money is integer minor units, never mixed across currencies: every result
 *   row carries its currency;
 * - line total is shelf_price_minor * quantity;
 * - a "trip" is a distinct UTC day + store pair; shoppingDays is distinct UTC
 *   days; averageTripMinor is Math.round(total / trips);
 * - series buckets are SQLite strftime strings in UTC:
 *   day = %Y-%m-%d, week = %Y-%W, month = %Y-%m-01 (Desktop's exact formats);
 * - price-watch windows partition by product (Desktop behavior), latest =
 *   greatest captured_at (id tiebreak DESC), trend = latest vs previous.
 * Filters mirror Desktop: rangeDays is a rolling window on purchased_at
 * (captured_at for price-watch), currency filters rows, deleted rows excluded.
 */
import type { ApiDb } from "../db/client.js";

export type Granularity = "day" | "week" | "month";

export interface AnalyticsFilters {
  rangeDays?: number;
  currency?: string;
  /** Minutes offset from UTC used for day/month bucketing (display timezone). */
  tzOffsetMinutes?: number;
  /**
   * Owning household (set from the session by the routes). Undefined keeps the
   * legacy unscoped read used by local dev and the unscoped test suite.
   */
  householdId?: string;
}

export interface SpendingSummary {
  currency: string;
  totalMinor: number;
  tripCount: number;
  itemCount: number;
  averageTripMinor: number;
  shoppingDays: number;
}

export interface SpendingPoint {
  date: string;
  amountMinor: number;
  currency: string;
}

export interface NamedAmount {
  id: string;
  name: string;
  amountMinor: number;
  currency: string;
}

export interface PriceWatchRow {
  productId: string;
  productName: string;
  currency: string;
  observationCount: number;
  latestMinor: number | null;
  averageMinor: number | null;
  lowestMinor: number | null;
  highestMinor: number | null;
  trendPercent: number | null;
  latestAtLowest: boolean;
  latestAtHighest: boolean;
}

const DAY_MS = 86_400_000;

const BUCKET_FORMATS: Readonly<Record<Granularity, string>> = {
  day: "%Y-%m-%d",
  week: "%Y-%W",
  month: "%Y-%m-01",
};

interface SummarySqlRow {
  currency: string;
  total_minor: number | null;
  trip_count: number;
  shopping_days: number;
  item_count: number | null;
}

interface SeriesSqlRow {
  bucket: string;
  currency: string;
  total_minor: number | null;
}

interface NamedSqlRow {
  id: string | null;
  name: string | null;
  currency: string;
  total_minor: number | null;
}

interface PriceWatchSqlRow {
  product_id: string;
  product_name: string | null;
  currency: string;
  observation_count: number;
  latest_minor: number | null;
  previous_minor: number | null;
  average_minor: number | null;
  lowest_minor: number | null;
  highest_minor: number | null;
}

/** WHERE clause over purchases — identical to Desktop's purchasesWhere. */
function purchasesWhere(filters: AnalyticsFilters): { sql: string; params: unknown[] } {
  const conditions = ["p.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (filters.householdId !== undefined) {
    conditions.push("p.household_id = ?");
    params.push(filters.householdId);
  }
  if (filters.rangeDays !== undefined) {
    conditions.push("p.purchased_at >= ?");
    params.push(Date.now() - filters.rangeDays * DAY_MS);
  }
  if (filters.currency !== undefined) {
    conditions.push("p.currency = ?");
    params.push(filters.currency);
  }
  return { sql: conditions.join(" AND "), params };
}

export function getSpendingSummary(db: ApiDb, filters: AnalyticsFilters = {}): SpendingSummary[] {
  const where = purchasesWhere(filters);
  const rows = db.sqlite
    .prepare(
      `SELECT p.currency AS currency,
              SUM(p.shelf_price_minor * p.quantity) AS total_minor,
              COUNT(DISTINCT date(p.purchased_at / 1000, 'unixepoch') || '@' || COALESCE(p.store_id, '-')) AS trip_count,
              COUNT(DISTINCT date(p.purchased_at / 1000, 'unixepoch')) AS shopping_days,
              SUM(p.quantity) AS item_count
       FROM purchases p
       WHERE ${where.sql}
       GROUP BY p.currency
       ORDER BY p.currency`, // deterministic order (Desktop leaves GROUP BY order unspecified)
    )
    .all(...where.params) as SummarySqlRow[];
  return rows.map((row) => ({
    currency: row.currency,
    totalMinor: Number(row.total_minor ?? 0),
    tripCount: Number(row.trip_count ?? 0),
    shoppingDays: Number(row.shopping_days ?? 0),
    itemCount: Number(row.item_count ?? 0),
    averageTripMinor:
      Number(row.trip_count ?? 0) === 0
        ? 0
        : Math.round(Number(row.total_minor ?? 0) / Number(row.trip_count)),
  }));
}

export function getSpendingSeries(
  db: ApiDb,
  granularity: Granularity,
  filters: AnalyticsFilters = {},
): SpendingPoint[] {
  const format = BUCKET_FORMATS[granularity];
  const where = purchasesWhere(filters);
  const rows = db.sqlite
    .prepare(
      `SELECT strftime('${format}', p.purchased_at / 1000, 'unixepoch') AS bucket,
              p.currency AS currency,
              SUM(p.shelf_price_minor * p.quantity) AS total_minor
       FROM purchases p
       WHERE ${where.sql}
       GROUP BY bucket, p.currency
       ORDER BY bucket, p.currency`, // secondary sort: deterministic within a bucket
    )
    .all(...where.params) as SeriesSqlRow[];
  return rows.map((row) => ({
    date: row.bucket,
    amountMinor: Number(row.total_minor ?? 0),
    currency: row.currency,
  }));
}

function namedAmounts(
  db: ApiDb,
  joinColumn: "p.store_id" | "pr.category_id",
  nameSource: string,
  filters: AnalyticsFilters,
): NamedAmount[] {
  const where = purchasesWhere(filters);
  const rows = db.sqlite
    .prepare(
      `SELECT ${joinColumn} AS id,
              ${nameSource} AS name,
              p.currency AS currency,
              SUM(p.shelf_price_minor * p.quantity) AS total_minor
       FROM purchases p
       JOIN products pr ON pr.id = p.product_id
       LEFT JOIN stores s ON s.id = p.store_id
       LEFT JOIN categories c ON c.id = pr.category_id
       WHERE ${where.sql}
       GROUP BY ${joinColumn}, p.currency
       ORDER BY total_minor DESC`,
    )
    .all(...where.params) as NamedSqlRow[];
  return rows.map((row) => ({
    id: row.id ?? "unassigned",
    name: row.name ?? (row.id === null ? "No store" : "Uncategorized"),
    amountMinor: Number(row.total_minor ?? 0),
    currency: row.currency,
  }));
}

export function getSpendingByStore(db: ApiDb, filters: AnalyticsFilters = {}): NamedAmount[] {
  return namedAmounts(db, "p.store_id", "s.name", filters);
}

export function getSpendingByCategory(db: ApiDb, filters: AnalyticsFilters = {}): NamedAmount[] {
  return namedAmounts(db, "pr.category_id", "c.name", filters);
}

export function getPriceWatch(db: ApiDb, filters: AnalyticsFilters = {}): PriceWatchRow[] {
  const conditions = ["pr.deleted_at IS NULL", "p.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (filters.householdId !== undefined) {
    conditions.push("p.household_id = ?");
    params.push(filters.householdId);
  }
  if (filters.currency !== undefined) {
    conditions.push("p.currency = ?");
    params.push(filters.currency);
  }
  if (filters.rangeDays !== undefined) {
    conditions.push("p.captured_at >= ?");
    params.push(Date.now() - filters.rangeDays * DAY_MS);
  }
  const rows = db.sqlite
    .prepare(
      `SELECT product_id, product_name, currency, observation_count,
              latest_minor, previous_minor, average_minor, lowest_minor, highest_minor
       FROM (
         SELECT p.product_id AS product_id,
                pr.name AS product_name,
                p.currency AS currency,
                COUNT(*) OVER w AS observation_count,
                FIRST_VALUE(p.regular_price_minor) OVER w_desc AS latest_minor,
                LEAD(p.regular_price_minor) OVER w_desc AS previous_minor,
                AVG(p.regular_price_minor) OVER w AS average_minor,
                MIN(p.regular_price_minor) OVER w AS lowest_minor,
                MAX(p.regular_price_minor) OVER w AS highest_minor,
                ROW_NUMBER() OVER w_desc AS rn
         FROM prices p
         JOIN products pr ON pr.id = p.product_id
         WHERE ${conditions.join(" AND ")}
         WINDOW
           w AS (PARTITION BY p.product_id ORDER BY p.captured_at, p.id
                 ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING),
           w_desc AS (PARTITION BY p.product_id ORDER BY p.captured_at DESC, p.id DESC
                      ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
       )
       WHERE rn = 1
       ORDER BY product_name`,
    )
    .all(...params) as PriceWatchSqlRow[];
  return rows.map((row) => ({
    productId: row.product_id,
    productName: row.product_name ?? row.product_id,
    currency: row.currency,
    observationCount: Number(row.observation_count),
    latestMinor: row.latest_minor === null ? null : Number(row.latest_minor),
    averageMinor: row.average_minor === null ? null : Math.round(Number(row.average_minor)),
    lowestMinor: row.lowest_minor === null ? null : Number(row.lowest_minor),
    highestMinor: row.highest_minor === null ? null : Number(row.highest_minor),
    trendPercent:
      row.latest_minor === null ||
      row.previous_minor === null ||
      Number(row.previous_minor) === 0
        ? null
        : Math.round(((Number(row.latest_minor) - Number(row.previous_minor)) / Number(row.previous_minor)) * 1000) / 10,
    latestAtLowest: row.latest_minor !== null && Number(row.latest_minor) === Number(row.lowest_minor),
    latestAtHighest: row.latest_minor !== null && Number(row.latest_minor) === Number(row.highest_minor),
  }));
}

// ---------------------------------------------------------------------------
// Extended analytics (specs.md: search, product/store/category analytics,
// behavior, price intelligence, receipt analytics, savings). SQL mirrors
// DesktopSqliteDataSource 1:1 — that file stays the reference implementation.
// ---------------------------------------------------------------------------

export interface SearchFilters extends AnalyticsFilters {
  query?: string;
  barcode?: string;
  categoryId?: string;
  storeId?: string;
  purchasedFrom?: number;
  purchasedTo?: number;
  minPriceMinor?: number;
  maxPriceMinor?: number;
  favoritesOnly?: boolean;
  recentOnly?: boolean;
  limit?: number;
}

export interface ProductSearchRow {
  productId: string;
  name: string;
  brand: string | null;
  categoryName: string | null;
  barcode: string | null;
  isFavorite: boolean;
  lastPurchasedAt: number | null;
  lastPriceMinor: number | null;
  currency: string | null;
}

export interface ProductAnalyticsRow {
  productId: string;
  productName: string;
  currency: string;
  purchaseCount: number;
  totalQuantity: number;
  averageQuantity: number;
  firstPurchasedAt: number | null;
  lastPurchasedAt: number | null;
  averageDaysBetweenPurchases: number | null;
  favoriteStoreName: string | null;
  observationCount: number;
  latestMinor: number | null;
  averageMinor: number | null;
  lowestMinor: number | null;
  highestMinor: number | null;
  bestPriceAt: number | null;
  trendPercent: number | null;
  latestAtLowest: boolean;
  latestAtHighest: boolean;
}

export interface StoreAnalyticsRow {
  storeId: string;
  name: string;
  currency: string;
  visits: number;
  shoppingDays: number;
  totalMinor: number;
  averageBasketMinor: number;
  averageBasketItems: number;
  lastVisitAt: number | null;
  distinctProducts: number;
}

export interface CategoryAnalyticsRow {
  categoryId: string;
  name: string;
  currency: string;
  totalMinor: number;
  purchaseCount: number;
  quantity: number;
  firstAt: number | null;
  lastAt: number | null;
  trendPercent: number | null;
}

export interface BehaviorProductLine {
  productId: string;
  name: string;
  purchaseCount: number;
  totalQuantity: number;
}

export interface ShoppingBehavior {
  currency: string;
  trips: number;
  shoppingDays: number;
  averageTripMinor: number;
  averageBasketItems: number;
  mostPurchased: BehaviorProductLine[];
  leastPurchased: BehaviorProductLine[];
}

export interface PriceMove {
  productId: string;
  productName: string;
  oldMinor: number;
  newMinor: number;
  changePercent: number;
}

export interface PriceIntelligence {
  currency: string;
  inflationPercent: number | null;
  increases: PriceMove[];
  decreases: PriceMove[];
  seasonal: { month: number; averageMinor: number }[];
  unitPriceTrend: { month: string; averageMinor: number; currency: string }[];
}

export interface ReceiptAnalytics {
  currency: string;
  discrepancyCount: number;
  totalSavedMinor: number;
  totalOverchargeMinor: number;
  worstStores: { storeId: string; name: string; discrepancyCount: number; overchargeMinor: number }[];
  mostMispriced: { productId: string; name: string; discrepancyCount: number }[];
}

export interface SavingsSummary {
  currency: string;
  totalSavedMinor: number;
  totalOverchargeMinor: number;
  netSavingsMinor: number;
  byStore: NamedAmount[];
  byMonth: SpendingPoint[];
}

interface SearchSqlRow {
  product_id: string;
  name: string;
  brand: string | null;
  category_name: string | null;
  is_favorite: number;
  barcode: string | null;
  last_price_minor: number | null;
  currency: string | null;
  last_purchased_at: number | null;
}

interface ProductPurchasesSqlRow {
  product_id: string;
  product_name: string;
  currency: string;
  purchase_count: number;
  total_quantity: number | null;
  first_purchased_at: number | null;
  last_purchased_at: number | null;
  favorite_store_name: string | null;
}

interface ProductPricesSqlRow {
  product_id: string;
  product_name: string | null;
  currency: string;
  observation_count: number;
  latest_minor: number | null;
  previous_minor: number | null;
  average_minor: number | null;
  lowest_minor: number | null;
  highest_minor: number | null;
  best_at: number | null;
}

interface StoreSqlRow {
  store_id: string;
  name: string;
  currency: string;
  visits: number | null;
  shopping_days: number | null;
  total_minor: number | null;
  item_count: number | null;
  last_visit_at: number | null;
  distinct_products: number | null;
}

interface CategorySqlRow {
  category_id: string | null;
  name: string;
  currency: string;
  total_minor: number | null;
  purchase_count: number | null;
  quantity: number | null;
  first_at: number | null;
  last_at: number | null;
}

interface BehaviorSqlRow {
  product_id: string;
  name: string;
  currency: string;
  purchase_count: number;
  total_quantity: number | null;
}

interface PriceMoveSqlRow {
  product_id: string;
  product_name: string | null;
  currency: string;
  observation_count: number;
  latest_minor: number | null;
  previous_minor: number | null;
}

interface DiscrepancySqlRow {
  currency: string;
  discrepancy_count: number | null;
  saved_minor: number | null;
  overcharge_minor: number | null;
}

function dayExpr(filters: AnalyticsFilters, column = "p.purchased_at"): string {
  return `date(${column} / 1000 + ${Math.round(filters.tzOffsetMinutes ?? 0) * 60}, 'unixepoch')`;
}

function monthExpr(filters: AnalyticsFilters, column = "p.purchased_at"): string {
  return `strftime('%Y-%m', ${column} / 1000 + ${Math.round(filters.tzOffsetMinutes ?? 0) * 60}, 'unixepoch')`;
}

function discrepancyWhere(filters: AnalyticsFilters): { sql: string; params: unknown[] } {
  const base = purchasesWhere(filters);
  return {
    sql: `${base.sql} AND p.price_discrepancy_minor IS NOT NULL AND p.price_discrepancy_minor != 0`,
    params: base.params,
  };
}

export function searchProducts(db: ApiDb, filters: SearchFilters = {}): ProductSearchRow[] {
  const conditions = ["pr.deleted_at IS NULL", "pr.archived_at IS NULL"];
  const params: unknown[] = [];
  // Household rows carry the scope key on products as well as prices/purchases;
  // the subqueries below reuse the same scope so a product's last price never
  // comes from someone else's household.
  if (filters.householdId !== undefined) {
    conditions.push("pr.household_id = ?");
    params.push(filters.householdId);
  }
  const query = filters.query?.trim() ?? "";
  if (query !== "") {
    conditions.push("(lower(pr.name) LIKE ? OR lower(coalesce(pr.brand, '')) LIKE ?)");
    params.push(`%${query.toLowerCase()}%`, `%${query.toLowerCase()}%`);
  }
  if (filters.favoritesOnly === true) {
    conditions.push("pr.is_favorite = 1");
  }
  if (filters.categoryId !== undefined) {
    conditions.push("pr.category_id = ?");
    params.push(filters.categoryId);
  }
  if (filters.barcode !== undefined && filters.barcode !== "") {
    conditions.push(
      "EXISTS (SELECT 1 FROM product_barcodes ob WHERE ob.product_id = pr.id AND ob.deleted_at IS NULL AND ob.barcode = ?)",
    );
    params.push(filters.barcode);
  }
  if (filters.storeId !== undefined) {
    conditions.push(
      "(EXISTS (SELECT 1 FROM prices op WHERE op.product_id = pr.id AND op.deleted_at IS NULL AND op.store_id = ?) " +
        "OR EXISTS (SELECT 1 FROM purchases opu WHERE opu.product_id = pr.id AND opu.deleted_at IS NULL AND opu.store_id = ?))",
    );
    params.push(filters.storeId, filters.storeId);
  }
  if (filters.purchasedFrom !== undefined) {
    conditions.push("lp.last_purchased_at >= ?");
    params.push(filters.purchasedFrom);
  }
  if (filters.purchasedTo !== undefined) {
    conditions.push("lp.last_purchased_at <= ?");
    params.push(filters.purchasedTo);
  }
  if (filters.minPriceMinor !== undefined) {
    conditions.push("lp.regular_price_minor >= ?");
    params.push(filters.minPriceMinor);
  }
  if (filters.maxPriceMinor !== undefined) {
    conditions.push("lp.regular_price_minor <= ?");
    params.push(filters.maxPriceMinor);
  }
  if ((filters.minPriceMinor !== undefined || filters.maxPriceMinor !== undefined) && filters.currency !== undefined) {
    conditions.push("lp.currency = ?");
    params.push(filters.currency);
  }

  const limit = Math.max(1, Math.min(filters.limit ?? 50, 500));
  const order = filters.recentOnly === true ? "last_purchased_at DESC, name" : "name";
  const rows = db.sqlite
    .prepare(
      `SELECT pr.id AS product_id,
              pr.name AS name,
              pr.brand AS brand,
              c.name AS category_name,
              pr.is_favorite AS is_favorite,
              (SELECT ob.barcode FROM product_barcodes ob
                WHERE ob.product_id = pr.id AND ob.deleted_at IS NULL
                ORDER BY ob.barcode LIMIT 1) AS barcode,
              lp.regular_price_minor AS last_price_minor,
              lp.currency AS currency,
              lp.last_purchased_at AS last_purchased_at
       FROM products pr
       LEFT JOIN categories c ON c.id = pr.category_id
       LEFT JOIN (
         SELECT pu.product_id AS product_id, MAX(pu.purchased_at) AS last_purchased_at
         FROM purchases pu WHERE pu.deleted_at IS NULL GROUP BY pu.product_id
       ) lpj ON lpj.product_id = pr.id
       LEFT JOIN (
         SELECT p.product_id AS product_id, p.regular_price_minor AS regular_price_minor,
                p.currency AS currency, lpj2.last_purchased_at AS last_purchased_at
         FROM (
           SELECT pu.product_id AS product_id, MAX(pu.purchased_at) AS last_purchased_at
           FROM purchases pu WHERE pu.deleted_at IS NULL GROUP BY pu.product_id
         ) lpj2
         JOIN prices p ON p.product_id = lpj2.product_id AND p.deleted_at IS NULL
         WHERE NOT EXISTS (
           SELECT 1 FROM prices p2 WHERE p2.product_id = p.product_id AND p2.deleted_at IS NULL
             AND (p2.captured_at > p.captured_at OR (p2.captured_at = p.captured_at AND p2.id > p.id))
         )
       ) lp ON lp.product_id = pr.id
       WHERE ${conditions.join(" AND ")}
       ORDER BY ${order}
       LIMIT ${limit}`,
    )
    .all(...params) as SearchSqlRow[];
  return rows.map((row) => ({
    productId: row.product_id,
    name: row.name,
    brand: row.brand ?? null,
    categoryName: row.category_name ?? null,
    barcode: row.barcode ?? null,
    isFavorite: Number(row.is_favorite) === 1,
    lastPurchasedAt: row.last_purchased_at === null || row.last_purchased_at === undefined ? null : Number(row.last_purchased_at),
    lastPriceMinor: row.last_price_minor === null || row.last_price_minor === undefined ? null : Number(row.last_price_minor),
    currency: row.currency ?? null,
  }));
}

export function getProductAnalytics(db: ApiDb, filters: AnalyticsFilters = {}): ProductAnalyticsRow[] {
  const where = purchasesWhere(filters);
  const priceConditions = ["p.deleted_at IS NULL", "pr.deleted_at IS NULL"];
  const priceParams: unknown[] = [];
  if (filters.householdId !== undefined) {
    priceConditions.push("p.household_id = ?");
    priceParams.push(filters.householdId);
  }
  if (filters.currency !== undefined) {
    priceConditions.push("p.currency = ?");
    priceParams.push(filters.currency);
  }
  if (filters.rangeDays !== undefined) {
    priceConditions.push("p.captured_at >= ?");
    priceParams.push(Date.now() - filters.rangeDays * DAY_MS);
  }

  const purchaseRows = db.sqlite
    .prepare(
      `SELECT p.product_id AS product_id,
              pr.name AS product_name,
              p.currency AS currency,
              COUNT(*) AS purchase_count,
              SUM(p.quantity) AS total_quantity,
              MIN(p.purchased_at) AS first_purchased_at,
              MAX(p.purchased_at) AS last_purchased_at,
              (SELECT s.name FROM purchases p2
                 LEFT JOIN stores s ON s.id = p2.store_id
                WHERE p2.product_id = p.product_id AND p2.deleted_at IS NULL AND s.id IS NOT NULL
                GROUP BY s.id ORDER BY COUNT(*) DESC, MAX(p2.purchased_at) DESC LIMIT 1) AS favorite_store_name
       FROM purchases p
       JOIN products pr ON pr.id = p.product_id
       WHERE ${where.sql}
       GROUP BY p.product_id, p.currency`,
    )
    .all(...where.params) as ProductPurchasesSqlRow[];
  const priceRows = db.sqlite
    .prepare(
      `SELECT product_id, product_name, currency, observation_count,
              latest_minor, previous_minor, average_minor, lowest_minor, highest_minor, best_at
       FROM (
         SELECT p.product_id AS product_id,
                pr.name AS product_name,
                p.currency AS currency,
                COUNT(*) OVER w AS observation_count,
                FIRST_VALUE(p.regular_price_minor) OVER w_desc AS latest_minor,
                LEAD(p.regular_price_minor) OVER w_desc AS previous_minor,
                AVG(p.regular_price_minor) OVER w AS average_minor,
                MIN(p.regular_price_minor) OVER w AS lowest_minor,
                MAX(p.regular_price_minor) OVER w AS highest_minor,
                FIRST_VALUE(p.captured_at) OVER w_cheap AS best_at,
                ROW_NUMBER() OVER w_desc AS rn
         FROM prices p
         JOIN products pr ON pr.id = p.product_id
         WHERE ${priceConditions.join(" AND ")}
         WINDOW
           w AS (PARTITION BY p.product_id ORDER BY p.captured_at, p.id
                 ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING),
           w_desc AS (PARTITION BY p.product_id ORDER BY p.captured_at DESC, p.id DESC
                      ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING),
           w_cheap AS (PARTITION BY p.product_id ORDER BY p.regular_price_minor ASC, p.captured_at ASC
                       ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
       )
       WHERE rn = 1`,
    )
    .all(...priceParams) as ProductPricesSqlRow[];

  const pricesByProduct = new Map(priceRows.map((row) => [row.product_id, row]));
  const results: ProductAnalyticsRow[] = [];
  for (const purchase of purchaseRows) {
    const price = pricesByProduct.get(purchase.product_id);
    const purchaseCount = Number(purchase.purchase_count);
    const first = purchase.first_purchased_at === null ? null : Number(purchase.first_purchased_at);
    const last = purchase.last_purchased_at === null ? null : Number(purchase.last_purchased_at);
    const spanDays = first !== null && last !== null ? (last - first) / DAY_MS : 0;
    const previous = price?.previous_minor == null ? null : Number(price.previous_minor);
    const latest = price?.latest_minor == null ? null : Number(price.latest_minor);
    results.push({
      productId: purchase.product_id,
      productName: purchase.product_name,
      currency: purchase.currency,
      purchaseCount,
      totalQuantity: Number(purchase.total_quantity ?? 0),
      averageQuantity:
        purchaseCount === 0 ? 0 : Math.round((Number(purchase.total_quantity ?? 0) / purchaseCount) * 100) / 100,
      firstPurchasedAt: first,
      lastPurchasedAt: last,
      averageDaysBetweenPurchases:
        purchaseCount >= 2 && spanDays > 0 ? Math.round((spanDays / (purchaseCount - 1)) * 100) / 100 : null,
      favoriteStoreName: purchase.favorite_store_name ?? null,
      observationCount: price === undefined ? 0 : Number(price.observation_count),
      latestMinor: latest,
      averageMinor: price === undefined || price.average_minor == null ? null : Math.round(Number(price.average_minor)),
      lowestMinor: price === undefined || price.lowest_minor == null ? null : Number(price.lowest_minor),
      highestMinor: price === undefined || price.highest_minor == null ? null : Number(price.highest_minor),
      bestPriceAt: price === undefined || price.best_at == null ? null : Number(price.best_at),
      trendPercent:
        latest === null || previous === null || previous === 0
          ? null
          : Math.round(((latest - previous) / previous) * 1000) / 10,
      latestAtLowest:
        latest !== null && price !== undefined && price.lowest_minor != null && latest === Number(price.lowest_minor),
      latestAtHighest:
        latest !== null && price !== undefined && price.highest_minor != null && latest === Number(price.highest_minor),
    });
  }
  return results.sort((a, b) => b.purchaseCount - a.purchaseCount || a.productName.localeCompare(b.productName));
}

export function getStoreAnalytics(db: ApiDb, filters: AnalyticsFilters = {}): StoreAnalyticsRow[] {
  const where = purchasesWhere(filters);
  const day = dayExpr(filters);
  const rows = db.sqlite
    .prepare(
      `SELECT p.store_id AS store_id,
              COALESCE(s.name, 'No store') AS name,
              p.currency AS currency,
              COUNT(DISTINCT ${day}) AS visits,
              COUNT(DISTINCT ${day}) AS shopping_days,
              SUM(p.shelf_price_minor * p.quantity) AS total_minor,
              SUM(p.quantity) AS item_count,
              MAX(p.purchased_at) AS last_visit_at,
              COUNT(DISTINCT p.product_id) AS distinct_products
       FROM purchases p
       LEFT JOIN stores s ON s.id = p.store_id
       WHERE ${where.sql} AND p.store_id IS NOT NULL
       GROUP BY p.store_id, p.currency
       ORDER BY total_minor DESC`,
    )
    .all(...where.params) as StoreSqlRow[];
  return rows.map((row) => {
    const visits = Math.max(1, Number(row.visits ?? 1));
    const totalMinor = Number(row.total_minor ?? 0);
    const itemCount = Number(row.item_count ?? 0);
    return {
      storeId: row.store_id,
      name: row.name,
      currency: row.currency,
      visits,
      shoppingDays: Number(row.shopping_days ?? 0),
      totalMinor,
      averageBasketMinor: Math.round(totalMinor / visits),
      averageBasketItems: Math.round((itemCount / visits) * 100) / 100,
      lastVisitAt: row.last_visit_at == null ? null : Number(row.last_visit_at),
      distinctProducts: Number(row.distinct_products ?? 0),
    };
  });
}

export function getCategoryAnalytics(db: ApiDb, filters: AnalyticsFilters = {}): CategoryAnalyticsRow[] {
  const where = purchasesWhere(filters);
  const rows = db.sqlite
    .prepare(
      `SELECT pr.category_id AS category_id,
              COALESCE(c.name, 'Uncategorized') AS name,
              p.currency AS currency,
              SUM(p.shelf_price_minor * p.quantity) AS total_minor,
              COUNT(*) AS purchase_count,
              SUM(p.quantity) AS quantity,
              MIN(p.purchased_at) AS first_at,
              MAX(p.purchased_at) AS last_at
       FROM purchases p
       JOIN products pr ON pr.id = p.product_id
       LEFT JOIN categories c ON c.id = pr.category_id
       WHERE ${where.sql}
       GROUP BY pr.category_id, p.currency
       ORDER BY total_minor DESC`,
    )
    .all(...where.params) as CategorySqlRow[];
  const trendRows = db.sqlite
    .prepare(
      `SELECT pr.category_id AS category_id,
              p.currency AS currency,
              CASE WHEN p.purchased_at >= (
                SELECT (MIN(p2.purchased_at) + MAX(p2.purchased_at)) / 2
                FROM purchases p2 JOIN products pr2 ON pr2.id = p2.product_id
                WHERE pr2.category_id = pr.category_id AND p2.deleted_at IS NULL
              ) THEN 1 ELSE 0 END AS half,
              SUM(p.shelf_price_minor * p.quantity) AS total
       FROM purchases p
       JOIN products pr ON pr.id = p.product_id
       WHERE ${where.sql}
       GROUP BY pr.category_id, p.currency, half`,
    )
    .all(...where.params) as { category_id: string | null; currency: string; half: number; total: number | null }[];

  const trendByCategory = new Map<string, { firstHalf: number | null; secondHalf: number | null }>();
  for (const row of trendRows) {
    const key = `${row.category_id}|${row.currency}`;
    const entry = trendByCategory.get(key) ?? { firstHalf: null, secondHalf: null };
    if (row.half === 0) {
      entry.firstHalf = Number(row.total ?? 0);
    } else {
      entry.secondHalf = Number(row.total ?? 0);
    }
    trendByCategory.set(key, entry);
  }
  return rows.map((row) => {
    const halves = trendByCategory.get(`${row.category_id}|${row.currency}`);
    const firstHalf = halves?.firstHalf ?? null;
    const secondHalf = halves?.secondHalf ?? null;
    return {
      categoryId: row.category_id ?? "unassigned",
      name: row.name,
      currency: row.currency,
      totalMinor: Number(row.total_minor ?? 0),
      purchaseCount: Number(row.purchase_count ?? 0),
      quantity: Number(row.quantity ?? 0),
      firstAt: row.first_at == null ? null : Number(row.first_at),
      lastAt: row.last_at == null ? null : Number(row.last_at),
      trendPercent:
        firstHalf === null || secondHalf === null || firstHalf === 0
          ? null
          : Math.round(((secondHalf - firstHalf) / firstHalf) * 1000) / 10,
    };
  });
}

export function getShoppingBehavior(db: ApiDb, filters: AnalyticsFilters = {}): ShoppingBehavior[] {
  const summaries = getSpendingSummary(db, filters);
  const where = purchasesWhere(filters);
  const endpoints = db.sqlite
    .prepare(
      `SELECT p.product_id AS product_id,
              pr.name AS name,
              p.currency AS currency,
              COUNT(*) AS purchase_count,
              SUM(p.quantity) AS total_quantity
       FROM purchases p
       JOIN products pr ON pr.id = p.product_id
       WHERE ${where.sql}
       GROUP BY p.product_id, p.currency`,
    )
    .all(...where.params) as BehaviorSqlRow[];
  return summaries.map((summary) => {
    const lines: BehaviorProductLine[] = endpoints
      .filter((row) => row.currency === summary.currency)
      .map((row) => ({
        productId: row.product_id,
        name: row.name,
        purchaseCount: Number(row.purchase_count),
        totalQuantity: Number(row.total_quantity ?? 0),
      }))
      .sort((a, b) => b.totalQuantity - a.totalQuantity || b.purchaseCount - a.purchaseCount);
    return {
      currency: summary.currency,
      trips: summary.tripCount,
      shoppingDays: summary.shoppingDays,
      averageTripMinor: summary.averageTripMinor,
      averageBasketItems:
        summary.tripCount === 0 ? 0 : Math.round((summary.itemCount / summary.tripCount) * 100) / 100,
      mostPurchased: lines.slice(0, 5),
      leastPurchased: [...lines].reverse().slice(0, 5),
    };
  });
}

export function getPriceIntelligence(db: ApiDb, filters: AnalyticsFilters = {}): PriceIntelligence[] {
  const conditions = ["p.deleted_at IS NULL", "pr.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (filters.householdId !== undefined) {
    conditions.push("p.household_id = ?");
    params.push(filters.householdId);
  }
  if (filters.currency !== undefined) {
    conditions.push("p.currency = ?");
    params.push(filters.currency);
  }
  if (filters.rangeDays !== undefined) {
    conditions.push("p.captured_at >= ?");
    params.push(Date.now() - filters.rangeDays * DAY_MS);
  }
  const moveRows = db.sqlite
    .prepare(
      `SELECT product_id, product_name, currency, observation_count,
              latest_minor, previous_minor
       FROM (
         SELECT p.product_id AS product_id,
                pr.name AS product_name,
                p.currency AS currency,
                COUNT(*) OVER w AS observation_count,
                FIRST_VALUE(p.regular_price_minor) OVER w_desc AS latest_minor,
                LEAD(p.regular_price_minor) OVER w_desc AS previous_minor,
                ROW_NUMBER() OVER w_desc AS rn
         FROM prices p
         JOIN products pr ON pr.id = p.product_id
         WHERE ${conditions.join(" AND ")}
         WINDOW
           w AS (PARTITION BY p.product_id ORDER BY p.captured_at, p.id
                 ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING),
           w_desc AS (PARTITION BY p.product_id ORDER BY p.captured_at DESC, p.id DESC
                      ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
       )
       WHERE rn = 1`,
    )
    .all(...params) as PriceMoveSqlRow[];

  const seasonalRows = db.sqlite
    .prepare(
      `SELECT CAST(strftime('%m', p.captured_at / 1000, 'unixepoch') AS INTEGER) AS month,
              AVG(p.regular_price_minor) AS average_minor,
              p.currency AS currency
       FROM prices p
       WHERE p.deleted_at IS NULL${filters.currency !== undefined ? " AND p.currency = ?" : ""}
       GROUP BY month, p.currency
       ORDER BY month`,
    )
    .all(...(filters.currency !== undefined ? [filters.currency] : [])) as {
    month: number;
    average_minor: number | null;
    currency: string;
  }[];

  const unitConditions = ["p.deleted_at IS NULL", "p.unit_price_minor IS NOT NULL"];
  const unitParams: unknown[] = [];
  if (filters.currency !== undefined) {
    unitConditions.push("p.currency = ?");
    unitParams.push(filters.currency);
  }
  const unitRows = db.sqlite
    .prepare(
      `SELECT strftime('%Y-%m', p.purchased_at / 1000 + ${Math.round(filters.tzOffsetMinutes ?? 0) * 60}, 'unixepoch') AS month,
              AVG(p.unit_price_minor) AS average_minor,
              p.currency AS currency
       FROM purchases p
       WHERE ${unitConditions.join(" AND ")}
       GROUP BY month, p.currency
       ORDER BY month`,
    )
    .all(...unitParams) as { month: string; average_minor: number | null; currency: string }[];

  const moves: PriceMove[] = [];
  let weightedSum = 0;
  let weightedCount = 0;
  let currency = filters.currency ?? moveRows[0]?.currency;
  for (const row of moveRows) {
    currency = row.currency;
    const latest = row.latest_minor == null ? null : Number(row.latest_minor);
    const previous = row.previous_minor == null ? null : Number(row.previous_minor);
    if (latest === null || previous === null || previous === 0) {
      continue;
    }
    const changePercent = Math.round(((latest - previous) / previous) * 1000) / 10;
    if (changePercent === 0) {
      continue;
    }
    moves.push({
      productId: row.product_id,
      productName: row.product_name ?? row.product_id,
      oldMinor: previous,
      newMinor: latest,
      changePercent,
    });
    weightedSum += changePercent * Number(row.observation_count);
    weightedCount += Number(row.observation_count);
  }
  moves.sort((a, b) => b.changePercent - a.changePercent);

  return [
    {
      currency: currency ?? "",
      inflationPercent: weightedCount === 0 ? null : Math.round((weightedSum / weightedCount) * 10) / 10,
      increases: moves.filter((move) => move.changePercent > 0).slice(0, 10),
      decreases: moves
        .filter((move) => move.changePercent < 0)
        .sort((a, b) => a.changePercent - b.changePercent)
        .slice(0, 10),
      seasonal: seasonalRows.map((row) => ({
        month: Number(row.month),
        averageMinor: Math.round(Number(row.average_minor ?? 0)),
      })),
      unitPriceTrend: unitRows.map((row) => ({
        month: row.month,
        averageMinor: Math.round(Number(row.average_minor ?? 0)),
        currency: row.currency,
      })),
    },
  ];
}

export function getReceiptAnalytics(db: ApiDb, filters: AnalyticsFilters = {}): ReceiptAnalytics[] {
  const where = discrepancyWhere(filters);
  const rows = db.sqlite
    .prepare(
      `SELECT p.currency AS currency,
              COUNT(*) AS discrepancy_count,
              SUM(CASE WHEN p.price_discrepancy_minor < 0 THEN -p.price_discrepancy_minor * p.quantity ELSE 0 END) AS saved_minor,
              SUM(CASE WHEN p.price_discrepancy_minor > 0 THEN p.price_discrepancy_minor * p.quantity ELSE 0 END) AS overcharge_minor
       FROM purchases p
       WHERE ${where.sql}
       GROUP BY p.currency`,
    )
    .all(...where.params) as DiscrepancySqlRow[];
  const storeRows = db.sqlite
    .prepare(
      `SELECT p.store_id AS store_id, s.name AS name, p.currency AS currency,
              COUNT(*) AS count,
              SUM(CASE WHEN p.price_discrepancy_minor > 0 THEN p.price_discrepancy_minor * p.quantity ELSE 0 END) AS overcharge
       FROM purchases p LEFT JOIN stores s ON s.id = p.store_id
       WHERE ${where.sql}
       GROUP BY p.store_id, p.currency
       ORDER BY count DESC`,
    )
    .all(...where.params) as { store_id: string | null; name: string | null; currency: string; count: number | null; overcharge: number | null }[];
  const productRows = db.sqlite
    .prepare(
      `SELECT p.product_id AS product_id, pr.name AS name, p.currency AS currency, COUNT(*) AS count
       FROM purchases p JOIN products pr ON pr.id = p.product_id
       WHERE ${where.sql}
       GROUP BY p.product_id, p.currency
       ORDER BY count DESC`,
    )
    .all(...where.params) as { product_id: string; name: string | null; currency: string; count: number | null }[];
  return rows.map((row) => ({
    currency: row.currency,
    discrepancyCount: Number(row.discrepancy_count ?? 0),
    totalSavedMinor: Number(row.saved_minor ?? 0),
    totalOverchargeMinor: Number(row.overcharge_minor ?? 0),
    worstStores: storeRows
      .filter((store) => store.currency === row.currency)
      .slice(0, 5)
      .map((store) => ({
        storeId: store.store_id ?? "unassigned",
        name: store.name ?? "No store",
        discrepancyCount: Number(store.count ?? 0),
        overchargeMinor: Number(store.overcharge ?? 0),
      })),
    mostMispriced: productRows
      .filter((product) => product.currency === row.currency)
      .slice(0, 5)
      .map((product) => ({
        productId: product.product_id,
        name: product.name ?? product.product_id,
        discrepancyCount: Number(product.count ?? 0),
      })),
  }));
}

export function getSavingsSummary(db: ApiDb, filters: AnalyticsFilters = {}): SavingsSummary[] {
  const analytics = getReceiptAnalytics(db, filters);
  const where = discrepancyWhere(filters);
  const storeRows = db.sqlite
    .prepare(
      `SELECT p.store_id AS store_id, s.name AS name, p.currency AS currency,
              SUM(CASE WHEN p.price_discrepancy_minor < 0 THEN -p.price_discrepancy_minor * p.quantity ELSE 0 END) AS saved
       FROM purchases p LEFT JOIN stores s ON s.id = p.store_id
       WHERE ${where.sql}
       GROUP BY p.store_id, p.currency
       HAVING saved > 0
       ORDER BY saved DESC`,
    )
    .all(...where.params) as { store_id: string | null; name: string | null; currency: string; saved: number | null }[];
  const month = monthExpr(filters, "p.purchased_at");
  const monthRows = db.sqlite
    .prepare(
      `SELECT ${month} AS month, p.currency AS currency,
              SUM(CASE WHEN p.price_discrepancy_minor < 0 THEN -p.price_discrepancy_minor * p.quantity ELSE 0 END) AS saved
       FROM purchases p
       WHERE ${where.sql}
       GROUP BY month, p.currency
       ORDER BY month`,
    )
    .all(...where.params) as { month: string; currency: string; saved: number | null }[];
  return analytics.map((entry) => ({
    currency: entry.currency,
    totalSavedMinor: entry.totalSavedMinor,
    totalOverchargeMinor: entry.totalOverchargeMinor,
    netSavingsMinor: entry.totalSavedMinor - entry.totalOverchargeMinor,
    byStore: storeRows
      .filter((store) => store.currency === entry.currency)
      .map((store) => ({
        id: store.store_id ?? "unassigned",
        name: store.name ?? "No store",
        amountMinor: Number(store.saved ?? 0),
        currency: store.currency,
      })),
    byMonth: monthRows
      .filter((bucket) => bucket.currency === entry.currency)
      .map((bucket) => ({
        date: bucket.month,
        amountMinor: Number(bucket.saved ?? 0),
        currency: bucket.currency,
      })),
  }));
}
