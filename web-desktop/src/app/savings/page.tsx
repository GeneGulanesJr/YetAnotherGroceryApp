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
 * Savings (specs.md "Receipt Analytics" + "Savings Dashboard"): detected
 * pricing discrepancies, money saved, worst stores, most-mispriced products,
 * savings by store and by month, lifetime totals.
 */
export default function SavingsPage() {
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

  // Lifetime totals ignore the range filter; the breakdowns honour it.
  const lifetime = useQuery({
    queryKey: ["savings-lifetime", source?.kind],
    queryFn: () => source!.getSavingsSummary(),
    enabled: source !== null,
  });
  const filters: AnalyticsFilters = { rangeDays, tzOffsetMinutes: getTimezoneOffsetMinutes() };
  const savings = useQuery({
    queryKey: ["savings", source?.kind, rangeDays],
    queryFn: () => source!.getSavingsSummary(filters),
    enabled: source !== null,
  });
  const receipts = useQuery({
    queryKey: ["receipt-analytics", source?.kind, rangeDays],
    queryFn: () => source!.getReceiptAnalytics(filters),
    enabled: source !== null,
  });

  const primary = savings.data?.[0] ?? null;
  const lifetimePrimary = lifetime.data?.[0] ?? null;
  const receiptAnalytics = receipts.data?.[0] ?? null;
  const currency = primary?.currency ?? "PHP";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Savings</h2>
          <p className="text-sm text-muted-foreground">
            Money kept by checking receipts against shelf prices — and where it leaks.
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

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Metric
          label="Total saved"
          value={lifetime.isLoading ? "…" : formatMoney({ amountMinor: lifetimePrimary?.totalSavedMinor ?? 0, currency })}
          hint="Lifetime — receipt charged less than shelf"
        />
        <Metric
          label="Total overcharged"
          value={lifetime.isLoading ? "…" : formatMoney({ amountMinor: lifetimePrimary?.totalOverchargeMinor ?? 0, currency })}
          hint="Lifetime — receipt charged more than shelf"
        />
        <Metric
          label="Net savings"
          value={lifetime.isLoading ? "…" : formatMoney({ amountMinor: lifetimePrimary?.netSavingsMinor ?? 0, currency })}
          hint="Saved minus overcharged, lifetime"
        />
        <Metric
          label="Discrepancies"
          value={receipts.isLoading ? "…" : String(receiptAnalytics?.discrepancyCount ?? 0)}
          hint={`Last ${rangeDays} days`}
        />
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Savings by store</CardTitle>
          </CardHeader>
          <CardContent>
            <SimpleRows
              loading={savings.isLoading}
              empty="No undercharged purchases in this range yet."
              rows={(primary?.byStore ?? []).map((store) => ({
                key: store.id,
                label: store.name,
                value: formatMoney({ amountMinor: store.amountMinor, currency: store.currency }),
              }))}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Savings by month</CardTitle>
          </CardHeader>
          <CardContent>
            <SimpleRows
              loading={savings.isLoading}
              empty="No savings recorded in this range yet."
              rows={(primary?.byMonth ?? []).map((bucket) => ({
                key: bucket.date,
                label: bucket.date,
                value: formatMoney({ amountMinor: bucket.amountMinor, currency: bucket.currency }),
              }))}
            />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Stores with the most pricing issues</CardTitle>
          </CardHeader>
          <CardContent>
            <SimpleRows
              loading={receipts.isLoading}
              empty="No pricing discrepancies in this range yet."
              rows={(receiptAnalytics?.worstStores ?? []).map((store) => ({
                key: store.storeId,
                label: store.name,
                value: `${store.discrepancyCount} (${formatMoney({ amountMinor: store.overchargeMinor, currency })} over)`,
              }))}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Most frequently mispriced products</CardTitle>
          </CardHeader>
          <CardContent>
            <SimpleRows
              loading={receipts.isLoading}
              empty="No products mispriced in this range yet."
              rows={(receiptAnalytics?.mostMispriced ?? []).map((product) => ({
                key: product.productId,
                label: product.name,
                value: `${product.discrepancyCount}×`,
              }))}
            />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <Card>
      <CardContent className="pt-6">
        <div className="text-sm text-muted-foreground">{label}</div>
        <div className="mt-1 text-2xl font-bold tracking-tight">{value}</div>
        <div className="mt-1 text-xs text-muted-foreground">{hint}</div>
      </CardContent>
    </Card>
  );
}

function SimpleRows({
  loading,
  empty,
  rows,
}: {
  loading: boolean;
  empty: string;
  rows: { key: string; label: string; value: string }[];
}) {
  if (loading) {
    return <p className="text-sm text-muted-foreground">Loading…</p>;
  }
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <ul className="space-y-1.5 text-sm">
      {rows.map((row) => (
        <li key={row.key} className="flex items-baseline justify-between gap-3">
          <span>{row.label}</span>
          <span className="font-medium">{row.value}</span>
        </li>
      ))}
    </ul>
  );
}
