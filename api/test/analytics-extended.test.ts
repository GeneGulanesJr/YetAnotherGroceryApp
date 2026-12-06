/**
 * Extended analytics endpoints (search, product/store/category analytics,
 * behavior, price intelligence, receipt analytics, savings) over in-memory
 * SQLite. The same SQL runs against better-sqlite3 in the web-desktop
 * integration tests — this file pins the HTTP surface and the shared math.
 */
import { describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { createTestDb, DEVICE_A, pullEverything, push } from "./helpers.js";
import type { FastifyInstance } from "fastify";

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 5, 10, 0);

async function buildWithFixtures(): Promise<FastifyInstance> {
  const db = createTestDb();
  const app = await buildApp({ db, config: { port: 0, databaseUrl: ":memory:", allowedOrigin: "", authSecret: "s", authBaseUrl: "", trustedOrigins: "", authRequired: false } });

  const sqlite = db.sqlite;
  const ins = (sql: string) => sqlite.prepare(sql);
  ins("INSERT INTO stores (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, name) VALUES ('s1',?,?,NULL,'dev',0,'synced','Save More')").run(T0, T0);
  ins("INSERT INTO stores (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, name) VALUES ('s2',?,?,NULL,'dev',0,'synced','Mega Mart')").run(T0, T0);
  ins("INSERT INTO categories (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, name) VALUES ('c1',?,?,NULL,'dev',0,'synced','Dairy')").run(T0, T0);
  ins("INSERT INTO categories (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, name) VALUES ('c2',?,?,NULL,'dev',0,'synced','Bakery')").run(T0, T0);
  const ip = ins("INSERT INTO products (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, name, category_id) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?, ?)");
  ip.run("p1", T0, T0, "Milk 1L", "c1");
  ip.run("p2", T0, T0, "Bread", "c2");
  const ipu = ins("INSERT INTO purchases (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, store_id, currency, quantity, shelf_price_minor, purchased_at) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?, ?, 'PHP', ?, ?, ?)");
  ipu.run("pu1", T0, T0, "p1", "s1", 2, 5_000, T0);
  ipu.run("pu2", T0, T0, "p2", "s1", 1, 2_000, T0);
  ipu.run("pu3", T0, T0, "p1", "s2", 1, 6_000, T0 + DAY);
  ipu.run("pu4", T0, T0, "p2", "s2", 3, 1_500, T0 + DAY);
  const ipr = ins("INSERT INTO prices (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, currency, regular_price_minor, captured_at) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?, 'PHP', ?, ?)");
  ipr.run("pr1", T0, T0, "p1", 10_000, T0);
  ipr.run("pr2", T0, T0, "p1", 12_000, T0 + DAY);
  ipr.run("pr3", T0, T0, "p1", 9_000, T0 + 2 * DAY);
  ipr.run("pr4", T0, T0, "p2", 2_000, T0);
  const ipu2 = ins("INSERT INTO purchases (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, store_id, currency, quantity, shelf_price_minor, price_discrepancy_minor, purchased_at) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?, ?, 'PHP', ?, ?, ?, ?)");
  // Receipt charged 200 more per unit of milk: overcharge 2 × 200.
  ipu2.run("pu5", T0, T0, "p1", "s1", 2, 5_000, 200, T0 + 3 * DAY);
  // Receipt charged 100 less per unit of bread: saved 3 × 100.
  ipu2.run("pu6", T0, T0, "p2", "s2", 3, 1_500, -100, T0 + 4 * DAY);
  const ib = ins("INSERT INTO product_barcodes (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, barcode) VALUES ('pb1', ?, ?, NULL, 'dev', 0, 'synced', 'p1', '4801234567890')");
  ib.run(T0, T0);
  sqlite.exec("UPDATE products SET is_favorite = 1 WHERE id = 'p2'");
  return app;
}

describe("extended analytics endpoints", () => {
  it("serves search with query, barcode, store, favourites and price windows", async () => {
    const app = await buildWithFixtures();
    const get = async (url: string) => (await app.inject({ method: "GET", url })).json();

    expect((await get("/analytics/search?query=milk") as { productId: string }[]).map((row) => row.productId)).toEqual(["p1"]);
    expect((await get("/analytics/search?barcode=4801234567890") as { productId: string }[]).map((row) => row.productId)).toEqual(["p1"]);
    expect((await get("/analytics/search?storeId=s2&currency=PHP") as { productId: string }[]).map((row) => row.productId)).toEqual(["p2", "p1"]);
    expect((await get("/analytics/search?favoritesOnly=true") as { productId: string }[]).map((row) => row.productId)).toEqual(["p2"]);
    expect((await get("/analytics/search?maxPriceMinor=6000&currency=PHP") as { productId: string }[]).map((row) => row.productId)).toEqual(["p2"]);
    expect((await get("/analytics/search?recentOnly=true&currency=PHP") as { productId: string }[]).map((row) => row.productId)).toEqual(["p2", "p1"]);
    await app.close();
  });

  it("serves product analytics with price and purchase stats", async () => {
    const app = await buildWithFixtures();
    const rows = (await app.inject({ method: "GET", url: "/analytics/products?currency=PHP" })).json();
    const milk = (rows as { productId: string }[]).find((row) => row.productId === "p1");
    expect(milk).toMatchObject({
      purchaseCount: 3,
      observationCount: 3,
      latestMinor: 9_000,
      averageMinor: 10_333,
      bestPriceAt: T0 + 2 * DAY,
      trendPercent: -25,
      favoriteStoreName: "Save More",
    });
    await app.close();
  });

  it("serves store, category, behavior, price-intelligence, receipt and savings analytics", async () => {
    const app = await buildWithFixtures();

    const stores = (await app.inject({ method: "GET", url: "/analytics/stores?currency=PHP" })).json() as { storeId: string; visits: number; totalMinor: number }[];
    expect(stores.find((store) => store.storeId === "s1")).toMatchObject({ visits: 2, totalMinor: 22_000 });

    const categories = (await app.inject({ method: "GET", url: "/analytics/categories?currency=PHP" })).json() as { categoryId: string; totalMinor: number; trendPercent: number | null }[];
    expect(categories.find((category) => category.categoryId === "c1")).toMatchObject({ totalMinor: 26_000 });
    expect(categories.find((category) => category.categoryId === "c1")?.trendPercent).not.toBeNull();

    const [behavior] = (await app.inject({ method: "GET", url: "/analytics/behavior?currency=PHP" })).json();
    expect(behavior.averageBasketItems).toBeGreaterThan(0);
    expect(behavior.mostPurchased[0].totalQuantity).toBeGreaterThanOrEqual(behavior.leastPurchased[0].totalQuantity);

    const [intel] = (await app.inject({ method: "GET", url: "/analytics/price-intelligence?currency=PHP" })).json();
    expect(intel.inflationPercent).toBe(-25);
    expect(intel.decreases[0]).toMatchObject({ productId: "p1", oldMinor: 12_000, newMinor: 9_000 });
    expect(intel.seasonal).toHaveLength(1);

    const [receipts] = (await app.inject({ method: "GET", url: "/analytics/receipts?currency=PHP" })).json();
    expect(receipts).toMatchObject({ discrepancyCount: 2, totalSavedMinor: 300, totalOverchargeMinor: 400 });
    expect(receipts.worstStores.map((store: { storeId: string }) => store.storeId)).toEqual(["s1", "s2"]);
    expect(receipts.mostMispriced.map((product: { productId: string }) => product.productId)).toEqual(["p1", "p2"]);

    const [savings] = (await app.inject({ method: "GET", url: "/analytics/savings?currency=PHP" })).json();
    expect(savings).toMatchObject({ totalSavedMinor: 300, totalOverchargeMinor: 400, netSavingsMinor: -100 });
    expect(savings.byStore).toEqual([{ id: "s2", name: "Mega Mart", amountMinor: 300, currency: "PHP" }]);
    expect(savings.byMonth).toHaveLength(1);
    await app.close();
  });

  it("buckets savings by month in the requested display timezone", async () => {
    const app = await buildWithFixtures();
    const at = Date.UTC(2026, 0, 31, 23, 30);
    app.server; // ensure built
    const db = (app as unknown as { [key: string]: unknown }); // not used; direct insert below via push instead

    // The handler reads its own db; insert through the sync API instead.
    const mutation = {
      id: "mut-tz-1",
      tableName: "purchases",
      recordId: "pu9",
      operation: "insert" as const,
      changedFields: null,
      payload: {
        id: "pu9",
        productId: "p1",
        tripId: null,
        storeId: "s1",
        receiptId: null,
        receiptLineId: null,
        currency: "PHP",
        quantity: 1,
        barcode: null,
        packageQuantity: null,
        packageSize: null,
        unit: null,
        shelfPriceMinor: 5_000,
        unitPriceMinor: null,
        expectedUnitPriceMinor: null,
        receiptUnitPriceMinor: null,
        receiptLineTotalMinor: null,
        discountMinor: null,
        finalPaidAmountMinor: null,
        taxAmountMinor: null,
        priceDiscrepancyMinor: -1_000,
        purchasedAt: at,
      },
      deviceId: DEVICE_A,
      createdAt: 1,
      localRevision: 0,
    };
    await push(app, [mutation]);
    void pullEverything;

    const utc = (await app.inject({ method: "GET", url: "/analytics/savings?currency=PHP" })).json() as { byMonth: { date: string }[] }[];
    const shifted = (await app.inject({ method: "GET", url: `/analytics/savings?currency=PHP&tz=${8 * 60}` })).json() as { byMonth: { date: string }[] }[];
    const utcMonths = utc[0].byMonth.map((bucket) => bucket.date);
    const shiftedMonths = shifted[0].byMonth.map((bucket) => bucket.date);
    expect(utcMonths).toContain("2026-01");
    expect(utcMonths).not.toContain("2026-02");
    expect(shiftedMonths).toContain("2026-02");
    await app.close();
  });

  it("keeps the search endpoint session-guarded like the other analytics routes", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config: { port: 0, databaseUrl: ":memory:", allowedOrigin: "", authSecret: "s", authBaseUrl: "", trustedOrigins: "", authRequired: true } });
    const response = await app.inject({ method: "GET", url: "/analytics/search" });
    expect(response.statusCode).toBe(401);
    await app.close();
  });
});
