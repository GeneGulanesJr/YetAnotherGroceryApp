import { and, eq, isNull } from "drizzle-orm";

import { pantryItems, purchases } from "../schema";
import {
  addPantryLot,
  consumePantryProduct,
  dueForRestock,
  listPantry,
  pantryLotsFefo,
  setPantryLotExpiry,
} from "../repositories/pantry";
import { createProduct, updateProduct } from "../repositories/products";
import { addProductToTrip, completeTrip, removePurchase, restorePurchase, startTrip } from "../repositories/trips";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("pantry", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  function day(offset: number): Date {
    return new Date(Date.UTC(2026, 0, 1) + offset * DAY_MS);
  }

  function addToTrip(productId: string, quantity?: number) {
    const trip = startTrip(db, { currency: "PHP" });
    return addProductToTrip(db, {
      tripId: trip.id,
      productId,
      currency: "PHP",
      shelfPriceMinor: 10_000,
      quantity,
    });
  }

  it("seeds one pantry lot from a confirmed purchase", () => {
    const milk = createProduct(db, { name: "Milk 1L" });

    const { purchase } = addToTrip(milk.id, 2);

    const lots = pantryLotsFefo(db, milk.id);
    expect(lots).toHaveLength(1);
    expect(lots[0].quantity).toBe(2);
    expect(lots[0].purchaseId).toBe(purchase.id);
    expect(lots[0].expiresAt).toBeNull();
    expect(listPantry(db)[0]).toMatchObject({
      productId: milk.id,
      totalQuantity: 2,
      expiresAt: null,
    });
  });

  it("does not double-count when the same line is scanned again", () => {
    const milk = createProduct(db, { name: "Milk 1L" });

    addToTrip(milk.id, 1);
    const second = addToTrip(milk.id, 1);

    expect(second.duplicate).toBe(true);
    expect(second.purchase.quantity).toBe(2);
    // Still one lot, now holding the line's full quantity.
    const lots = pantryLotsFefo(db, milk.id);
    expect(lots).toHaveLength(1);
    expect(lots[0].quantity).toBe(2);
    expect(listPantry(db)[0].totalQuantity).toBe(2);
  });

  it("derives expiresAt from the product's shelf life when one is set", () => {
    const milk = createProduct(db, { name: "Milk 1L", shelfLifeDays: 5 });

    const { purchase } = addToTrip(milk.id, 1);

    const lot = pantryLotsFefo(db, milk.id)[0];
    expect(lot.purchasedAt).toEqual(purchase.purchasedAt);
    expect(lot.expiresAt).toEqual(new Date(purchase.purchasedAt.getTime() + 5 * DAY_MS));
  });

  it("consumes from the earliest-expiring lot first (FEFO)", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    const later = addPantryLot(db, { productId: milk.id, quantity: 1, expiresAt: day(10), purchasedAt: day(0) });
    const sooner = addPantryLot(db, { productId: milk.id, quantity: 1, expiresAt: day(2), purchasedAt: day(1) });

    const first = consumePantryProduct(db, milk.id);
    expect(first.consumed).toBe(1);
    expect(first.lotIds).toEqual([sooner.id]);

    // The soonest lot hits zero and is tombstoned, not resurrected.
    const tombstone = db.select().from(pantryItems).where(eq(pantryItems.id, sooner.id)).get();
    expect(tombstone?.deletedAt).not.toBeNull();
    expect(pantryLotsFefo(db, milk.id).map((lot) => lot.id)).toEqual([later.id]);

    const second = consumePantryProduct(db, milk.id);
    expect(second.lotIds).toEqual([later.id]);
    expect(listPantry(db)).toHaveLength(0);
  });

  it("decrements a lot without tombstoning while units are left", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    const lot = addPantryLot(db, { productId: milk.id, quantity: 3 });

    consumePantryProduct(db, milk.id);
    consumePantryProduct(db, milk.id);

    const live = pantryLotsFefo(db, milk.id);
    expect(live).toHaveLength(1);
    expect(live[0].id).toBe(lot.id);
    expect(live[0].quantity).toBe(1);
    expect(live[0].deletedAt).toBeNull();
    // Two plain domain updates plus the insert, no special-cased sync rows.
    expect(listPantry(db)[0].totalQuantity).toBe(1);
  });

  it("tombstones the last lot and re-adding inserts a fresh row", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    addToTrip(milk.id, 1);
    const seeded = pantryLotsFefo(db, milk.id)[0];

    consumePantryProduct(db, milk.id);
    expect(pantryLotsFefo(db, milk.id)).toHaveLength(0);

    // Re-purchasing the product adds a new lot; the tombstone stays put.
    addToTrip(milk.id, 1);
    const lots = pantryLotsFefo(db, milk.id);
    expect(lots).toHaveLength(1);
    expect(lots[0].id).not.toBe(seeded.id);
    expect(lots[0].quantity).toBe(1);

    const tombstone = db.select().from(pantryItems).where(eq(pantryItems.id, seeded.id)).get();
    expect(tombstone?.deletedAt).not.toBeNull();
    expect(listPantry(db)[0].totalQuantity).toBe(1);
  });

  it("shows a use-by date only when a lot is dated, and counts without dates", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    const rice = createProduct(db, { name: "Rice 5kg" });

    addPantryLot(db, { productId: milk.id, quantity: 1, expiresAt: day(3) });
    addPantryLot(db, { productId: rice.id, quantity: 2 });

    const lines = listPantry(db);
    // Soonest expiry first, undated products last.
    expect(lines.map((line) => line.productId)).toEqual([milk.id, rice.id]);
    expect(lines[0].expiresAt).toEqual(day(3));
    expect(lines[1].expiresAt).toBeNull();
    expect(lines[1].totalQuantity).toBe(2);
    consumePantryProduct(db, rice.id);
    expect(listPantry(db)[1].totalQuantity).toBe(1);
  });

  it("marks the soonest expiry across lots of the same product", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    addPantryLot(db, { productId: milk.id, quantity: 1, expiresAt: day(9) });
    const soon = addPantryLot(db, { productId: milk.id, quantity: 1, expiresAt: day(4) });

    expect(listPantry(db)[0].expiresAt).toEqual(day(4));

    // Editing an existing lot works with a plain update.
    setPantryLotExpiry(db, soon.id, null);
    expect(listPantry(db)[0].expiresAt).toEqual(day(9));
  });

  it("keeps a lot in step when the trip line quantity changes", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    updateProduct(db, milk.id, { shelfLifeDays: 7 });
    const { purchase } = addToTrip(milk.id, 2);

    const lot = pantryLotsFefo(db, milk.id)[0];
    expect(lot.quantity).toBe(2);
    expect(lot.expiresAt).toEqual(new Date(purchase.purchasedAt.getTime() + 7 * DAY_MS));

    consumePantryProduct(db, milk.id);
    expect(listPantry(db)[0].totalQuantity).toBe(1);

    // A later shelf-life change only affects lots created after it.
    updateProduct(db, milk.id, { shelfLifeDays: 1 });
    const fresh = addPantryLot(db, { productId: milk.id, quantity: 1 });
    expect(fresh.expiresAt).not.toBeNull();
    expect(fresh.expiresAt!.getTime() - fresh.purchasedAt.getTime()).toBe(DAY_MS);
  });

  it("takes the units back when a trip line is removed and re-adds them on undo", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    const { purchase } = addToTrip(milk.id, 2);
    expect(listPantry(db)[0].totalQuantity).toBe(2);

    expect(removePurchase(db, purchase.id)).toBe(true);
    expect(listPantry(db)).toHaveLength(0);

    const restored = restorePurchase(db, purchase.id);
    expect(restored?.quantity).toBe(2);
    expect(listPantry(db)[0].totalQuantity).toBe(2);
  });

  it("suggests a restock once the usual buying cadence has passed with nothing left", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    const firstTrip = startTrip(db, { currency: "PHP" });
    const firstPurchase = addToTrip(milk.id, 1).purchase;
    completeTrip(db, firstTrip.id);
    startTrip(db, { currency: "PHP" });
    const secondPurchase = addToTrip(milk.id, 1).purchase;

    // Bought 60 and 45 days ago: a 15-day rhythm last seen 45 days ago.
    db.update(purchases)
      .set({ purchasedAt: new Date(Date.now() - 60 * DAY_MS) })
      .where(eq(purchases.id, firstPurchase.id))
      .run();
    db.update(purchases)
      .set({ purchasedAt: new Date(Date.now() - 45 * DAY_MS) })
      .where(eq(purchases.id, secondPurchase.id))
      .run();

    // Still in the pantry, so nothing to buy yet.
    expect(dueForRestock(db)).toEqual([]);

    consumePantryProduct(db, milk.id, 2);
    const suggestions = dueForRestock(db);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).toMatchObject({
      productId: milk.id,
      productName: "Milk 1L",
      cadenceDays: 15,
      overdue: true,
    });
  });

  it("returns zero consumed when nothing is left", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    expect(consumePantryProduct(db, milk.id)).toEqual({ consumed: 0, lotIds: [] });
  });

  it("leaves no live pantry rows behind after consuming everything", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    addToTrip(milk.id, 2);

    consumePantryProduct(db, milk.id, 2);

    expect(listPantry(db)).toHaveLength(0);
    expect(
      db
        .select()
        .from(pantryItems)
        .where(and(eq(pantryItems.productId, milk.id), isNull(pantryItems.deletedAt)))
        .all(),
    ).toHaveLength(0);
  });
});
