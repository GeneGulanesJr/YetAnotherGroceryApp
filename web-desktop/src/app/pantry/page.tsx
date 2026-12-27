"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { resolveDataSource, type DataSource } from "@/lib/data-source";

/**
 * Pantry inventory (specs.md "Pantry inventory"): what the phone says is at
 * home right now, read-only here — quantities are SUM(quantity) across live
 * lots and the date column is the soonest use-by across those lots.
 */
export default function PantryPage() {
  const [source, setSource] = useState<DataSource | null>(null);

  useEffect(() => {
    let alive = true;
    void resolveDataSource().then((resolved) => {
      if (alive) setSource(resolved);
    });
    return () => {
      alive = false;
    };
  }, []);

  const pantry = useQuery({
    queryKey: ["pantry", source?.kind],
    queryFn: () => source!.getPantry(),
    enabled: source !== null,
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold tracking-tight">Pantry</h2>
          <p className="text-sm text-muted-foreground">
            What is at home, by soonest use-by date.
          </p>
        </div>
        <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">
          {source?.kind === "desktop-sqlite"
            ? "Local database"
            : source?.kind === "api"
              ? "Backend API"
              : "Not connected"}
        </span>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>In the pantry</CardTitle>
        </CardHeader>
        <CardContent>
          {pantry.isError ? (
            <p className="text-sm text-destructive">Could not load the pantry: {(pantry.error as Error).message}</p>
          ) : pantry.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading…</p>
          ) : (pantry.data ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Nothing in the pantry yet. Purchases on the phone land here after a sync.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 font-medium">Product</th>
                    <th className="py-2 font-medium">About left</th>
                    <th className="py-2 font-medium">Lots</th>
                    <th className="py-2 font-medium">Use by</th>
                  </tr>
                </thead>
                <tbody>
                  {(pantry.data ?? []).map((row) => (
                    <tr key={row.productId} className="border-b last:border-0">
                      <td className="py-2 pr-4 font-medium">{row.productName}</td>
                      <td className="py-2 pr-4">{row.totalQuantity}</td>
                      <td className="py-2 pr-4">{row.lotCount}</td>
                      <td className="py-2 pr-4">
                        {row.expiresAt === null ? "—" : new Date(row.expiresAt).toLocaleDateString()}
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
