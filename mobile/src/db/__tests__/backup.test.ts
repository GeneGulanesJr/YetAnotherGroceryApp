import { eq } from "drizzle-orm";

import {
  BACKUP_FORMAT,
  BACKUP_VERSION,
  backupFileName,
  buildBackup,
  importBackup,
  parseBackup,
  serializeBackup,
} from "../backup";
import { products, syncMutations } from "../schema";
import { addPantryLot } from "../repositories/pantry";
import { createProduct, deleteProduct, getProduct } from "../repositories/products";
import { addProductToTrip, startTrip } from "../repositories/trips";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

describe("offline backup", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("exports live rows of every domain table and skips tombstones", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    const salt = createProduct(db, { name: "Salt" });
    const trip = startTrip(db, { currency: "PHP" });
    addProductToTrip(db, {
      tripId: trip.id,
      productId: milk.id,
      currency: "PHP",
      shelfPriceMinor: 10_000,
      quantity: 2,
    });
    addPantryLot(db, { productId: milk.id, quantity: 1 });
    deleteProduct(db, salt.id);

    const backup = buildBackup(db, new Date("2026-12-27T10:00:00.000Z"));

    expect(backup.format).toBe(BACKUP_FORMAT);
    expect(backup.version).toBe(2);
    expect(backup.files).toEqual({}); // file bytes are attached by the fs layer
    expect(backup.exportedAt).toBe("2026-12-27T10:00:00.000Z");
    expect(backup.tables.products.map((row) => row.name)).toEqual(["Milk 1L"]); // Salt is deleted
    expect(backup.tables.purchases).toHaveLength(1);
    expect(backup.tables.purchases[0].quantity).toBe(2);
    expect(backup.tables.pantry_items).toHaveLength(2); // seeded by the purchase + the manual lot
    expect(backup.tables.trips).toHaveLength(1);
    // Bookkeeping tables never leave the device.
    expect(backup.tables).not.toHaveProperty("sync_mutations");
    expect(backup.tables).not.toHaveProperty("sync_meta");
  });

  it("serializes to JSON that round-trips", () => {
    createProduct(db, { name: "Milk 1L" });
    const text = serializeBackup(buildBackup(db));
    const parsed = JSON.parse(text) as { tables: { products: { name: string }[] } };
    expect(parsed.tables.products[0].name).toBe("Milk 1L");
  });

  it("keeps embedded photo bytes and drops malformed file entries", () => {
    const withFiles = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: "2026-12-27T10:00:00.000Z",
      tables: {},
      files: {
        img1: { local: "AAAA", thumbnail: "BBBB" },
        img2: { local: "CCCC", thumbnail: 42 },
        img3: { local: "" },
        img4: "not an object",
      },
    };
    const parsed = parseBackup(JSON.stringify(withFiles));
    expect(parsed.files.img1).toEqual({ local: "AAAA", thumbnail: "BBBB" });
    expect(parsed.files.img2).toEqual({ local: "CCCC" });
    expect(parsed.files).not.toHaveProperty("img3");
    expect(parsed.files).not.toHaveProperty("img4");
  });

  it("still reads version 1 backups that carry no photo bytes", () => {
    const parsed = parseBackup(
      JSON.stringify({
        format: BACKUP_FORMAT,
        version: 1,
        exportedAt: "2026-12-27T10:00:00.000Z",
        tables: { products: [{ id: "p1", name: "Milk" }] },
      }),
    );
    expect(parsed.files).toEqual({});
    expect(parsed.tables.products).toHaveLength(1);
  });

  it("names the file by export date", () => {
    expect(backupFileName(new Date("2026-12-27T23:59:00.000Z"))).toBe("yaga-backup-2026-12-27.json");
  });

  it("restores a backup file into an empty database", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    const trip = startTrip(db, { currency: "PHP" });
    addProductToTrip(db, {
      tripId: trip.id,
      productId: milk.id,
      currency: "PHP",
      shelfPriceMinor: 10_000,
      quantity: 2,
    });
    addPantryLot(db, { productId: milk.id, quantity: 1 });
    const file = serializeBackup(buildBackup(db, new Date("2026-12-27T10:00:00.000Z")));

    const target = createTestDb();
    const result = importBackup(target, parseBackup(file));

    expect(result.imported).toBeGreaterThan(0);
    expect(result.skipped).toBe(0);
    const restored = getProduct(target, milk.id);
    expect(restored?.name).toBe("Milk 1L");
    expect(restored?.createdAt).toBeInstanceOf(Date);
    expect(result.tables.trips.imported).toBe(1);
    expect(result.tables.purchases.imported).toBe(1);
    expect(result.tables.pantry_items.imported).toBe(2);
    // Restored rows are ordinary local inserts waiting for the outbox.
    const pending = target.select().from(syncMutations).all().filter((m) => m.status === "pending");
    expect(pending.some((m) => m.tableName === "products" && m.operation === "insert")).toBe(true);
  });

  it("keeps existing rows and skips ids already on the device", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    const backup = parseBackup(serializeBackup(buildBackup(db)));

    const target = createTestDb();
    expect(importBackup(target, backup).imported).toBeGreaterThan(0);
    expect(importBackup(target, backup).imported).toBe(0);

    // A local edit after the first restore survives a second restore.
    target.update(products).set({ name: "Oat milk" }).where(eq(products.id, milk.id)).run();
    const second = importBackup(target, backup);
    expect(second.imported).toBe(0);
    expect(getProduct(target, milk.id)?.name).toBe("Oat milk");
  });

  it("skips rows whose parent is missing instead of failing", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    const trip = startTrip(db, { currency: "PHP" });
    addProductToTrip(db, {
      tripId: trip.id,
      productId: milk.id,
      currency: "PHP",
      shelfPriceMinor: 10_000,
    });
    deleteProduct(db, milk.id);
    // The backup has no tombstones: the product is gone but its purchase and
    // pantry lot are still live rows referencing it.
    const backup = parseBackup(serializeBackup(buildBackup(db)));

    const target = createTestDb();
    const result = importBackup(target, backup);

    expect(result.tables.products.imported).toBe(0);
    expect(result.tables.trips.imported).toBe(1);
    expect(result.tables.purchases.imported).toBe(0);
    expect(result.tables.purchases.skipped).toBe(1);
    expect(result.tables.pantry_items.skipped).toBe(1);
  });

  it("rejects files that are not a current YAGA backup", () => {
    expect(() => parseBackup("not json")).toThrow(/not valid JSON/);
    expect(() => parseBackup(JSON.stringify({ format: "other" }))).toThrow(/not a YAGA backup/);
    expect(() =>
      parseBackup(
        JSON.stringify({
          format: BACKUP_FORMAT,
          version: BACKUP_VERSION + 1,
          exportedAt: "2026-12-27T10:00:00.000Z",
          tables: {},
        }),
      ),
    ).toThrow(/newer version/);
    const parsed = parseBackup(
      JSON.stringify({
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        exportedAt: "2026-12-27T10:00:00.000Z",
        tables: { products: [{ id: "p1", name: "Milk" }], unknown_table: [{ id: "x" }] },
      }),
    );
    expect(parsed.tables.products).toHaveLength(1);
    expect(parsed.tables).not.toHaveProperty("unknown_table");
    expect(parsed.tables.purchases).toEqual([]);
  });
});
