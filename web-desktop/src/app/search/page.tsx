"use client";

import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  resolveDataSource,
  type DataSource,
  type SearchFilters,
} from "@/lib/data-source";
import { formatMoney } from "@/lib/money";

/**
 * Search (specs.md "Search"): products by name/brand/barcode, filterable by
 * category, store, purchase-date window and latest-price window, plus a
 * recently-purchased mode.
 */
export default function SearchPage() {
  const [source, setSource] = useState<DataSource | null>(null);
  const [query, setQuery] = useState("");
  const [barcode, setBarcode] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [storeId, setStoreId] = useState("");
  const [minPrice, setMinPrice] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [recentOnly, setRecentOnly] = useState(true);

  useEffect(() => {
    let alive = true;
    void resolveDataSource().then((resolved) => {
      if (alive) setSource(resolved);
    });
    return () => {
      alive = false;
    };
  }, []);

  const filters: SearchFilters = {
    query: query.trim() === "" ? undefined : query.trim(),
    barcode: barcode.trim() === "" ? undefined : barcode.trim(),
    categoryId: categoryId === "" ? undefined : categoryId,
    storeId: storeId === "" ? undefined : storeId,
    minPriceMinor: minPrice.trim() === "" ? undefined : Math.round(Number(minPrice) * 100),
    maxPriceMinor: maxPrice.trim() === "" ? undefined : Math.round(Number(maxPrice) * 100),
    favoritesOnly: favoritesOnly || undefined,
    recentOnly,
    limit: 100,
  };

  const results = useQuery({
    queryKey: ["search", source?.kind, filters],
    queryFn: () => source!.searchProducts(filters),
    enabled: source !== null,
  });

  const text = (value: string) => (value.trim() === "" ? undefined : value.trim());

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold tracking-tight">Search</h2>
        <p className="text-sm text-muted-foreground">
          Find products by name, brand, barcode, category, store, date and price.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Filters</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 md:grid-cols-3">
          <LabeledInput label="Product or brand" value={query} onChange={setQuery} placeholder="e.g. milk" />
          <LabeledInput label="Barcode" value={barcode} onChange={setBarcode} placeholder="exact barcode" />
          <LabeledInput label="Category ID" value={categoryId} onChange={setCategoryId} placeholder="optional" />
          <LabeledInput label="Store ID" value={storeId} onChange={setStoreId} placeholder="optional" />
          <LabeledInput label="Min price" value={minPrice} onChange={setMinPrice} placeholder="e.g. 50" />
          <LabeledInput label="Max price" value={maxPrice} onChange={setMaxPrice} placeholder="e.g. 500" />
          <div className="flex items-center gap-4 md:col-span-3">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={favoritesOnly} onChange={(event) => setFavoritesOnly(event.target.checked)} />
              Favourites only
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={recentOnly} onChange={(event) => setRecentOnly(event.target.checked)} />
              Most recently purchased first
            </label>
            <Button
              type="button"
              variant="ghost"
              className="ml-auto"
              onClick={() => {
                setQuery("");
                setBarcode("");
                setCategoryId("");
                setStoreId("");
                setMinPrice("");
                setMaxPrice("");
                setFavoritesOnly(false);
              }}
            >
              Clear
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Results</CardTitle>
        </CardHeader>
        <CardContent>
          {results.isError ? (
            <p className="text-sm text-destructive">Search failed: {(results.error as Error).message}</p>
          ) : results.isLoading ? (
            <p className="text-sm text-muted-foreground">Searching…</p>
          ) : (results.data ?? []).length === 0 ? (
            <p className="text-sm text-muted-foreground">No products match these filters.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-left text-muted-foreground">
                    <th className="py-2 font-medium">Product</th>
                    <th className="py-2 font-medium">Brand</th>
                    <th className="py-2 font-medium">Category</th>
                    <th className="py-2 font-medium">Barcode</th>
                    <th className="py-2 font-medium">Last price</th>
                    <th className="py-2 font-medium">Last bought</th>
                  </tr>
                </thead>
                <tbody>
                  {(results.data ?? []).map((row) => (
                    <tr key={row.productId} className="border-b last:border-0">
                      <td className="py-2 pr-4 font-medium">
                        {row.name}
                        {row.isFavorite ? " ★" : ""}
                      </td>
                      <td className="py-2 pr-4">{text(row.brand ?? "") ?? "—"}</td>
                      <td className="py-2 pr-4">{text(row.categoryName ?? "") ?? "—"}</td>
                      <td className="py-2 pr-4">{row.barcode ?? "—"}</td>
                      <td className="py-2 pr-4">
                        {row.lastPriceMinor === null || row.currency === null
                          ? "—"
                          : formatMoney({ amountMinor: row.lastPriceMinor, currency: row.currency })}
                      </td>
                      <td className="py-2 pr-4">
                        {row.lastPurchasedAt === null ? "—" : new Date(row.lastPurchasedAt).toLocaleDateString()}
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

function LabeledInput({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-muted-foreground">{label}</span>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
      />
    </label>
  );
}
