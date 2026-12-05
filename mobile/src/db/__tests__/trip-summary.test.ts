import { createProduct } from "../repositories/products";
import { createReceiptWithLines } from "../repositories/receipts";
import { createStore } from "../repositories/stores";
import {
  addProductToTrip,
  completeTrip,
  getTripDetail,
  getTripSummary,
  setTripNotes,
  startTrip,
} from "../repositories/trips";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

describe("trip summary + detail", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("summarises spend, savings, discrepancies, priciest item and categories", () => {
    const store = createStore(db, { name: "Save More" });
    const trip = startTrip(db, { currency: "PHP", storeId: store.id });
    const milk = createProduct(db, { name: "Milk" });
    const bread = createProduct(db, { name: "Bread" });
    addProductToTrip(db, { tripId: trip.id, productId: milk.id, currency: "PHP", shelfPriceMinor: 12_000, quantity: 2 });
    addProductToTrip(db, { tripId: trip.id, productId: bread.id, currency: "PHP", shelfPriceMinor: 4_000 });

    // Receipt: milk overcharged by 5.00 each, bread cheaper by 1.00, plus a discount line.
    createReceiptWithLines(db, {
      tripId: trip.id,
      storeId: store.id,
      currency: "PHP",
      lines: [
        { lineType: "product", descriptionRaw: "MILK 125.00", descriptionCorrected: null, quantity: 2, unitPriceMinor: 12_500, lineTotalMinor: 25_000 },
        { lineType: "product", descriptionRaw: "BREAD 30.00", descriptionCorrected: null, quantity: 1, unitPriceMinor: 3_000, lineTotalMinor: 3_000 },
        { lineType: "discount", descriptionRaw: "LESS 2.00", descriptionCorrected: null, quantity: null, unitPriceMinor: 200, lineTotalMinor: 200 },
      ],
    });

    const summary = getTripSummary(db, trip.id);

    expect(summary).not.toBeNull();
    expect(summary?.lineCount).toBe(2);
    expect(summary?.totalQuantity).toBe(3);
    expect(summary?.totalMinor).toBe(28_000);
    expect(summary?.overchargeMinor).toBe(1_000);
    expect(summary?.priceSavingsMinor).toBe(1_000);
    expect(summary?.discountMinor).toBe(200);
    expect(summary?.totalSavingsMinor).toBe(1_200);
    expect(summary?.pricingDiscrepancyCount).toBe(2);
    expect(summary?.mostExpensiveItem).toMatchObject({ productName: "Milk", lineTotalMinor: 24_000 });
    expect(summary?.spendingByCategory).toEqual([
      expect.objectContaining({ categoryId: null, totalMinor: 28_000, lineCount: 2 }),
    ]);
    expect(summary?.store?.name).toBe("Save More");
  });

  it("returns null for an unknown trip and an empty summary for a fresh one", () => {
    expect(getTripSummary(db, "missing")).toBeNull();
    const trip = startTrip(db, { currency: "PHP" });
    expect(getTripSummary(db, trip.id)).toMatchObject({
      lineCount: 0,
      totalMinor: 0,
      mostExpensiveItem: null,
      spendingByCategory: [],
    });
  });

  it("exposes past-trip detail and persists notes", () => {
    const trip = startTrip(db, { currency: "PHP" });
    const milk = createProduct(db, { name: "Milk" });
    addProductToTrip(db, { tripId: trip.id, productId: milk.id, currency: "PHP", shelfPriceMinor: 12_000 });
    completeTrip(db, trip.id);

    expect(setTripNotes(db, trip.id, "  bought for the party  ")?.notes).toBe("bought for the party");
    expect(setTripNotes(db, trip.id, "   ")?.notes).toBeNull();
    expect(setTripNotes(db, "missing", "x")).toBeUndefined();

    setTripNotes(db, trip.id, "party");
    const detail = getTripDetail(db, trip.id);
    expect(detail?.notes).toBe("party");
    expect(detail?.lines.map((line) => line.productName)).toEqual(["Milk"]);
    expect(detail?.totalMinor).toBe(12_000);
    expect(getTripDetail(db, "missing")).toBeNull();
  });
});
