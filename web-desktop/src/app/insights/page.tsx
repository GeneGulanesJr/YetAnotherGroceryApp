"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  resolveDataSource,
  type AnalyticsFilters,
  type DataSource,
} from "@/lib/data-source";
import { getTimezoneOffsetMinutes } from "@/lib/data-management";
import { formatMoney } from "@/lib/money";

const RANGE_OPTIONS = [30, 90, 365] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Insights (specs.md "Category Analytics", "Shopping Behavior",
 * "Price Intelligence"): category trends, shopping habits, personal grocery
 * inflation, seasonal prices and unit-price trends.
 */
export default function InsightsPage() {
  const [source, setSource] = useState<DataSource | null>(null);
  const [rangeDays, setRangeDays] = useState<number>(365);

  useEffect(() => {
    let alive = true;
    void resolveDataSource().then((resolved) => {
      if (alive) setSource(resolved);
    });
    return () => {
      alive = false;
    };
  }, []);

  const filters: AnalyticsFilters = { rangeDays, tzOffsetMinutes: getTimezoneOffsetMinutes() };
  const categories = useQuery({
    queryKey: ["category-analytics", source?.kind, rangeDays],
    queryFn: () => source!.getCategoryAnalytics(filters),
    enabled: source !== null,
  });
  const behavior = useQuery({
    queryKey: ["behavior", source?.kind, rangeDays],
    queryFn: () => source!.getShoppingBehavior(filters),
    enabled: source !== null,
  });
  const intel = useQuery({
    queryKey: ["price-intelligence", source?.kind, rangeDays],
    queryFn: () => source!.getPriceIntelligence(filters),
    enabled: source !== null,
  });
  const forecast = useQuery({
    queryKey: ["spending-forecast", source?.kind],
    queryFn: () => source!.getSpendingForecast(),
    enabled: source !== null,
  });
  const recommendations = useQuery({
    queryKey: ["recommendations", source?.kind],
    queryFn: () => source!.getRecommendations(),
    enabled: source !== null,
  });
  const alerts = useQuery({
    queryKey: ["price-alerts", source?.kind],
    queryFn: () => source!.getPriceAlerts(),
    enabled: source !== null,
  });

  const primaryBehavior = behavior.data?.[0] ?? null;
  const primaryIntel = intel.data?.[0] ?? null;
  const currency = primaryBehavior?.currency ?? primaryIntel?.currency ?? "PHP";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Insights</h2>
          <p className="text-sm text-muted-foreground">
            Categories, shopping habits, price movements, seasonality and unit prices.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={rangeDays}
            onChange={(event) => setRangeDays(Number(event.target.value))}
            className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            aria-label="Date range"
          >
            {RANGE_OPTIONS.map((days) => (
              <option key={days} value={days}>
                {days === 365 ? "1 year" : `${days} days`}
              </option>
            ))}
          </select>
          <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">
            {source?.kind === "desktop-sqlite"
              ? "Local database"
              : source?.kind === "api"
                ? "Backend API"
                : "Not connected"}
          </span>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Category trends</CardTitle>
          </CardHeader>
          <CardContent>
            <Table
              loading={categories.isLoading}
              empty="No category spending in this range yet."
              headers={["Category", "Total", "Purchases", "Trend"]}
              rows={(categories.data ?? []).map((row) => [
                row.name,
                formatMoney({ amountMinor: row.totalMinor, currency: row.currency }),
                String(row.purchaseCount),
                row.trendPercent === null
                  ? "—"
                  : `${row.trendPercent > 0 ? "▲" : "▼"} ${Math.abs(row.trendPercent)}%`,
              ])}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Shopping behavior</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {primaryBehavior === null ? (
              <p className="text-muted-foreground">No purchases in this range yet.</p>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <Stat label="Trips" value={String(primaryBehavior.trips)} />
                  <Stat label="Shopping days" value={String(primaryBehavior.shoppingDays)} />
                  <Stat
                    label="Average trip"
                    value={formatMoney({ amountMinor: primaryBehavior.averageTripMinor, currency })}
                  />
                  <Stat label="Average basket" value={`${primaryBehavior.averageBasketItems} items`} />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <ListBlock title="Most purchased" lines={primaryBehavior.mostPurchased} />
                  <ListBlock title="Least purchased" lines={primaryBehavior.leastPurchased} />
                </div>
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Spending forecast</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            {forecast.isLoading ? (
              <p className="text-muted-foreground">Loading…</p>
            ) : (forecast.data ?? []).length === 0 ? (
              <p className="text-muted-foreground">No monthly history to project from yet.</p>
            ) : (
              (forecast.data ?? []).map((row) => (
                <div key={row.currency}>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-medium">{row.currency}</span>
                    <span>
                      {row.nextMonthMinor === null
                        ? "Needs 3+ months of history"
                        : `Next month ≈ ${formatMoney({ amountMinor: row.nextMonthMinor, currency: row.currency })}`}
                    </span>
                  </div>
                  {row.trendPerMonthMinor !== null ? (
                    <div className="text-xs text-muted-foreground">
                      trend {row.trendPerMonthMinor > 0 ? "+" : ""}
                      {formatMoney({ amountMinor: row.trendPerMonthMinor, currency: row.currency })} per month
                    </div>
                  ) : null}
                  {row.history.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-2 text-xs">
                      {row.history.map((point) => (
                        <span key={point.date} className="rounded-full bg-muted px-2.5 py-0.5">
                          {point.date}: {formatMoney({ amountMinor: point.amountMinor, currency: row.currency })}
                        </span>
                      ))}
                    </div>
                  ) : null}
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Probably time to buy</CardTitle>
          </CardHeader>
          <CardContent>
            {recommendations.isLoading ? (
              <p className="text-sm text-muted-foreground">Loading…</p>
            ) : (recommendations.data ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No buying rhythm yet. Products bought twice or more get tracked here.
              </p>
            ) : (
              <ul className="space-y-1 text-sm">
                {(recommendations.data ?? []).slice(0, 8).map((row) => (
                  <li key={row.productId} className="flex items-baseline justify-between gap-2">
                    <span className="truncate">{row.productName ?? row.productId}</span>
                    <span className={row.overdue ? "text-destructive" : "text-muted-foreground"}>
                      every {row.cadenceDays}d · {row.daysSinceLast}d ago
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Price alerts</CardTitle>
        </CardHeader>
        <CardContent>
          <Table
            loading={alerts.isLoading}
            empty="No price alerts yet. Set a target price from a product on the phone."
            headers={["Product", "Target", "Latest", "Status"]}
            rows={(alerts.data ?? []).map((row) => [
              row.productName,
              formatMoney({ amountMinor: row.targetMinor, currency: row.currency }),
              row.latestMinor < 0
                ? "no price yet"
                : formatMoney({ amountMinor: row.latestMinor, currency: row.currency }),
              row.triggered ? "triggered" : "watching",
            ])}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Price intelligence</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          {primaryIntel === null ? (
            <p className="text-sm text-muted-foreground">No price history in this range yet.</p>
          ) : (
            <>
              <p className="text-sm">
                Personal grocery inflation over the window:{" "}
                <span className={`font-semibold ${primaryIntel.inflationPercent !== null && primaryIntel.inflationPercent > 0 ? "text-destructive" : "text-emerald-600"}`}>
                  {primaryIntel.inflationPercent === null
                    ? "no data"
                    : `${primaryIntel.inflationPercent > 0 ? "+" : ""}${primaryIntel.inflationPercent}%`}
                </span>
              </p>
              <div className="grid gap-4 md:grid-cols-2">
                <MoveList title="Recent increases" moves={primaryIntel.increases} currency={currency} />
                <MoveList title="Recent decreases" moves={primaryIntel.decreases} currency={currency} />
              </div>
              <div>
                <h3 className="mb-2 text-sm font-medium">Seasonal price index (average by calendar month)</h3>
                <div className="grid grid-cols-4 gap-2 text-sm md:grid-cols-12">
                  {MONTHS.map((name, index) => {
                    const entry = primaryIntel.seasonal.find((bucket) => bucket.month === index + 1);
                    return (
                      <div key={name} className="rounded-md border border-input px-2 py-1.5 text-center">
                        <div className="text-xs text-muted-foreground">{name}</div>
                        <div className="font-medium">
                          {entry === undefined ? "—" : formatMoney({ amountMinor: entry.averageMinor, currency })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              {primaryIntel.unitPriceTrend.length > 0 ? (
                <div>
                  <h3 className="mb-2 text-sm font-medium">Unit-price trend</h3>
                  <div className="flex flex-wrap gap-2 text-sm">
                    {primaryIntel.unitPriceTrend.map((point) => (
                      <span key={`${point.month}|${point.currency}`} className="rounded-full bg-muted px-2.5 py-0.5">
                        {point.month}:{" "}
                        <span className="font-medium">
                          {formatMoney({ amountMinor: point.averageMinor, currency: point.currency })}
                        </span>
                      </span>
                    ))}
                  </div>
                </div>
              ) : null}
            </>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function MoveList({
  title,
  moves,
  currency,
}: {
  title: string;
  moves: { productId: string; productName: string; oldMinor: number; newMinor: number; changePercent: number }[];
  currency: string;
}) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-medium">{title}</h3>
      {moves.length === 0 ? (
        <p className="text-sm text-muted-foreground">None.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {moves.map((move) => (
            <li key={move.productId} className="flex items-baseline justify-between gap-2">
              <span>{move.productName}</span>
              <span className={move.changePercent > 0 ? "text-destructive" : "text-emerald-600"}>
                {formatMoney({ amountMinor: move.oldMinor, currency })} →{" "}
                {formatMoney({ amountMinor: move.newMinor, currency })} ({move.changePercent > 0 ? "+" : ""}
                {move.changePercent}%)
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function ListBlock({ title, lines }: { title: string; lines: { productId: string; name: string; totalQuantity: number; purchaseCount: number }[] }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-medium">{title}</h3>
      {lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">None.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {lines.map((line) => (
            <li key={line.productId} className="flex items-baseline justify-between gap-2">
              <span className="truncate">{line.name}</span>
              <span className="text-muted-foreground">
                ×{line.totalQuantity} in {line.purchaseCount} purchases
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Table({
  loading,
  empty,
  headers,
  rows,
}: {
  loading: boolean;
  empty: string;
  headers: string[];
  rows: string[][];
}) {
  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b text-left text-muted-foreground">
            {headers.map((header) => (
              <th key={header} className="py-2 font-medium">
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={index} className="border-b last:border-0">
              {row.map((cell, cellIndex) => (
                <td key={cellIndex} className="py-2 pr-4">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-input px-2.5 py-1.5">
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="font-medium">{value}</div>
    </div>
  );
}
