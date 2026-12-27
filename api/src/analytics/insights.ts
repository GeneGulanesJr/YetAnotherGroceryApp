/**
 * Forward-looking analytics (specs.md Future Features: trend forecasting,
 * personalized recommendations) plus the pantry read the desktop shows.
 *
 * Everything here takes AnalyticsFilters, so `householdId` scoping comes from
 * the same session-derived filter the rest of the analytics endpoints use.
 */
import type { ApiDb } from "../db/client.js";
import { getSpendingSeries, type AnalyticsFilters, type SpendingPoint } from "./queries.js";

export interface PantryRow {
  productId: string;
  productName: string;
  totalQuantity: number;
  expiresAt: number | null;
  lotCount: number;
}

/** What is at home right now: SUM(quantity) per product, soonest expiry first. */
export function getPantry(db: ApiDb, filters: AnalyticsFilters = {}): PantryRow[] {
  const conditions = ["i.deleted_at IS NULL", "pr.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (filters.householdId !== undefined) {
    conditions.push("i.household_id = ?");
    params.push(filters.householdId);
  }
  const rows = db.sqlite
    .prepare(
      `SELECT i.product_id AS product_id,
              pr.name AS product_name,
              SUM(i.quantity) AS total_quantity,
              MIN(i.expires_at) AS expires_at,
              COUNT(*) AS lot_count
       FROM pantry_items i
       JOIN products pr ON pr.id = i.product_id
       WHERE ${conditions.join(" AND ")}
       GROUP BY i.product_id, pr.name
       HAVING SUM(i.quantity) > 0
       ORDER BY (MIN(i.expires_at) IS NULL), MIN(i.expires_at), pr.name, i.product_id`,
    )
    .all(...params) as {
    product_id: string;
    product_name: string;
    total_quantity: number;
    expires_at: number | null;
    lot_count: number;
  }[];
  return rows.map((row) => ({
    productId: row.product_id,
    productName: row.product_name,
    totalQuantity: Number(row.total_quantity),
    expiresAt: row.expires_at === null ? null : Number(row.expires_at),
    lotCount: Number(row.lot_count),
  }));
}

export interface ForecastPoint {
  date: string;
  amountMinor: number;
}

export interface SpendingForecast {
  currency: string;
  /** Observed monthly totals, oldest first. */
  history: ForecastPoint[];
  /** Next bucket's projection; null when there is not enough history. */
  nextMonthMinor: number | null;
  /** Least-squares slope per month (positive = spending is trending up). */
  trendPerMonthMinor: number | null;
}

/**
 * Trend forecasting: least-squares line over the last six monthly totals per
 * currency, projected one month ahead. Deliberately plain arithmetic — the
 * point is a direction, not a prediction with a confidence interval.
 */
export function getSpendingForecast(db: ApiDb, filters: AnalyticsFilters = {}): SpendingForecast[] {
  const series: SpendingPoint[] = getSpendingSeries(db, "month", filters);
  const byCurrency = new Map<string, ForecastPoint[]>();
  for (const point of series) {
    const list = byCurrency.get(point.currency) ?? [];
    list.push({ date: point.date, amountMinor: point.amountMinor });
    byCurrency.set(point.currency, list);
  }

  const out: SpendingForecast[] = [];
  for (const [currency, points] of byCurrency) {
    const history = points.slice(-6).sort((a, b) => a.date.localeCompare(b.date));
    const projection = projectNext(history.map((point) => point.amountMinor));
    out.push({
      currency,
      history,
      nextMonthMinor: projection?.next ?? null,
      trendPerMonthMinor: projection?.slope ?? null,
    });
  }
  return out.sort((a, b) => a.currency.localeCompare(b.currency));
}

/** Least-squares fit over evenly spaced points; needs 3+ observations to mean anything. */
function projectNext(values: number[]): { slope: number; next: number } | null {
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

export interface RecommendationRow {
  productId: string;
  productName: string | null;
  /** Mean gap between purchases, in days. */
  cadenceDays: number;
  lastPurchasedAt: number;
  daysSinceLast: number;
  /** True when the gap has already passed the usual cadence. */
  overdue: boolean;
}

/**
 * Personalized recommendations: products bought often enough to have a
 * rhythm, in the order they are due to run out. `overdue` means the usual gap
 * has already passed; the rest are due soon.
 */
export function getRecommendations(db: ApiDb, filters: AnalyticsFilters = {}): RecommendationRow[] {
  const conditions = ["p.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (filters.householdId !== undefined) {
    conditions.push("p.household_id = ?");
    params.push(filters.householdId);
  }
  const rows = db.sqlite
    .prepare(
      `SELECT p.product_id AS product_id,
              pr.name AS product_name,
              COUNT(*) AS purchase_count,
              MIN(p.purchased_at) AS first_at,
              MAX(p.purchased_at) AS last_at
       FROM purchases p
       LEFT JOIN products pr ON pr.id = p.product_id
       WHERE ${conditions.join(" AND ")}
       GROUP BY p.product_id, pr.name
       HAVING COUNT(*) >= 2`,
    )
    .all(...params) as {
    product_id: string;
    product_name: string | null;
    purchase_count: number;
    first_at: number;
    last_at: number;
  }[];

  const nowMs = Date.now();
  const recommendations: RecommendationRow[] = [];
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
      continue; // Same-day repeats are a single shopping run, not a rhythm.
    }
    const daysSinceLast = Math.floor((nowMs - last) / (24 * 60 * 60 * 1000));
    recommendations.push({
      productId: row.product_id,
      productName: row.product_name ?? null,
      cadenceDays,
      lastPurchasedAt: last,
      daysSinceLast,
      overdue: daysSinceLast >= cadenceDays,
    });
  }
  // Overdue first, then the ones due soonest.
  return recommendations.sort(
    (a, b) => (b.daysSinceLast - b.cadenceDays) - (a.daysSinceLast - a.cadenceDays),
  );
}

export interface PriceAlertEvaluation {
  productId: string;
  productName: string;
  currency: string;
  targetMinor: number;
  latestMinor: number;
  /** True when the latest observed price is at or below the target. */
  triggered: boolean;
}

/**
 * Price alerts (specs.md Future Features): evaluates every alert the household
 * saved (synced `price_alerts` rows) against the latest observed price for
 * that product + currency. `triggered` is derived, never stored, so an alert
 * re-arms by itself when the price goes back up or a cheaper price is logged.
 */
export function getPriceAlerts(db: ApiDb, filters: AnalyticsFilters = {}): PriceAlertEvaluation[] {
  const conditions = ["a.deleted_at IS NULL"];
  const params: unknown[] = [];
  if (filters.householdId !== undefined) {
    conditions.push("a.household_id = ?");
    params.push(filters.householdId);
  }
  if (filters.currency !== undefined) {
    conditions.push("a.currency = ?");
    params.push(filters.currency);
  }
  const rows = db.sqlite
    .prepare(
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
       WHERE ${conditions.join(" AND ")}
       ORDER BY pr.name, a.product_id`,
    )
    .all(...params) as {
    product_id: string;
    product_name: string | null;
    currency: string;
    target_minor: number;
    latest_minor: number | null;
  }[];
  return rows.map((row) => ({
    productId: row.product_id,
    productName: row.product_name ?? row.product_id,
    currency: row.currency,
    targetMinor: Number(row.target_minor),
    latestMinor: row.latest_minor === null ? -1 : Number(row.latest_minor),
    triggered: row.latest_minor !== null && Number(row.latest_minor) <= Number(row.target_minor),
  }));
}
