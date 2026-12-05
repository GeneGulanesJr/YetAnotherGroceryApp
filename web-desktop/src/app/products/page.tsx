"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  resolveDataSource,
  type AnalyticsFilters,
  type DataSource,
  type ProductAnalyticsRow,
} from "@/lib/data-source";
import { getTimezoneOffsetMinutes } from "@/lib/data-management";
import { formatMoney } from "@/lib/money";

const RANGE_OPTIONS = [30, 90, 365] as const;

/**
 * Product analytics (specs.md "Product Analytics"): purchase history stats
 * and per-product price intelligence. Rows expand into the full stat set.
 */
export default function ProductsPage() {
  const [source, setSource] = useState<DataSource | null>(null);
  const [rangeDays, setRangeDays] = useState<number>(90);
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);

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
  const products = useQuery({
    queryKey: ["product-analytics", source?.kind, rangeDays],
    queryFn: () => source!.getProductAnalytics(filters),
    enabled: source !== null,
  });

  const rows = useMemo(() => {
    const all = products.data ?? [];
    const needle = query.trim().toLowerCase();
    if (needle === "") return all;
    return all.filter(
      (row) =>
        row.productName.toLowerCase().includes(needle) ||
        row.productId.toLowerCase().includes(needle),
    );
  }, [products.data, query]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Product Analytics</h2>
          <p className="text-sm text-muted-foreground">
            Purchase history, price trends, and unit-price intelligence per product.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter products…"
            className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            aria-label="Filter products"
          />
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

      <Card>
        <CardHeader>
          <CardTitle>Products</CardTitle>
        </CardHeader>
        <CardContent>
          {products.isError ? (
            <p className="text-sm text-destructive">Could not load products: {(products.error as Error).message}</p>
          ) : products.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No products with purchases or price observations in this range yet.
            </p>
          ) : (
            <div className="space-y-2">
              {rows.map((row) => (
                <ProductRow
                  key={row.productId}
                  row={row}
                  expanded={expandedId === row.productId}
                  onToggle={() => setExpandedId(expandedId === row.productId ? null : row.productId)}
                />
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function ProductRow({
  row,
  expanded,
  onToggle,
}: {
  row: ProductAnalyticsRow;
  expanded: boolean;
  onToggle: () => void;
}) {
  const money = (minor: number | null) =>
    minor === null ? "—" : formatMoney({ amountMinor: minor, currency: row.currency });
  return (
    <div className="rounded-lg border border-input">
      <Button
        type="button"
        variant="ghost"
        className="flex w-full items-center justify-between px-3 py-2 text-left font-normal"
        onClick={onToggle}
        aria-expanded={expanded}
      >
        <span className="font-medium">{row.productName}</span>
        <span className="flex items-center gap-3 text-sm text-muted-foreground">
          <span>last {money(row.latestMinor)}</span>
          <span>{row.purchaseCount} purchases</span>
          {row.trendPercent !== null ? (
            <span className={row.trendPercent > 0 ? "text-destructive" : "text-emerald-600"}>
              {row.trendPercent > 0 ? "▲" : "▼"} {Math.abs(row.trendPercent)}%
            </span>
          ) : null}
          {row.latestAtLowest ? (
            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs text-emerald-700">at low</span>
          ) : null}
          {row.latestAtHighest ? (
            <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs text-red-700">at high</span>
          ) : null}
        </span>
      </Button>
      {expanded ? (
        <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 border-t border-input px-3 py-3 text-sm md:grid-cols-3">
          <Stat label="Lowest" value={money(row.lowestMinor)} />
          <Stat label="Average" value={money(row.averageMinor)} />
          <Stat label="Highest" value={money(row.highestMinor)} />
          <Stat
            label="Best price on"
            value={row.bestPriceAt === null ? "—" : new Date(row.bestPriceAt).toLocaleDateString()}
          />
          <Stat label="Total quantity" value={String(row.totalQuantity)} />
          <Stat label="Average quantity" value={String(row.averageQuantity)} />
          <Stat
            label="First purchase"
            value={row.firstPurchasedAt === null ? "—" : new Date(row.firstPurchasedAt).toLocaleDateString()}
          />
          <Stat
            label="Last purchase"
            value={row.lastPurchasedAt === null ? "—" : new Date(row.lastPurchasedAt).toLocaleDateString()}
          />
          <Stat
            label="Bought about every"
            value={row.averageDaysBetweenPurchases === null ? "—" : `${row.averageDaysBetweenPurchases} days`}
          />
          <Stat label="Favourite store" value={row.favoriteStoreName ?? "—"} />
          <Stat label="Observations" value={String(row.observationCount)} />
          <Stat label="Favourite store" value={row.favoriteStoreName ?? "—"} />
        </dl>
      ) : null}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}
