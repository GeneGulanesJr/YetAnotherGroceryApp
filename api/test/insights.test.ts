/**
 * Forward-looking analytics: pantry read (for the desktop view), spending
 * forecast, buy-again recommendations and price-alert evaluation. All of them
 * take the household scope from the session, so the last case checks that a
 * second household sees none of it.
 */
import { describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import { createTestDb, type ApiDb } from "./helpers.js";

const openConfig: Config = {
  port: 0,
  databaseUrl: ":memory:",
  allowedOrigin: "",
  authSecret: "test-secret-test-secret-test-secret",
  authBaseUrl: "",
  trustedOrigins: "",
  authRequired: false,
};

const DAY_MS = 24 * 60 * 60 * 1000;

type App = Awaited<ReturnType<typeof buildApp>>;

async function getJson<T>(app: App, path: string, headers: Record<string, string> = {}): Promise<T> {
  const response = await app.inject({ method: "GET", url: path, headers });
  expect(response.statusCode).toBe(200);
  return response.json() as T;
}

/** Seeds a product, a purchase, a price observation and a pantry lot. */
function seed(db: ApiDb, options: {
  productId: string;
  name: string;
  purchasedAt: number[];
  priceMinor?: number;
  pantryQuantity?: number;
  expiresAt?: number | null;
}): void {
  const stamp = (id: string, table: string, fields: Record<string, unknown>, seq: number, extra = "") => {
    const columns = Object.keys(fields);
    const values = Object.values(fields);
    db.sqlite
      .prepare(
        `INSERT INTO ${table} (id, created_at, updated_at, deleted_at, device_id, revision, sync_status,
           field_versions_json, server_seq, ${columns.join(", ")}${extra ? ", " + extra : ""})
         VALUES (?, ?, ?, NULL, 'dev', 1, 'synced', '{}', ?, ${columns.map(() => "?").join(", ")})`,
      )
      .run(id, options.purchasedAt[0], options.purchasedAt[0], seq, ...values);
  };

  stamp(options.productId, "products", { name: options.name, is_favorite: 0 }, 1);

  options.purchasedAt.forEach((at, index) => {
    stamp(
      `${options.productId}-pur-${index}`,
      "purchases",
      {
        product_id: options.productId,
        currency: "PHP",
        quantity: 1,
        shelf_price_minor: options.priceMinor ?? 10_000,
        purchased_at: at,
      },
      10 + index,
    );
  });

  if (options.priceMinor !== undefined) {
    stamp(
      `${options.productId}-price`,
      "prices",
      {
        product_id: options.productId,
        currency: "PHP",
        regular_price_minor: options.priceMinor,
        captured_at: options.purchasedAt[0],
      },
      30,
    );
  }

  if (options.pantryQuantity !== undefined) {
    stamp(
      `${options.productId}-lot`,
      "pantry_items",
      {
        product_id: options.productId,
        purchase_id: `${options.productId}-pur-0`,
        quantity: options.pantryQuantity,
        expires_at: options.expiresAt ?? null,
        purchased_at: options.purchasedAt[0],
      },
      40,
    );
  }
}

describe("insight endpoints (unscoped dev mode)", () => {
  it("lists the pantry soonest-expiring first, with undated lots last", async () => {
    const db = createTestDb();
    seed(db, { productId: "p-rice", name: "Rice", purchasedAt: [Date.now()], pantryQuantity: 2 });
    seed(db, {
      productId: "p-milk",
      name: "Milk",
      purchasedAt: [Date.now()],
      pantryQuantity: 1,
      expiresAt: Date.now() + 3 * DAY_MS,
    });

    const app = await buildApp({ db, config: openConfig });
    const pantry = await getJson<{ productId: string; totalQuantity: number; expiresAt: number | null }[]>(
      app,
      "/analytics/pantry",
    );
    expect(pantry.map((row) => row.productId)).toEqual(["p-milk", "p-rice"]);
    expect(pantry[1].expiresAt).toBeNull();
    await app.close();
  });

  it("projects next month's spend from the monthly series", async () => {
    const db = createTestDb();
    const start = Date.UTC(2026, 0, 5);
    // Three months, each 1,000 more than the last: slope 1000, next 4000.
    [0, 1, 2].forEach((month) => {
      const at = new Date(start + month * 30 * DAY_MS).getTime();
      for (let i = 0; i < month + 1; i++) {
        seed(db, { productId: `p-${month}-${i}`, name: `Item ${month}-${i}`, purchasedAt: [at], priceMinor: 10_000 });
      }
    });

    const app = await buildApp({ db, config: openConfig });
    const forecast = await getJson<{ currency: string; trendPerMonthMinor: number | null; nextMonthMinor: number | null }[]>(
      app,
      "/analytics/forecast",
    );
    expect(forecast).toHaveLength(1);
    expect(forecast[0].currency).toBe("PHP");
    expect(forecast[0].trendPerMonthMinor).toBeGreaterThan(0);
    expect(forecast[0].nextMonthMinor).toBeGreaterThan(0);
    await app.close();
  });

  it("recommends products whose usual cadence has come around", async () => {
    const db = createTestDb();
    const now = Date.now();
    // Bought every 7 days for 3 weeks, last one 8 days ago -> overdue.
    seed(db, {
      productId: "p-milk",
      name: "Milk",
      purchasedAt: [now - 22 * DAY_MS, now - 15 * DAY_MS, now - 8 * DAY_MS],
    });
    // Only ever bought once -> no rhythm yet, so no recommendation.
    seed(db, { productId: "p-salt", name: "Salt", purchasedAt: [now - 40 * DAY_MS] });

    const app = await buildApp({ db, config: openConfig });
    const recs = await getJson<{ productId: string; cadenceDays: number; overdue: boolean }[]>(
      app,
      "/analytics/recommendations",
    );
    expect(recs.map((row) => row.productId)).toEqual(["p-milk"]);
    expect(recs[0].cadenceDays).toBe(7);
    expect(recs[0].overdue).toBe(true);
    await app.close();
  });

  it("evaluates price alerts against the latest price", async () => {
    const db = createTestDb();
    seed(db, { productId: "p-milk", name: "Milk", purchasedAt: [Date.now()], priceMinor: 9_000 });
    db.sqlite
      .prepare(
        `INSERT INTO price_alerts (id, created_at, updated_at, deleted_at, device_id, revision, sync_status,
           field_versions_json, server_seq, product_id, currency, target_minor)
         VALUES ('a-1', 1, 1, NULL, 'dev', 1, 'synced', '{}', 50, 'p-milk', 'PHP', 9500)`,
      )
      .run();

    const app = await buildApp({ db, config: openConfig });
    const alerts = await getJson<{ productId: string; latestMinor: number; triggered: boolean }[]>(
      app,
      "/analytics/price-alerts",
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0].latestMinor).toBe(9_000);
    expect(alerts[0].triggered).toBe(true);
    await app.close();
  });
});

describe("insight endpoints are household-scoped", () => {
  it("shows a second household nothing from the first", async () => {
    const db = createTestDb();
    const now = Date.now();
    seed(db, {
      productId: "p-milk",
      name: "Milk",
      purchasedAt: [now - 14 * DAY_MS, now - 7 * DAY_MS],
      priceMinor: 9_000,
      pantryQuantity: 3,
    });
    db.sqlite
      .prepare(`UPDATE pantry_items SET household_id = 'house-a'`)
      .run();
    db.sqlite.prepare(`UPDATE purchases SET household_id = 'house-a'`).run();
    db.sqlite.prepare(`UPDATE products SET household_id = 'house-a'`).run();
    db.sqlite.prepare(`UPDATE prices SET household_id = 'house-a'`).run();

    const { getPantry, getRecommendations, getSpendingForecast } = await import(
      "../src/analytics/insights.js"
    );
    expect(getPantry(db, { householdId: "house-b" })).toEqual([]);
    expect(getRecommendations(db, { householdId: "house-b" })).toEqual([]);
    expect(getSpendingForecast(db, { householdId: "house-b" })).toEqual([]);
    expect(getPantry(db, { householdId: "house-a" })).toHaveLength(1);
  });
});
