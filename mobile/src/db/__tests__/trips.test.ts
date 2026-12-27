import { createImageRecord, saveImageCutout } from "../repositories/images";
import { recordPrice } from "../repositories/prices";
import { createProduct } from "../repositories/products";
import { createStore } from "../repositories/stores";
import {
  addProductToTrip,
  cancelTrip,
  completeTrip,
  getActiveTrip,
  getTripPurchases,
  listTrips,
  removePurchase,
  reopenTrip,
  restorePurchase,
  setPurchaseQuantity,
  setTripBudget,
  startTrip,
  tripTotalMinor,
} from "../repositories/trips";
import { getPendingMutationCount } from "../repositories/meta";
import { listPantry } from "../repositories/pantry";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

describe("shopping trips", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("returns the existing active trip instead of starting a second one", () => {
    const first = startTrip(db, { currency: "PHP" });
    const again = startTrip(db, { currency: "PHP" });
    expect(again.id).toBe(first.id);
    expect(getActiveTrip(db)?.id).toBe(first.id);
  });

  it("increments quantity on duplicate scans instead of adding a line", () => {
    const trip = startTrip(db, { currency: "PHP" });
    const milk = createProduct(db, { name: "Milk 1L", barcode: "4800017234567" });

    const first = addProductToTrip(db, {
      tripId: trip.id,
      productId: milk.id,
      currency: "PHP",
      shelfPriceMinor: 12_500,
      barcode: "4800017234567",
    });
    expect(first.duplicate).toBe(false);
    expect(first.purchase.quantity).toBe(1);

    const second = addProductToTrip(db, {
      tripId: trip.id,
      productId: milk.id,
      currency: "PHP",
      shelfPriceMinor: 12_500,
    });
    expect(second.duplicate).toBe(true);
    expect(second.purchase.id).toBe(first.purchase.id);
    expect(second.purchase.quantity).toBe(2);

    const lines = getTripPurchases(db, trip.id);
    expect(lines).toHaveLength(1);
    expect(lines[0].productName).toBe("Milk 1L");
    expect(tripTotalMinor(lines)).toBe(25_000);
  });

  it("supports deliberate separate lines when prices differ is a caller decision (same product still merges)", () => {
    const trip = startTrip(db, { currency: "PHP" });
    const apples = createProduct(db, { name: "Apples" });

    addProductToTrip(db, {
      tripId: trip.id,
      productId: apples.id,
      currency: "PHP",
      shelfPriceMinor: 5_000,
    });
    const higher = addProductToTrip(db, {
      tripId: trip.id,
      productId: apples.id,
      currency: "PHP",
      shelfPriceMinor: 9_000,
    });

    // Duplicate detection wins; the recorded shelf price stays the first one.
    expect(higher.duplicate).toBe(true);
    expect(getTripPurchases(db, trip.id)[0].shelfPriceMinor).toBe(5_000);
  });

  it("adjusts and removes quantities; zero removes the line", () => {
    const trip = startTrip(db, { currency: "PHP" });
    const eggs = createProduct(db, { name: "Eggs" });
    const { purchase } = addProductToTrip(db, {
      tripId: trip.id,
      productId: eggs.id,
      currency: "PHP",
      shelfPriceMinor: 8_000,
    });

    expect(setPurchaseQuantity(db, purchase.id, 3)?.quantity).toBe(3);
    setPurchaseQuantity(db, purchase.id, 0);
    expect(getTripPurchases(db, trip.id)).toHaveLength(0);

    const more = addProductToTrip(db, {
      tripId: trip.id,
      productId: eggs.id,
      currency: "PHP",
      shelfPriceMinor: 8_000,
    });
    removePurchase(db, more.purchase.id);
    expect(getTripPurchases(db, trip.id)).toHaveLength(0);
  });

  it("restores a removed line as a fresh row and reopens a cancelled run", () => {
    const trip = startTrip(db, { currency: "PHP" });
    const eggs = createProduct(db, { name: "Eggs" });
    const { purchase } = addProductToTrip(db, {
      tripId: trip.id,
      productId: eggs.id,
      currency: "PHP",
      shelfPriceMinor: 8_000,
      quantity: 2,
    });
    removePurchase(db, purchase.id);
    expect(getTripPurchases(db, trip.id)).toHaveLength(0);

    const restored = restorePurchase(db, purchase.id);
    // New id: sync rejects an insert whose id the server already has.
    expect(restored?.id).not.toBe(purchase.id);
    expect(restored?.quantity).toBe(2);
    expect(getTripPurchases(db, trip.id).map((line) => line.productName)).toEqual(["Eggs"]);
    // Live rows are not restorable.
    expect(restorePurchase(db, restored!.id)).toBeUndefined();

    cancelTrip(db, trip.id);
    expect(reopenTrip(db, trip.id)?.status).toBe("active");
    expect(getActiveTrip(db)?.id).toBe(trip.id);
    expect(reopenTrip(db, trip.id)).toBeUndefined();
  });

  it("folds a restored line into a live line for the same product instead of duplicating it", () => {
    const trip = startTrip(db, { currency: "PHP" });
    const eggs = createProduct(db, { name: "Eggs" });
    const first = addProductToTrip(db, {
      tripId: trip.id,
      productId: eggs.id,
      currency: "PHP",
      shelfPriceMinor: 8_000,
      quantity: 1,
    });
    removePurchase(db, first.purchase.id);

    // Re-add the product before the undo lands: one live line, quantity 1.
    const readded = addProductToTrip(db, {
      tripId: trip.id,
      productId: eggs.id,
      currency: "PHP",
      shelfPriceMinor: 8_500,
      quantity: 1,
    });
    expect(readded.duplicate).toBe(false);

    const restored = restorePurchase(db, first.purchase.id);
    // Merged into the existing row rather than adding a second Eggs line.
    expect(restored?.id).toBe(readded.purchase.id);
    expect(restored?.quantity).toBe(2);
    expect(getTripPurchases(db, trip.id)).toHaveLength(1);
    // Pantry follows the merged line: one lot holding both units.
    expect(listPantry(db).find((line) => line.productId === eggs.id)?.totalQuantity).toBe(2);
  });

  it("completes a trip once and reports it in history with totals", () => {
    const store = createStore(db, { name: "Save More" });
    const trip = startTrip(db, { currency: "PHP", storeId: store.id });
    const milk = createProduct(db, { name: "Milk 1L" });
    const bread = createProduct(db, { name: "Bread" });
    addProductToTrip(db, { tripId: trip.id, productId: milk.id, currency: "PHP", shelfPriceMinor: 12_500 });
    addProductToTrip(db, { tripId: trip.id, productId: bread.id, currency: "PHP", shelfPriceMinor: 6_000, quantity: 2 });

    const completed = completeTrip(db, trip.id);
    expect(completed?.status).toBe("completed");
    expect(completed?.endedAt).not.toBeNull();
    // Completing twice is a no-op.
    expect(completeTrip(db, trip.id)).toBeUndefined();
    expect(getActiveTrip(db)).toBeUndefined();

    const history = listTrips(db, { status: "completed" });
    expect(history).toHaveLength(1);
    expect(history[0].storeName).toBe("Save More");
    expect(history[0].purchaseCount).toBe(2);
    expect(history[0].totalMinor).toBe(12_500 + 6_000 * 2);
  });

  it("cancels an active trip", () => {
    const trip = startTrip(db, { currency: "PHP" });
    expect(cancelTrip(db, trip.id)?.status).toBe("cancelled");
    expect(getActiveTrip(db)).toBeUndefined();
  });

  it("starts with a budget, edits it while active, and lists it", () => {
    const trip = startTrip(db, { currency: "PHP", budgetMinor: 200000 });
    expect(trip.budgetMinor).toBe(200000);
    expect(setTripBudget(db, trip.id, 150000)?.budgetMinor).toBe(150000);
    expect(listTrips(db)[0].budgetMinor).toBe(150000);
    completeTrip(db, trip.id);
    expect(setTripBudget(db, trip.id, null)).toBeUndefined();
  });

  it("writes outbox mutations for every trip operation", () => {
    const before = getPendingMutationCount(db);
    const trip = startTrip(db, { currency: "PHP" });
    const milk = createProduct(db, { name: "Milk 1L" });
    addProductToTrip(db, { tripId: trip.id, productId: milk.id, currency: "PHP", shelfPriceMinor: 1_000 });
    completeTrip(db, trip.id);

    const delta = getPendingMutationCount(db) - before;
    // trip + product + purchase + pantry lot (seeded by the purchase) + trip update
    expect(delta).toBe(5);
  });

  describe("line photos", () => {
    it("uses the photo snapped during the trip, then the product photo, then none", () => {
      const before = new Date(Date.now() - 60_000);
      const productPhoto = createImageRecord(db, { localUri: "file:///product.jpg" });
      const oldSnap = createImageRecord(db, { localUri: "file:///old.jpg", thumbnailUri: "file:///old-t.jpg" });
      const snap = createImageRecord(db, { localUri: "file:///snap.jpg", thumbnailUri: "file:///snap-t.jpg" });

      const milk = createProduct(db, { name: "Milk", photoImageId: productPhoto.id });
      const rice = createProduct(db, { name: "Rice", photoImageId: productPhoto.id });
      const salt = createProduct(db, { name: "Salt" });
      // A price photo from an earlier run must not leak into this one.
      recordPrice(db, { productId: rice.id, currency: "PHP", regularPriceMinor: 100, sourceImageId: oldSnap.id, capturedAt: before });

      const trip = startTrip(db, { currency: "PHP" });
      recordPrice(db, { productId: milk.id, currency: "PHP", regularPriceMinor: 8950, sourceImageId: snap.id });
      for (const product of [milk, rice, salt]) {
        addProductToTrip(db, { tripId: trip.id, productId: product.id, currency: "PHP", shelfPriceMinor: 100 });
      }

      const photos = Object.fromEntries(getTripPurchases(db, trip.id).map((line) => [line.productName, line.photoUri]));
      expect(photos).toEqual({ Milk: "file:///snap-t.jpg", Rice: "file:///product.jpg", Salt: null });
    });

    it("returns the cutout of the chosen photo only, without touching the outbox", () => {
      const oldSnap = createImageRecord(db, { localUri: "file:///old.jpg" });
      const snap = createImageRecord(db, { localUri: "file:///snap.jpg" });
      const plain = createImageRecord(db, { localUri: "file:///plain.jpg" });
      const milk = createProduct(db, { name: "Milk" });
      const rice = createProduct(db, { name: "Rice" });
      const trip = startTrip(db, { currency: "PHP" });
      const earlier = new Date(Date.now() + 1_000);
      const later = new Date(Date.now() + 2_000);
      recordPrice(db, { productId: milk.id, currency: "PHP", regularPriceMinor: 100, sourceImageId: oldSnap.id, capturedAt: earlier });
      recordPrice(db, { productId: milk.id, currency: "PHP", regularPriceMinor: 100, sourceImageId: snap.id, capturedAt: later });
      recordPrice(db, { productId: rice.id, currency: "PHP", regularPriceMinor: 100, sourceImageId: plain.id });
      for (const product of [milk, rice]) {
        addProductToTrip(db, { tripId: trip.id, productId: product.id, currency: "PHP", shelfPriceMinor: 100 });
      }
      const pending = getPendingMutationCount(db);

      saveImageCutout(db, { imageId: oldSnap.id, uri: "file:///old-cutout.png", width: 9, height: 9 });
      saveImageCutout(db, { imageId: snap.id, uri: "file:///cutout.png", width: 120, height: 300 });

      expect(getPendingMutationCount(db)).toBe(pending);
      const lines = Object.fromEntries(getTripPurchases(db, trip.id).map((line) => [line.productName, line]));
      expect(lines.Milk.cutout).toEqual({ uri: "file:///cutout.png", width: 120, height: 300 });
      expect(lines.Milk.photoUri).toBe("file:///snap.jpg");
      expect(lines.Rice.cutout).toBeNull();
      expect(lines.Rice.photoUri).toBe("file:///plain.jpg");
    });
  });
});
