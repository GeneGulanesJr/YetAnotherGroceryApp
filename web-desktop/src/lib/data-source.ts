import { getApiAuthToken } from "@/lib/auth-token";
import { migrations } from "@/db/migrations";

/**
 * Analytics read data through a single shared interface so the same dashboard
 * components work on both targets (tech.desktop.md, "Desktop Wrapper"):
 *
 * - `ApiDataSource` reads from the backend API (online web build, or desktop
 *   with the local replica disabled)
 * - `DesktopSqliteDataSource` reads from the local SQLite replica through
 *   Tauri's SQL plugin (aggregations computed in SQL per the spec)
 * - `PlaceholderDataSource` returns empty results while no backend exists,
 *   so the UI always renders real empty/loading states
 *
 * Platform selection lives in `resolveDataSource`, never in components.
 * Money is integer minor units; currencies are never mixed — every result
 * row carries its currency.
 */

export interface AnalyticsFilters {
  /** Rolling window in days; undefined = all time. */
  rangeDays?: number;
  currency?: string;
  /** Minutes offset from UTC used for day/month bucketing (display timezone). */
  tzOffsetMinutes?: number;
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
  /** latest vs previous observation, percent; null when < 2 points. */
  trendPercent: number | null;
  latestAtLowest: boolean;
  latestAtHighest: boolean;
}

export interface SearchFilters extends AnalyticsFilters {
  /** Name/brand substring. */
  query?: string;
  /** Exact barcode match. */
  barcode?: string;
  categoryId?: string;
  /** Products with a price observation or purchase at this store. */
  storeId?: string;
  /** Inclusive purchase-date window (UTC epoch ms). */
  purchasedFrom?: number;
  purchasedTo?: number;
  /** Latest-recorded shelf-price window. */
  minPriceMinor?: number;
  maxPriceMinor?: number;
  /** Only favourite products. */
  favoritesOnly?: boolean;
  /** Most recently purchased first. */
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
  /** Mean gap between purchases in days; null with fewer than two purchases. */
  averageDaysBetweenPurchases: number | null;
  favoriteStoreName: string | null;
  observationCount: number;
  latestMinor: number | null;
  averageMinor: number | null;
  lowestMinor: number | null;
  highestMinor: number | null;
  /** The lowest recorded price — repeated from lowestMinor for the "best deal" callout. */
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
  /** Second half vs first half of the window, percent; null without both halves. */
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
  /** Weighted average latest-vs-previous change across products; null without data. */
  inflationPercent: number | null;
  increases: PriceMove[];
  decreases: PriceMove[];
  /** Average shelf price per calendar month (1–12) across all time; seasonality. */
  seasonal: { month: number; averageMinor: number }[];
  /** Average unit price per month bucket — the unit-price trend. */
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

export interface DataSource {
  readonly kind: "placeholder" | "api" | "desktop-sqlite";
  getSpendingSummary(filters?: AnalyticsFilters): Promise<SpendingSummary[]>;
  getSpendingSeries(granularity: "day" | "week" | "month", filters?: AnalyticsFilters): Promise<SpendingPoint[]>;
  getSpendingByStore(filters?: AnalyticsFilters): Promise<NamedAmount[]>;
  getSpendingByCategory(filters?: AnalyticsFilters): Promise<NamedAmount[]>;
  getPriceWatch(filters?: AnalyticsFilters): Promise<PriceWatchRow[]>;
  /** Library search across products, barcodes, brands, stores, trips and price windows. */
  searchProducts(filters?: SearchFilters): Promise<ProductSearchRow[]>;
  /** Per-product purchase and price statistics (specs.md "Product Analytics"). */
  getProductAnalytics(filters?: AnalyticsFilters): Promise<ProductAnalyticsRow[]>;
  /** Visits, basket size/cost, last visit per store (specs.md "Store Analytics"). */
  getStoreAnalytics(filters?: AnalyticsFilters): Promise<StoreAnalyticsRow[]>;
  /** Spending, frequency and trend per category (specs.md "Category Analytics"). */
  getCategoryAnalytics(filters?: AnalyticsFilters): Promise<CategoryAnalyticsRow[]>;
  /** Most/least purchased, basket size, trip cost (specs.md "Shopping Behavior"). */
  getShoppingBehavior(filters?: AnalyticsFilters): Promise<ShoppingBehavior[]>;
  /** Inflation, increases/decreases, seasonal and unit-price trends (specs.md "Price Intelligence"). */
  getPriceIntelligence(filters?: AnalyticsFilters): Promise<PriceIntelligence[]>;
  /** Discrepancies, money saved, worst stores and most-mispriced products. */
  getReceiptAnalytics(filters?: AnalyticsFilters): Promise<ReceiptAnalytics[]>;
  /** Savings from corrected pricing: totals, by store and by month. */
  getSavingsSummary(filters?: AnalyticsFilters): Promise<SavingsSummary[]>;
  /** What is at home now: pantry quantity per product, soonest use-by first. */
  getPantry(): Promise<PantryRow[]>;
  /** Next month's projected spend per currency, with the history it came from. */
  getSpendingForecast(): Promise<SpendingForecast[]>;
  /** Products whose usual buying rhythm says they are due (specs.md recommendations). */
  getRecommendations(): Promise<RecommendationRow[]>;
  /** Saved price alerts evaluated against the latest observed price. */
  getPriceAlerts(): Promise<PriceAlertEvaluation[]>;
}

/** Next-month projection from the monthly spending series. */
export interface SpendingForecast {
  currency: string;
  history: SpendingPoint[];
  nextMonthMinor: number | null;
  trendPerMonthMinor: number | null;
}

/** A product bought often enough to have a cadence. */
export interface RecommendationRow {
  productId: string;
  productName: string | null;
  cadenceDays: number;
  lastPurchasedAt: number;
  daysSinceLast: number;
  overdue: boolean;
}

/** A saved price alert with its latest observed price. */
export interface PriceAlertEvaluation {
  productId: string;
  productName: string;
  currency: string;
  targetMinor: number;
  latestMinor: number;
  triggered: boolean;
}

/** One pantry line: SUM(quantity) across live lots. */
export interface PantryRow {
  productId: string;
  productName: string;
  totalQuantity: number;
  /** Soonest use-by date (epoch ms), or null when no lot is dated. */
  expiresAt: number | null;
  lotCount: number;
}

/** Empty results — the pre-backend state. */
export class PlaceholderDataSource implements DataSource {
  readonly kind = "placeholder" as const;

  async getSpendingSummary(_filters?: AnalyticsFilters): Promise<SpendingSummary[]> {
    return [];
  }
  async getSpendingSeries(
    _granularity: "day" | "week" | "month",
    _filters?: AnalyticsFilters,
  ): Promise<SpendingPoint[]> {
    return [];
  }
  async getSpendingByStore(_filters?: AnalyticsFilters): Promise<NamedAmount[]> {
    return [];
  }
  async getSpendingByCategory(_filters?: AnalyticsFilters): Promise<NamedAmount[]> {
    return [];
  }
  async getPriceWatch(_filters?: AnalyticsFilters): Promise<PriceWatchRow[]> {
    return [];
  }
  async searchProducts(_filters?: SearchFilters): Promise<ProductSearchRow[]> {
    return [];
  }
  async getProductAnalytics(_filters?: AnalyticsFilters): Promise<ProductAnalyticsRow[]> {
    return [];
  }
  async getStoreAnalytics(_filters?: AnalyticsFilters): Promise<StoreAnalyticsRow[]> {
    return [];
  }
  async getCategoryAnalytics(_filters?: AnalyticsFilters): Promise<CategoryAnalyticsRow[]> {
    return [];
  }
  async getShoppingBehavior(_filters?: AnalyticsFilters): Promise<ShoppingBehavior[]> {
    return [];
  }
  async getPriceIntelligence(_filters?: AnalyticsFilters): Promise<PriceIntelligence[]> {
    return [];
  }
  async getReceiptAnalytics(_filters?: AnalyticsFilters): Promise<ReceiptAnalytics[]> {
    return [];
  }
  async getSavingsSummary(_filters?: AnalyticsFilters): Promise<SavingsSummary[]> {
    return [];
  }
  async getPantry(): Promise<PantryRow[]> {
    return [];
  }
  async getSpendingForecast(): Promise<SpendingForecast[]> {
    return [];
  }
  async getRecommendations(): Promise<RecommendationRow[]> {
    return [];
  }
  async getPriceAlerts(): Promise<PriceAlertEvaluation[]> {
    return [];
  }
}

// ---------------------------------------------------------------------------
// API implementation (backend contract; dormant until a base URL is set)
// ---------------------------------------------------------------------------

export function getApiBaseUrl(): string | null {
  const url = process.env.NEXT_PUBLIC_API_BASE_URL;
  return typeof url === "string" && url !== "" ? url.replace(/\/$/, "") : null;
}

export class ApiDataSource implements DataSource {
  readonly kind = "api" as const;

  constructor(private readonly baseUrl: string) {}

  private async getJson<T>(path: string, filters: AnalyticsFilters = {}): Promise<T> {
    const params = new URLSearchParams();
    if (filters.rangeDays !== undefined) {
      params.set("rangeDays", String(filters.rangeDays));
    }
    if (filters.currency !== undefined) {
      params.set("currency", filters.currency);
    }
    if (filters.tzOffsetMinutes !== undefined) {
      params.set("tz", String(filters.tzOffsetMinutes));
    }
    const query = params.size > 0 ? `?${params.toString()}` : "";
    const token = await getApiAuthToken();
    const response = await fetch(`${this.baseUrl}${path}${query}`, {
      headers: token !== null ? { authorization: `Bearer ${token}` } : undefined,
    });
    if (!response.ok) {
      throw new Error(`API ${path} failed: HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  }

  async getSpendingSummary(filters?: AnalyticsFilters): Promise<SpendingSummary[]> {
    return this.getJson<SpendingSummary[]>("/analytics/spending-summary", filters);
  }
  async getSpendingSeries(
    granularity: "day" | "week" | "month",
    filters?: AnalyticsFilters,
  ): Promise<SpendingPoint[]> {
    return this.getJson<SpendingPoint[]>(
      `/analytics/spending-series?granularity=${granularity}`,
      filters,
    );
  }
  async getSpendingByStore(filters?: AnalyticsFilters): Promise<NamedAmount[]> {
    return this.getJson<NamedAmount[]>("/analytics/spending-by-store", filters);
  }
  async getSpendingByCategory(filters?: AnalyticsFilters): Promise<NamedAmount[]> {
    return this.getJson<NamedAmount[]>("/analytics/spending-by-category", filters);
  }
  async getPriceWatch(filters?: AnalyticsFilters): Promise<PriceWatchRow[]> {
    return this.getJson<PriceWatchRow[]>("/analytics/price-watch", filters);
  }
  searchProducts(filters: SearchFilters = {}): Promise<ProductSearchRow[]> {
    return this.getJson<ProductSearchRow[]>("/analytics/search", filters);
  }
  getProductAnalytics(filters?: AnalyticsFilters): Promise<ProductAnalyticsRow[]> {
    return this.getJson<ProductAnalyticsRow[]>("/analytics/products", filters);
  }
  getStoreAnalytics(filters?: AnalyticsFilters): Promise<StoreAnalyticsRow[]> {
    return this.getJson<StoreAnalyticsRow[]>("/analytics/stores", filters);
  }
  getCategoryAnalytics(filters?: AnalyticsFilters): Promise<CategoryAnalyticsRow[]> {
    return this.getJson<CategoryAnalyticsRow[]>("/analytics/categories", filters);
  }
  getShoppingBehavior(filters?: AnalyticsFilters): Promise<ShoppingBehavior[]> {
    return this.getJson<ShoppingBehavior[]>("/analytics/behavior", filters);
  }
  getPriceIntelligence(filters?: AnalyticsFilters): Promise<PriceIntelligence[]> {
    return this.getJson<PriceIntelligence[]>("/analytics/price-intelligence", filters);
  }
  getReceiptAnalytics(filters?: AnalyticsFilters): Promise<ReceiptAnalytics[]> {
    return this.getJson<ReceiptAnalytics[]>("/analytics/receipts", filters);
  }
  getSavingsSummary(filters?: AnalyticsFilters): Promise<SavingsSummary[]> {
    return this.getJson<SavingsSummary[]>("/analytics/savings", filters);
  }
  getPantry(): Promise<PantryRow[]> {
    return this.getJson<PantryRow[]>("/analytics/pantry");
  }
  getSpendingForecast(): Promise<SpendingForecast[]> {
    return this.getJson<SpendingForecast[]>("/analytics/forecast");
  }
  getRecommendations(): Promise<RecommendationRow[]> {
    return this.getJson<RecommendationRow[]>("/analytics/recommendations");
  }
  getPriceAlerts(): Promise<PriceAlertEvaluation[]> {
    return this.getJson<PriceAlertEvaluation[]>("/analytics/price-alerts");
  }
}

// ---------------------------------------------------------------------------
// Desktop SQLite implementation (Tauri plugin-sql; executor-injected so the
// exact SQL runs against better-sqlite3 in tests)
// ---------------------------------------------------------------------------

export interface SqlExecutor {
  select<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
}

interface SummarySqlRow {
  currency: string;
  total_minor: number;
  trip_count: number;
  shopping_days: number;
  item_count: number;
}

interface SeriesSqlRow {
  bucket: string;
  currency: string;
  total_minor: number;
}

interface NamedSqlRow {
  id: string | null;
  name: string | null;
  currency: string;
  total_minor: number;
}

interface PriceWatchSqlRow {
  product_id: string;
  product_name: string | null;
  currency: string;
  observation_count: number;
  latest_minor: number | null;
  average_minor: number | null;
  lowest_minor: number | null;
  highest_minor: number | null;
  previous_minor: number | null;
}

interface PriceMoveSqlRow {
  product_id: string;
  product_name: string | null;
  currency: string;
  observation_count: number;
  latest_minor: number | null;
  previous_minor: number | null;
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

interface DiscrepancySqlRow {
  currency: string;
  discrepancy_count: number | null;
  saved_minor: number | null;
  overcharge_minor: number | null;
}

const DAY_MS = 86_400_000;

/** Local calendar-day expression for a purchase timestamp (display timezone). */
function dayExpr(filters: AnalyticsFilters, column = "p.purchased_at"): string {
  return `date(${column} / 1000 + ${Math.round(filters.tzOffsetMinutes ?? 0) * 60}, 'unixepoch')`;
}

/** Local year-month expression (YYYY-MM) for a timestamp (display timezone). */
function monthExpr(filters: AnalyticsFilters, column = "p.purchased_at"): string {
  return `strftime('%Y-%m', ${column} / 1000 + ${Math.round(filters.tzOffsetMinutes ?? 0) * 60}, 'unixepoch')`;
}

/** Least-squares fit over evenly spaced monthly totals; needs 3+ points. */
function projectNextMonth(values: number[]): { slope: number; next: number } | null {
  if (values.length < 3) {
    return null;
  }
  const n = values.length;
  const meanX = (n - 1) / 2;
  const meanY = values.reduce((sum, value) => sum + value, 0) / n;
  let numerator = 0;
  let denominator = 0;
  for (let x = 0; x < n; x++) {
    numerator += (x - meanX) * (values[x] - meanY);
    denominator += (x - meanX) ** 2;
  }
  const slope = denominator === 0 ? 0 : numerator / denominator;
  const intercept = meanY - slope * meanX;
  return { slope: Math.round(slope), next: Math.max(0, Math.round(intercept + slope * n)) };
}

/** Purchases whose receipt price disagreed with the shelf price. */
function discrepancyWhere(filters: AnalyticsFilters): { sql: string; params: unknown[] } {
  const base = purchasesWhere(filters);
  return {
    sql: `${base.sql} AND p.price_discrepancy_minor IS NOT NULL AND p.price_discrepancy_minor != 0`,
    params: base.params,
  };
}

function purchasesWhere(filters: AnalyticsFilters): { sql: string; params: unknown[] } {
  const conditions = ["p.deleted_at IS NULL"];
  const params: unknown[] = [];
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

export class DesktopSqliteDataSource implements DataSource {
  readonly kind = "desktop-sqlite" as const;

  constructor(private readonly executor: SqlExecutor) {}

  async getPantry(): Promise<PantryRow[]> {
    const rows = await this.executor.select<{
      product_id: string;
      product_name: string;
      total_quantity: number;
      expires_at: number | null;
      lot_count: number;
    }>(
      `SELECT i.product_id AS product_id,
              pr.name AS product_name,
              SUM(i.quantity) AS total_quantity,
              MIN(i.expires_at) AS expires_at,
              COUNT(*) AS lot_count
       FROM pantry_items i
       JOIN products pr ON pr.id = i.product_id
       WHERE i.deleted_at IS NULL AND pr.deleted_at IS NULL
       GROUP BY i.product_id, pr.name
       HAVING SUM(i.quantity) > 0
       ORDER BY (MIN(i.expires_at) IS NULL), MIN(i.expires_at), pr.name, i.product_id`,
    );
    return rows.map((row) => ({
      productId: row.product_id,
      productName: row.product_name,
      totalQuantity: Number(row.total_quantity),
      expiresAt: row.expires_at === null || row.expires_at === undefined ? null : Number(row.expires_at),
      lotCount: Number(row.lot_count),
    }));
  }

  async getSpendingForecast(): Promise<SpendingForecast[]> {
    const series = await this.getSpendingSeries("month", {});
    const byCurrency = new Map<string, SpendingPoint[]>();
    for (const point of series) {
      const list = byCurrency.get(point.currency) ?? [];
      list.push(point);
      byCurrency.set(point.currency, list);
    }
    const out: SpendingForecast[] = [];
    for (const [currency, points] of byCurrency) {
      const history = points.slice(-6).sort((a, b) => a.date.localeCompare(b.date));
      const projection = projectNextMonth(history.map((point) => point.amountMinor));
      out.push({
        currency,
        history,
        nextMonthMinor: projection?.next ?? null,
        trendPerMonthMinor: projection?.slope ?? null,
      });
    }
    return out.sort((a, b) => a.currency.localeCompare(b.currency));
  }

  async getRecommendations(): Promise<RecommendationRow[]> {
    const rows = await this.executor.select<{
      product_id: string;
      product_name: string | null;
      purchase_count: number;
      first_at: number;
      last_at: number;
    }>(
      `SELECT p.product_id AS product_id,
              pr.name AS product_name,
              COUNT(*) AS purchase_count,
              MIN(p.purchased_at) AS first_at,
              MAX(p.purchased_at) AS last_at
       FROM purchases p
       LEFT JOIN products pr ON pr.id = p.product_id
       WHERE p.deleted_at IS NULL
       GROUP BY p.product_id, pr.name
       HAVING COUNT(*) >= 2`,
    );
    const nowMs = Date.now();
    const out: RecommendationRow[] = [];
    for (const row of rows) {
      const count = Number(row.purchase_count);
      const first = Number(row.first_at);
      const last = Number(row.last_at);
      const cadenceMs = (last - first) / (count - 1);
      if (cadenceMs <= 0) {
        continue;
      }
      const cadenceDays = Math.round(cadenceMs / (24 * 60 * 60 * 1000));
      if (cadenceDays < 1) {
        continue; // Same-day repeats are one shopping run, not a rhythm.
      }
      const daysSinceLast = Math.floor((nowMs - last) / (24 * 60 * 60 * 1000));
      out.push({
        productId: row.product_id,
        productName: row.product_name ?? null,
        cadenceDays,
        lastPurchasedAt: last,
        daysSinceLast,
        overdue: daysSinceLast >= cadenceDays,
      });
    }
    return out.sort((a, b) => b.daysSinceLast - b.cadenceDays - (a.daysSinceLast - a.cadenceDays));
  }

  async getPriceAlerts(): Promise<PriceAlertEvaluation[]> {
    const rows = await this.executor.select<{
      product_id: string;
      product_name: string | null;
      currency: string;
      target_minor: number;
      latest_minor: number | null;
    }>(
      `SELECT a.product_id AS product_id,
              pr.name AS product_name,
              a.currency AS currency,
              a.target_minor AS target_minor,
              (
                SELECT p.regular_price_minor FROM prices p
                WHERE p.product_id = a.product_id AND p.currency = a.currency AND p.deleted_at IS NULL
                ORDER BY p.captured_at DESC, p.id DESC LIMIT 1
              ) AS latest_minor
       FROM price_alerts a
       LEFT JOIN products pr ON pr.id = a.product_id
       WHERE a.deleted_at IS NULL
       ORDER BY pr.name, a.product_id`,
    );
    return rows.map((row) => ({
      productId: row.product_id,
      productName: row.product_name ?? row.product_id,
      currency: row.currency,
      targetMinor: Number(row.target_minor),
      latestMinor: row.latest_minor === null || row.latest_minor === undefined ? -1 : Number(row.latest_minor),
      triggered: row.latest_minor !== null && row.latest_minor !== undefined && Number(row.latest_minor) <= Number(row.target_minor),
    }));
  }

  /** Applies the shared embedded migrations (same SQL as mobile) exactly once. */
  async initialize(): Promise<void> {
    const rows = await this.executor.select<{ user_version: number }>("PRAGMA user_version");
    const current = rows[0]?.user_version ?? 0;
    for (let index = current; index < migrations.length; index++) {
      for (const statement of migrations[index].statements) {
        await this.executor.exec(statement);
      }
      await this.executor.exec(`PRAGMA user_version = ${index + 1}`);
    }
  }

  async getSpendingSummary(filters: AnalyticsFilters = {}): Promise<SpendingSummary[]> {
    const where = purchasesWhere(filters);
    const rows = await this.executor.select<SummarySqlRow>(
      `SELECT p.currency AS currency,
              SUM(p.shelf_price_minor * p.quantity) AS total_minor,
              COUNT(DISTINCT date(p.purchased_at / 1000, 'unixepoch') || '@' || COALESCE(p.store_id, '-')) AS trip_count,
              COUNT(DISTINCT date(p.purchased_at / 1000, 'unixepoch')) AS shopping_days,
              SUM(p.quantity) AS item_count
       FROM purchases p
       WHERE ${where.sql}
       GROUP BY p.currency`,
      where.params,
    );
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

  async getSpendingSeries(
    granularity: "day" | "week" | "month",
    filters: AnalyticsFilters = {},
  ): Promise<SpendingPoint[]> {
    const format =
      granularity === "month" ? "%Y-%m-01" : granularity === "week" ? "%Y-%W" : "%Y-%m-%d";
    const where = purchasesWhere(filters);
    const rows = await this.executor.select<SeriesSqlRow>(
      `SELECT strftime('${format}', p.purchased_at / 1000, 'unixepoch') AS bucket,
              p.currency AS currency,
              SUM(p.shelf_price_minor * p.quantity) AS total_minor
       FROM purchases p
       WHERE ${where.sql}
       GROUP BY bucket, p.currency
       ORDER BY bucket`,
      where.params,
    );
    return rows.map((row) => ({
      date: row.bucket,
      amountMinor: Number(row.total_minor ?? 0),
      currency: row.currency,
    }));
  }

  private async namedAmounts(
    joinColumn: "p.store_id" | "pr.category_id",
    nameSource: string,
    filters: AnalyticsFilters,
  ): Promise<NamedAmount[]> {
    const where = purchasesWhere(filters);
    const rows = await this.executor.select<NamedSqlRow>(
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
      where.params,
    );
    return rows.map((row) => ({
      id: row.id ?? "unassigned",
      name: row.name ?? (row.id === null ? "No store" : "Uncategorized"),
      amountMinor: Number(row.total_minor ?? 0),
      currency: row.currency,
    }));
  }

  async getSpendingByStore(filters: AnalyticsFilters = {}): Promise<NamedAmount[]> {
    return this.namedAmounts("p.store_id", "s.name", filters);
  }

  async getSpendingByCategory(filters: AnalyticsFilters = {}): Promise<NamedAmount[]> {
    return this.namedAmounts("pr.category_id", "c.name", filters);
  }

  async getPriceWatch(filters: AnalyticsFilters = {}): Promise<PriceWatchRow[]> {
    const conditions = ["pr.deleted_at IS NULL", "p.deleted_at IS NULL"];
    const params: unknown[] = [];
    if (filters.currency !== undefined) {
      conditions.push("p.currency = ?");
      params.push(filters.currency);
    }
    if (filters.rangeDays !== undefined) {
      conditions.push("p.captured_at >= ?");
      params.push(Date.now() - filters.rangeDays * DAY_MS);
    }
    const rows = await this.executor.select<PriceWatchSqlRow>(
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
      params,
    );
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
        row.latest_minor === null || row.previous_minor === null || Number(row.previous_minor) === 0
          ? null
          : Math.round(((Number(row.latest_minor) - Number(row.previous_minor)) / Number(row.previous_minor)) * 1000) / 10,
      latestAtLowest: row.latest_minor !== null && Number(row.latest_minor) === Number(row.lowest_minor),
      latestAtHighest: row.latest_minor !== null && Number(row.latest_minor) === Number(row.highest_minor),
    }));
  }

  async searchProducts(filters: SearchFilters = {}): Promise<ProductSearchRow[]> {
    const conditions = ["pr.deleted_at IS NULL", "pr.archived_at IS NULL"];
    const params: unknown[] = [];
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
    const rows = await this.executor.select<SearchSqlRow>(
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
      params,
    );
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

  async getProductAnalytics(filters: AnalyticsFilters = {}): Promise<ProductAnalyticsRow[]> {
    const where = purchasesWhere(filters);
    const priceConditions = ["p.deleted_at IS NULL", "pr.deleted_at IS NULL"];
    const priceParams: unknown[] = [];
    if (filters.currency !== undefined) {
      priceConditions.push("p.currency = ?");
      priceParams.push(filters.currency);
    }
    if (filters.rangeDays !== undefined) {
      priceConditions.push("p.captured_at >= ?");
      priceParams.push(Date.now() - filters.rangeDays * DAY_MS);
    }

    const [purchaseRows, priceRows] = await Promise.all([
      this.executor.select<ProductPurchasesSqlRow>(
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
        where.params,
      ),
      this.executor.select<ProductPricesSqlRow>(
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
        priceParams,
      ),
    ]);

    const pricesByProduct = new Map(priceRows.map((row) => [row.product_id, row]));
    const results: ProductAnalyticsRow[] = [];
    for (const purchase of purchaseRows) {
      const price = pricesByProduct.get(purchase.product_id);
      const purchaseCount = Number(purchase.purchase_count);
      const first = purchase.first_purchased_at === null ? null : Number(purchase.first_purchased_at);
      const last = purchase.last_purchased_at === null ? null : Number(purchase.last_purchased_at);
      const spanDays = first !== null && last !== null ? (last - first) / DAY_MS : 0;
      const previous = price?.previous_minor === null || price?.previous_minor === undefined ? null : Number(price.previous_minor);
      const latest = price?.latest_minor === null || price?.latest_minor === undefined ? null : Number(price.latest_minor);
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
        averageMinor: price === undefined || price.average_minor === null ? null : Math.round(Number(price.average_minor)),
        lowestMinor: price === undefined || price.lowest_minor === null ? null : Number(price.lowest_minor),
        highestMinor: price === undefined || price.highest_minor === null ? null : Number(price.highest_minor),
        bestPriceAt: price === undefined || price.best_at === null ? null : Number(price.best_at),
        trendPercent:
          latest === null || previous === null || previous === 0
            ? null
            : Math.round(((latest - previous) / previous) * 1000) / 10,
        latestAtLowest: latest !== null && price !== undefined && price.lowest_minor !== null && latest === Number(price.lowest_minor),
        latestAtHighest: latest !== null && price !== undefined && price.highest_minor !== null && latest === Number(price.highest_minor),
      });
    }
    return results.sort((a, b) => b.purchaseCount - a.purchaseCount || a.productName.localeCompare(b.productName));
  }

  async getStoreAnalytics(filters: AnalyticsFilters = {}): Promise<StoreAnalyticsRow[]> {
    const where = purchasesWhere(filters);
    const day = dayExpr(filters);
    const rows = await this.executor.select<StoreSqlRow>(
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
      where.params,
    );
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
        lastVisitAt: row.last_visit_at === null ? null : Number(row.last_visit_at),
        distinctProducts: Number(row.distinct_products ?? 0),
      };
    });
  }

  async getCategoryAnalytics(filters: AnalyticsFilters = {}): Promise<CategoryAnalyticsRow[]> {
    const where = purchasesWhere(filters);
    const rows = await this.executor.select<CategorySqlRow>(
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
      where.params,
    );
    // Trend = second half of the observed span vs the first half, per category.
    const trendRows = await this.executor.select<{ category_id: string; currency: string; half: number; total: number | null }>(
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
      where.params,
    );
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
        firstAt: row.first_at === null ? null : Number(row.first_at),
        lastAt: row.last_at === null ? null : Number(row.last_at),
        trendPercent:
          firstHalf === null || secondHalf === null || firstHalf === 0
            ? null
            : Math.round(((secondHalf - firstHalf) / firstHalf) * 1000) / 10,
      };
    });
  }

  async getShoppingBehavior(filters: AnalyticsFilters = {}): Promise<ShoppingBehavior[]> {
    const summaries = await this.getSpendingSummary(filters);
    const where = purchasesWhere(filters);
    const endpoints = await this.executor.select<BehaviorSqlRow>(
      `SELECT p.product_id AS product_id,
              pr.name AS name,
              p.currency AS currency,
              COUNT(*) AS purchase_count,
              SUM(p.quantity) AS total_quantity
       FROM purchases p
       JOIN products pr ON pr.id = p.product_id
       WHERE ${where.sql}
       GROUP BY p.product_id, p.currency`,
      where.params,
    );
    return summaries.map((summary) => {
      const rows = endpoints.filter((row) => row.currency === summary.currency);
      const lines: BehaviorProductLine[] = rows
        .map((row) => ({
          productId: row.product_id,
          name: row.name,
          purchaseCount: Number(row.purchase_count),
          totalQuantity: Number(row.total_quantity),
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

  async getPriceIntelligence(filters: AnalyticsFilters = {}): Promise<PriceIntelligence[]> {
    const conditions = ["p.deleted_at IS NULL", "pr.deleted_at IS NULL"];
    const params: unknown[] = [];
    if (filters.currency !== undefined) {
      conditions.push("p.currency = ?");
      params.push(filters.currency);
    }
    if (filters.rangeDays !== undefined) {
      conditions.push("p.captured_at >= ?");
      params.push(Date.now() - filters.rangeDays * DAY_MS);
    }
    const moveRows = await this.executor.select<PriceMoveSqlRow>(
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
      params,
    );

    const seasonalRows = await this.executor.select<{ month: number; average_minor: number | null; currency: string }>(
      `SELECT CAST(strftime('%m', p.captured_at / 1000, 'unixepoch') AS INTEGER) AS month,
              AVG(p.regular_price_minor) AS average_minor,
              p.currency AS currency
       FROM prices p
       WHERE p.deleted_at IS NULL${filters.currency !== undefined ? " AND p.currency = ?" : ""}
       GROUP BY month, p.currency
       ORDER BY month`,
      filters.currency !== undefined ? [filters.currency] : [],
    );

    const unitConditions = ["p.deleted_at IS NULL", "p.unit_price_minor IS NOT NULL"];
    const unitParams: unknown[] = [];
    if (filters.currency !== undefined) {
      unitConditions.push("p.currency = ?");
      unitParams.push(filters.currency);
    }
    const unitRows = await this.executor.select<{ month: string; average_minor: number | null; currency: string }>(
      `SELECT strftime('%Y-%m', p.purchased_at / 1000 + ${Math.round(filters.tzOffsetMinutes ?? 0) * 60}, 'unixepoch') AS month,
              AVG(p.unit_price_minor) AS average_minor,
              p.currency AS currency
       FROM purchases p
       WHERE ${unitConditions.join(" AND ")}
       GROUP BY month, p.currency
       ORDER BY month`,
      unitParams,
    );

    const moves: PriceMove[] = [];
    let weightedSum = 0;
    let weightedCount = 0;
    let currency = filters.currency ?? moveRows[0]?.currency;
    for (const row of moveRows) {
      currency = row.currency;
      const latest = row.latest_minor === null ? null : Number(row.latest_minor);
      const previous = row.previous_minor === null ? null : Number(row.previous_minor);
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
        inflationPercent:
          weightedCount === 0 ? null : Math.round((weightedSum / weightedCount) * 10) / 10,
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

  async getReceiptAnalytics(filters: AnalyticsFilters = {}): Promise<ReceiptAnalytics[]> {
    const where = discrepancyWhere(filters);
    const rows = await this.executor.select<DiscrepancySqlRow>(
      `SELECT p.currency AS currency,
              COUNT(*) AS discrepancy_count,
              SUM(CASE WHEN p.price_discrepancy_minor < 0 THEN -p.price_discrepancy_minor * p.quantity ELSE 0 END) AS saved_minor,
              SUM(CASE WHEN p.price_discrepancy_minor > 0 THEN p.price_discrepancy_minor * p.quantity ELSE 0 END) AS overcharge_minor
       FROM purchases p
       WHERE ${where.sql}
       GROUP BY p.currency`,
      where.params,
    );
    const storeRows = await this.executor.select<{ store_id: string | null; name: string | null; currency: string; count: number | null; overcharge: number | null }>(
      `SELECT p.store_id AS store_id, s.name AS name, p.currency AS currency,
              COUNT(*) AS count,
              SUM(CASE WHEN p.price_discrepancy_minor > 0 THEN p.price_discrepancy_minor * p.quantity ELSE 0 END) AS overcharge
       FROM purchases p LEFT JOIN stores s ON s.id = p.store_id
       WHERE ${where.sql}
       GROUP BY p.store_id, p.currency
       ORDER BY count DESC`,
      where.params,
    );
    const productRows = await this.executor.select<{ product_id: string; name: string | null; currency: string; count: number | null }>(
      `SELECT p.product_id AS product_id, pr.name AS name, p.currency AS currency, COUNT(*) AS count
       FROM purchases p JOIN products pr ON pr.id = p.product_id
       WHERE ${where.sql}
       GROUP BY p.product_id, p.currency
       ORDER BY count DESC`,
      where.params,
    );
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

  async getSavingsSummary(filters: AnalyticsFilters = {}): Promise<SavingsSummary[]> {
    const analytics = await this.getReceiptAnalytics(filters);
    const where = discrepancyWhere(filters);
    const storeRows = await this.executor.select<{ store_id: string | null; name: string | null; currency: string; saved: number | null }>(
      `SELECT p.store_id AS store_id, s.name AS name, p.currency AS currency,
              SUM(CASE WHEN p.price_discrepancy_minor < 0 THEN -p.price_discrepancy_minor * p.quantity ELSE 0 END) AS saved
       FROM purchases p LEFT JOIN stores s ON s.id = p.store_id
       WHERE ${where.sql}
       GROUP BY p.store_id, p.currency
       HAVING saved > 0
       ORDER BY saved DESC`,
      where.params,
    );
    const month = monthExpr(filters, "p.purchased_at");
    const monthRows = await this.executor.select<{ month: string; currency: string; saved: number | null }>(
      `SELECT ${month} AS month, p.currency AS currency,
              SUM(CASE WHEN p.price_discrepancy_minor < 0 THEN -p.price_discrepancy_minor * p.quantity ELSE 0 END) AS saved
       FROM purchases p
       WHERE ${where.sql}
       GROUP BY month, p.currency
       ORDER BY month`,
      where.params,
    );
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
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

let desktopSourcePromise: Promise<DataSource | null> | null = null;

/** Desktop path: dynamically loads the Tauri SQL plugin and prepares the replica. */
async function loadDesktopSource(): Promise<DataSource | null> {
  try {
    const { default: Database } = await import("@tauri-apps/plugin-sql");
    const db = await Database.load("sqlite:yaga.db");
    const source = new DesktopSqliteDataSource({
      select: (sql, params) => db.select(sql, params),
      exec: (sql) => db.execute(sql).then(() => undefined),
    });
    await source.initialize();
    return source;
  } catch (cause) {
    console.error("Desktop SQLite replica unavailable:", cause);
    return null;
  }
}

/**
 * Platform selection (spec: platform-specific behavior lives behind shared
 * interfaces). Tauri → local SQLite replica; API base URL configured →
 * backend; otherwise placeholder empty states.
 */
export async function resolveDataSource(): Promise<DataSource> {
  if (isTauriRuntime()) {
    desktopSourcePromise ??= loadDesktopSource();
    const source = await desktopSourcePromise;
    if (source !== null) {
      return source;
    }
  }
  const baseUrl = getApiBaseUrl();
  if (baseUrl !== null) {
    return new ApiDataSource(baseUrl);
  }
  return new PlaceholderDataSource();
}
