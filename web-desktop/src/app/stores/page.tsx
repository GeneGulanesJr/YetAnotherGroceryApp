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

/**
 * Store analytics (specs.md "Store Analytics"): visits, average basket cost
 * and size, last visit, shopping frequency and variety per store.
 */
export default function StoresPage() {
  const [source, setSource] = useState<DataSource | null>(null);
  const [rangeDays, setRangeDays] = useState<number>(90);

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
  const stores = useQuery({
    queryKey: ["store-analytics", source?.kind, rangeDays],
    queryFn: () => source!.getStoreAnalytics(filters),
    enabled: source !== null,
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Store Analytics</h2>
          <p className="text-sm text-muted-foreground">
            Visits, average basket, shopping frequency and variety per store.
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

      <Card>
        <CardHeader>
          <CardTitle>Stores</CardTitle>
        </CardHeader>
        <CardContent>
          {stores.isError ? (
            <p className="text-sm text-destructive">Could not load stores: {(stores.error as Error).message}</p>
          ) : stores.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : (stores.data ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No store visits in this range yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 font-medium">Store</th>
                    <th className="py-2 font-medium">Visits</th>
                    <th className="py-2 font-medium">Total</th>
                    <th className="py-2 font-medium">Avg basket</th>
                    <th className="py-2 font-medium">Avg items</th>
                    <th className="py-2 font-medium">Products</th>
                    <th className="py-2 font-medium">Last visit</th>
                  </tr>
                </thead>
                <tbody>
                  {(stores.data ?? []).map((row) => (
                    <tr key={`${row.storeId}|${row.currency}`} className="border-b last:border-0">
                      <td className="py-2 pr-4 font-medium">{row.name}</td>
                      <td className="py-2 pr-4">{row.visits}</td>
                      <td className="py-2 pr-4">{formatMoney({ amountMinor: row.totalMinor, currency: row.currency })}</td>
                      <td className="py-2 pr-4">{formatMoney({ amountMinor: row.averageBasketMinor, currency: row.currency })}</td>
                      <td className="py-2 pr-4">{row.averageBasketItems}</td>
                      <td className="py-2 pr-4">{row.distinctProducts}</td>
                      <td className="py-2 pr-4">
                        {row.lastVisitAt === null ? "—" : new Date(row.lastVisitAt).toLocaleDateString()}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
