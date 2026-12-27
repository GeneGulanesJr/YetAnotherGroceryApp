import { backupFileName, buildBackup, serializeBackup, BACKUP_FORMAT } from "../backup";
import { addPantryLot } from "../repositories/pantry";
import { createProduct, deleteProduct } from "../repositories/products";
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
    expect(backup.version).toBe(1);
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

  it("names the file by export date", () => {
    expect(backupFileName(new Date("2026-12-27T23:59:00.000Z"))).toBe("yaga-backup-2026-12-27.json");
  });
});
