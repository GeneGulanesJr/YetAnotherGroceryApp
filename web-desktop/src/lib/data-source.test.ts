import Database from "better-sqlite3";
import { afterEach, beforeAll, describe, expect, it } from "vitest";


import {
  DesktopSqliteDataSource,
  PlaceholderDataSource,
  type SqlExecutor,
} from "./data-source";

/**
 * SQLite integration fixtures (spec: "SQLite integration fixtures for
 * offline desktop behavior"). The same SQL the Tauri plugin executes at
 * runtime runs here against better-sqlite3, over the shared embedded
 * migrations.
 */

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5, 10, 0); // Mon 2026-01-05

function createExecutor(sqlite: Database.Database): SqlExecutor {
  return {
    async select<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      return sqlite.prepare(sql).all(...params) as T[];
    },
    async exec(sql: string): Promise<void> {
      sqlite.exec(sql);
    },
  };
}

describe("DesktopSqliteDataSource", () => {
  let sqlite: Database.Database;
  let source: DesktopSqliteDataSource;

  beforeAll(async () => {
    sqlite = new Database(":memory:");
    sqlite.pragma("foreign_keys = ON");
    source = new DesktopSqliteDataSource(createExecutor(sqlite));
    await source.initialize();

    const insertStore = sqlite.prepare(
      "INSERT INTO stores (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, name) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?)",
    );
    insertStore.run("s1", T0, T0, "Save More");
    insertStore.run("s2", T0, T0, "Mega Mart");

    const insertCategory = sqlite.prepare(
      "INSERT INTO categories (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, name) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?)",
    );
    insertCategory.run("c1", T0, T0, "Dairy");
    insertCategory.run("c2", T0, T0, "Bakery");

    const insertProduct = sqlite.prepare(
      "INSERT INTO products (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, name, category_id) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?, ?)",
    );
    insertProduct.run("p1", T0, T0, "Milk 1L", "c1");
    insertProduct.run("p2", T0, T0, "Bread", "c2");

    const insertPurchase = sqlite.prepare(
      "INSERT INTO purchases (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, store_id, currency, quantity, shelf_price_minor, purchased_at) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?, ?, ?, ?, ?, ?)",
    );
    insertPurchase.run("pu1", T0, T0, "p1", "s1", "PHP", 2, 5_000, T0);
    insertPurchase.run("pu2", T0, T0, "p2", "s1", "PHP", 1, 2_000, T0);
    insertPurchase.run("pu3", T0, T0, "p1", "s2", "PHP", 1, 6_000, T0 + DAY);
    insertPurchase.run("pu4", T0, T0, "p2", "s2", "PHP", 3, 1_500, T0 + DAY);

    const insertPrice = sqlite.prepare(
      "INSERT INTO prices (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, currency, regular_price_minor, captured_at) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?, 'PHP', ?, ?)",
    );
    insertPrice.run("pr1", T0, T0, "p1", 10_000, T0);
    insertPrice.run("pr2", T0, T0, "p1", 12_000, T0 + DAY);
    insertPrice.run("pr3", T0, T0, "p1", 9_000, T0 + 2 * DAY);
    insertPrice.run("pr4", T0, T0, "p2", 2_000, T0);

    // Analytics-extension fixtures.
    const insertUnitPurchase = sqlite.prepare(
      "INSERT INTO purchases (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, store_id, currency, quantity, shelf_price_minor, unit_price_minor, expected_unit_price_minor, price_discrepancy_minor, purchased_at) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?, ?, 'PHP', ?, ?, ?, ?, ?, ?)",
    );
    // Milk at s1: shelf 5000 but receipt charged 5200 -> +200/unit overcharge, qty 2.
    insertUnitPurchase.run("pu5", T0 + 3 * DAY, T0 + 3 * DAY, "p1", "s1", 2, 5_000, 5_000, 5_000, 200, T0 + 3 * DAY);
    // Bread at s2: shelf 1500, receipt charged 1400 -> -100/unit saved, qty 3.
    insertUnitPurchase.run("pu6", T0 + 4 * DAY, T0 + 4 * DAY, "p2", "s2", 3, 1_500, 1_500, 1_500, -100, T0 + 4 * DAY);
    // Unit-price history for the trend: two months of records.
    const insertUnitOnly = sqlite.prepare(
      "INSERT INTO purchases (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, store_id, currency, quantity, shelf_price_minor, unit_price_minor, purchased_at) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?, NULL, 'PHP', 1, ?, ?, ?)",
    );
    insertUnitOnly.run("pu7", T0, T0, "p1", 1_000, 100, T0);
    insertUnitOnly.run("pu8", T0 + 40 * DAY, T0 + 40 * DAY, "p1", 1_100, 110, T0 + 40 * DAY);

    const insertBarcode = sqlite.prepare(
      "INSERT INTO product_barcodes (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, barcode) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?, ?)",
    );
    insertBarcode.run("pb1", T0, T0, "p1", "4801234567890");

    sqlite.exec("UPDATE products SET is_favorite = 1 WHERE id = 'p2'");
  });

  afterEach(() => {
    // nothing persistent across tests; single shared fixture db
  });

  it("applies the shared migrations exactly once", async () => {
    const rows = await sqlite
      .prepare("SELECT user_version AS version FROM pragma_user_version")
      .all() as { version: number }[];
    expect(rows[0].version).toBe(5);
    await expect(source.initialize()).resolves.toBeUndefined();
  });

  it("computes the spending summary in SQL", async () => {
    const summaries = await source.getSpendingSummary({ currency: "PHP" });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]).toMatchObject({
      currency: "PHP",
      totalMinor: 39_100,
      tripCount: 6,
      shoppingDays: 5,
      itemCount: 14,
      averageTripMinor: 6_517,
    });
  });

  it("buckets the daily spending series", async () => {
    const series = await source.getSpendingSeries("day", { currency: "PHP" });
    expect(series).toEqual([
      { date: "2026-01-05", amountMinor: 13_000, currency: "PHP" },
      { date: "2026-01-06", amountMinor: 10_500, currency: "PHP" },
      { date: "2026-01-08", amountMinor: 10_000, currency: "PHP" },
      { date: "2026-01-09", amountMinor: 4_500, currency: "PHP" },
      { date: "2026-02-14", amountMinor: 1_100, currency: "PHP" },
    ]);
  });

  it("aggregates by store and category with names", async () => {
    const byStore = await source.getSpendingByStore({ currency: "PHP" });
    expect(byStore).toEqual([
      { id: "s1", name: "Save More", amountMinor: 22_000, currency: "PHP" },
      { id: "s2", name: "Mega Mart", amountMinor: 15_000, currency: "PHP" },
      { id: "unassigned", name: "No store", amountMinor: 2_100, currency: "PHP" },
    ]);

    const byCategory = await source.getSpendingByCategory({ currency: "PHP" });
    expect(byCategory).toEqual([
      { id: "c1", name: "Dairy", amountMinor: 28_100, currency: "PHP" },
      { id: "c2", name: "Bakery", amountMinor: 11_000, currency: "PHP" },
    ]);
  });

  it("computes price watch stats with window functions", async () => {
    const watch = await source.getPriceWatch({ currency: "PHP" });
    const milk = watch.find((row) => row.productId === "p1")!;
    expect(milk).toMatchObject({
      productName: "Milk 1L",
      observationCount: 3,
      latestMinor: 9_000,
      averageMinor: 10_333,
      lowestMinor: 9_000,
      highestMinor: 12_000,
      trendPercent: -25,
      latestAtLowest: true,
      latestAtHighest: false,
    });
  });
  it("searches products by query, barcode, category, store, favourites and price window", async () => {
    expect((await source.searchProducts({ query: "milk" })).map((row) => row.productId)).toEqual(["p1"]);
    expect((await source.searchProducts({ barcode: "4801234567890" })).map((row) => row.productId)).toEqual(["p1"]);
    expect((await source.searchProducts({ categoryId: "c2" })).map((row) => row.productId)).toEqual(["p2"]);
    expect((await source.searchProducts({ storeId: "s2" })).map((row) => row.productId)).toEqual(["p2", "p1"]);
    expect((await source.searchProducts({ favoritesOnly: true })).map((row) => row.productId)).toEqual(["p2"]);
    expect((await source.searchProducts({ maxPriceMinor: 6_000, currency: "PHP" })).map((row) => row.productId)).toEqual(["p2"]);
    expect((await source.searchProducts({ minPriceMinor: 8_000, currency: "PHP" })).map((row) => row.productId)).toEqual(["p1"]);

    const recent = await source.searchProducts({ recentOnly: true });
    expect(recent[0].productId).toBe("p1"); // Milk purchased most recently (T0 + 40 days)
    expect(recent[0].lastPurchasedAt).toBe(T0 + 40 * DAY);
    expect(recent[1].productId).toBe("p2");
    expect(recent[1].isFavorite).toBe(true);
    expect(recent[1].lastPriceMinor).toBe(2_000);
    expect(recent[1].currency).toBe("PHP");
  });

  it("computes per-product purchase and price analytics", async () => {
    const rows = await source.getProductAnalytics({ currency: "PHP" });
    const milk = rows.find((row) => row.productId === "p1");
    expect(milk).toMatchObject({
      purchaseCount: 5,
      totalQuantity: 7,
      observationCount: 3,
      latestMinor: 9_000,
      averageMinor: 10_333,
      lowestMinor: 9_000,
      highestMinor: 12_000,
      bestPriceAt: T0 + 2 * DAY,
      favoriteStoreName: "Save More",
    });
    expect(milk?.averageDaysBetweenPurchases).toBe(10); // 40-day span over 4 gaps
    expect(milk?.trendPercent).toBe(-25); // 9000 vs previous 12000
    expect(milk?.latestAtLowest).toBe(true);
  });

  it("computes store visits, basket size and basket cost", async () => {
    const rows = await source.getStoreAnalytics({ currency: "PHP" });
    const s1 = rows.find((row) => row.storeId === "s1");
    // s1: two trips on two different days (T0 with pu1/pu2, T0+3d with pu5).
    expect(s1).toMatchObject({ name: "Save More", visits: 2, distinctProducts: 2 });
    expect(s1?.totalMinor).toBe(10_000 + 2_000 + 10_000);
    expect(s1?.averageBasketMinor).toBe(Math.round((22_000) / 2));
    expect(s1?.lastVisitAt).toBe(T0 + 3 * DAY);
  });

  it("computes category totals, frequency and trend", async () => {
    const rows = await source.getCategoryAnalytics({ currency: "PHP" });
    const dairy = rows.find((row) => row.categoryId === "c1");
    expect(dairy).toMatchObject({ name: "Dairy" });
    expect(dairy?.totalMinor).toBe(28_100);
    expect(dairy?.purchaseCount).toBe(5);
    expect(dairy?.quantity).toBe(7);
    expect(dairy?.trendPercent).not.toBeNull();
  });

  it("summarises shopping behaviour", async () => {
    const [behavior] = await source.getShoppingBehavior({ currency: "PHP" });
    expect(behavior.trips).toBeGreaterThan(0);
    expect(behavior.averageBasketItems).toBeGreaterThan(0);
    expect(behavior.mostPurchased[0].totalQuantity).toBeGreaterThanOrEqual(
      behavior.mostPurchased[behavior.mostPurchased.length - 1].totalQuantity,
    );
    expect(behavior.leastPurchased[0].totalQuantity).toBeLessThanOrEqual(
      behavior.mostPurchased[0].totalQuantity,
    );
  });

  it("derives price intelligence: inflation, moves, seasonal and unit-price trend", async () => {
    const [intel] = await source.getPriceIntelligence({ currency: "PHP" });
    expect(intel.inflationPercent).toBe(-25); // only p1 has previous; 9000 vs 12000
    expect(intel.increases).toEqual([]);
    expect(intel.decreases[0]).toMatchObject({ productId: "p1", oldMinor: 12_000, newMinor: 9_000 });
    expect(intel.seasonal).toHaveLength(1); // all fixtures fall in January
    expect(intel.unitPriceTrend.length).toBe(2); // two month buckets from pu7/pu8
    expect(intel.unitPriceTrend[0].averageMinor).toBe(2_200); // Jan: 5000, 1500, 100
    expect(intel.unitPriceTrend[1].averageMinor).toBe(110);
  });

  it("summarises receipt discrepancies, worst stores and most-mispriced products", async () => {
    const [receipts] = await source.getReceiptAnalytics({ currency: "PHP" });
    expect(receipts.discrepancyCount).toBe(2);
    expect(receipts.totalSavedMinor).toBe(300); // 100 × 3
    expect(receipts.totalOverchargeMinor).toBe(400); // 200 × 2
    expect(receipts.worstStores.map((store) => store.storeId)).toEqual(["s1", "s2"]);
    expect(receipts.mostMispriced.map((product) => product.productId)).toEqual(["p1", "p2"]);
  });

  it("summarises savings by store and by month", async () => {
    const [savings] = await source.getSavingsSummary({ currency: "PHP" });
    expect(savings.totalSavedMinor).toBe(300);
    expect(savings.totalOverchargeMinor).toBe(400);
    expect(savings.netSavingsMinor).toBe(-100);
    expect(savings.byStore.map((store) => store.name)).toEqual(["Mega Mart"]);
    expect(savings.byStore[0].amountMinor).toBe(300);
    expect(savings.byMonth).toHaveLength(1);
    expect(savings.byMonth[0].amountMinor).toBe(300);
  });

  it("buckets months in the requested display timezone", async () => {
    // 2026-01-31 23:30 UTC is already February at UTC+8.
    const at = Date.UTC(2026, 0, 31, 23, 30);
    sqlite.exec(
      `INSERT INTO purchases (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, store_id, currency, quantity, shelf_price_minor, price_discrepancy_minor, purchased_at)
       VALUES ('pu9', ${at}, ${at}, NULL, 'dev', 0, 'synced', 'p1', 's1', 'PHP', 1, 5_000, -1_000, ${at})`,
    );
    const utc = await source.getSavingsSummary({ currency: "PHP" });
    const utcMonths = utc[0].byMonth.map((bucket) => bucket.date);
    const shifted = await source.getSavingsSummary({ currency: "PHP", tzOffsetMinutes: 480 });
    const shiftedMonths = shifted[0].byMonth.map((bucket) => bucket.date);
    expect(utcMonths).toContain("2026-01");
    expect(shiftedMonths).toContain("2026-02");
    expect(utcMonths).not.toContain("2026-02");
  
});

describe("PlaceholderDataSource", () => {
  it("returns empty analytics", async () => {
    const source = new PlaceholderDataSource();
    expect(await source.getSpendingSummary()).toEqual([]);
    expect(await source.getSpendingSeries("day")).toEqual([]);
    expect(await source.getPriceWatch()).toEqual([]);
  });

});
});
