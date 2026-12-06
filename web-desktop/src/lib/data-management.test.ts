import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";

import { migrations } from "@/db/migrations";
import {
  exportSnapshot,
  getTimezoneOffsetMinutes,
  importSnapshot,
  mergeProducts,
  type Snapshot,
} from "./data-management";
import type { SqlExecutor } from "./data-source";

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

const T0 = Date.UTC(2026, 0, 5, 10, 0);

async function createFilledReplica(): Promise<{ sqlite: Database.Database; executor: SqlExecutor }> {
  const sqlite = new Database(":memory:");
  sqlite.pragma("foreign_keys = ON");
  const executor = createExecutor(sqlite);
  for (const migration of migrations) {
    for (const statement of migration.statements) {
      await executor.exec(statement);
    }
  }
  sqlite
    .prepare(
      "INSERT INTO products (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, name, is_favorite) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?, 1)",
    )
    .run("p-keep", T0, T0, "Milk 1L");
  sqlite
    .prepare(
      "INSERT INTO products (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, name) VALUES (?, ?, ?, NULL, 'dev', 0, 'synced', ?)",
    )
    .run("p-dup", T0, T0, "Milk 1L (dup)");
  sqlite
    .prepare(
      "INSERT INTO product_barcodes (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, barcode) VALUES ('b1', ?, ?, NULL, 'dev', 0, 'synced', 'p-dup', '4809999999999')",
    )
    .run(T0, T0);
  sqlite
    .prepare(
      "INSERT INTO prices (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, currency, regular_price_minor, captured_at) VALUES ('pr-dup', ?, ?, NULL, 'dev', 0, 'synced', 'p-dup', 'PHP', 5_000, ?)",
    )
    .run(T0, T0, T0);
  sqlite
    .prepare(
      "INSERT INTO purchases (id, created_at, updated_at, deleted_at, device_id, revision, sync_status, product_id, currency, quantity, shelf_price_minor, purchased_at) VALUES ('pu-dup', ?, ?, NULL, 'dev', 0, 'synced', 'p-dup', 'PHP', 2, 5_000, ?)",
    )
    .run(T0, T0, T0);
  return { sqlite, executor };
}

describe("data management", () => {
  it("round-trips a snapshot: export, clear, import restores identical rows", async () => {
    const { sqlite, executor } = await createFilledReplica();
    const snapshot = await exportSnapshot(executor);
    expect(snapshot.format).toBe("yaga-backup");

    sqlite.exec("DELETE FROM purchases; DELETE FROM prices; DELETE FROM product_barcodes; DELETE FROM products;");
    const restored = await importSnapshot(executor, snapshot);
    expect(restored).toBeGreaterThan(0);

    const products = sqlite.prepare("SELECT id, name, is_favorite FROM products ORDER BY id").all();
    expect(products).toHaveLength(2);
    expect(products[0]).toMatchObject({ id: "p-dup", is_favorite: 0 });
    expect(products[1]).toMatchObject({ id: "p-keep", is_favorite: 1 });
    expect(sqlite.prepare("SELECT product_id FROM purchases").get()).toMatchObject({ product_id: "p-dup" });
    expect(sqlite.prepare("SELECT barcode FROM product_barcodes").get()).toMatchObject({
      barcode: "4809999999999",
    });
  });

  it("rejects files that are not YAGA backups", async () => {
    const { executor } = await createFilledReplica();
    const bogus = { format: "other", version: 9, tables: {} } as unknown as Snapshot;
    await expect(importSnapshot(executor, bogus)).rejects.toThrow(/Not a YAGA backup/);
  });

  it("merges a duplicate product into the kept one and tombstones it", async () => {
    const { sqlite, executor } = await createFilledReplica();
    await mergeProducts(executor, "p-keep", "p-dup");

    expect(sqlite.prepare("SELECT product_id FROM purchases").get()).toMatchObject({ product_id: "p-keep" });
    expect(sqlite.prepare("SELECT product_id FROM prices").get()).toMatchObject({ product_id: "p-keep" });
    expect(sqlite.prepare("SELECT product_id FROM product_barcodes").get()).toMatchObject({ product_id: "p-keep" });
    const duplicate = sqlite.prepare("SELECT deleted_at FROM products WHERE id = 'p-dup'").get() as {
      deleted_at: number | null;
    };
    expect(duplicate.deleted_at).not.toBeNull();
    const kept = sqlite.prepare("SELECT deleted_at FROM products WHERE id = 'p-keep'").get() as {
      deleted_at: number | null;
    };
    expect(kept.deleted_at).toBeNull();
  });

  it("refuses to merge a product into itself", async () => {
    const { executor } = await createFilledReplica();
    await expect(mergeProducts(executor, "p-keep", "p-keep")).rejects.toThrow(/different products/);
  });

  it("computes the offset for a named timezone preference", () => {
    expect(getTimezoneOffsetMinutes("UTC")).toBe(0);
    expect(getTimezoneOffsetMinutes("Asia/Manila")).toBe(480);
  });
});
