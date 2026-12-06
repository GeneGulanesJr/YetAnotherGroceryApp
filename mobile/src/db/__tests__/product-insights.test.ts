import { eq } from "drizzle-orm";

import { purchases } from "../schema";
import {
  createProduct,
  getProductPurchaseStats,
  getProductStats,
  listFavoriteProducts,
  listFrequentlyPurchasedProducts,
  listRecentlyPurchasedProducts,
  searchProducts,
  updateProduct,
} from "../repositories/products";
import { createCategory } from "../repositories/categories";
import { recordPrice } from "../repositories/prices";
import { createStore } from "../repositories/stores";
import { addProductToTrip, completeTrip, startTrip } from "../repositories/trips";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

/** One finished trip with a single purchase line, dated explicitly. */
function buy(
  db: Db,
  input: { productId: string; storeId?: string; quantity?: number; priceMinor: number; at: Date },
) {
  const trip = startTrip(db, { currency: "PHP", storeId: input.storeId });
  const { purchase } = addProductToTrip(db, {
    tripId: trip.id,
    productId: input.productId,
    storeId: input.storeId ?? null,
    currency: "PHP",
    shelfPriceMinor: input.priceMinor,
    quantity: input.quantity ?? 1,
  });
  // addProductToTrip stamps "now"; tests need a controlled purchase date.
  db.update(purchases).set({ purchasedAt: input.at }).where(eq(purchases.id, purchase.id)).run();
  completeTrip(db, trip.id);
  return trip;
}

describe("product insights", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("filters search by barcode, category, store, date window and price range", () => {
    const snacks = createCategory(db, { name: "Snacks" });
    const store = createStore(db, { name: "Save More" });
    const chips = createProduct(db, { name: "Corn Chips", brand: "Crunch", categoryId: snacks.id, barcode: "4801234567890" });
    const milk = createProduct(db, { name: "Fresh Milk", brand: "Dairy" });
    recordPrice(db, { productId: chips.id, currency: "PHP", regularPriceMinor: 5_000, capturedAt: day(1) });
    recordPrice(db, { productId: milk.id, currency: "PHP", regularPriceMinor: 12_000, capturedAt: day(1) });
    buy(db, { productId: chips.id, storeId: store.id, priceMinor: 5_000, at: day(2) });

    expect(searchProducts(db, "chips").map((p) => p.id)).toEqual([chips.id]);
    expect(searchProducts(db, "dairy").map((p) => p.id)).toEqual([milk.id]);
    expect(searchProducts(db, "", { barcode: "4801234567890" }).map((p) => p.id)).toEqual([chips.id]);
    expect(searchProducts(db, "", { categoryId: snacks.id }).map((p) => p.id)).toEqual([chips.id]);
    expect(searchProducts(db, "", { storeId: store.id }).map((p) => p.id)).toEqual([chips.id]);
    expect(searchProducts(db, "", { purchasedFrom: day(1), purchasedTo: day(3) }).map((p) => p.id)).toEqual([chips.id]);
    expect(searchProducts(db, "", { purchasedFrom: day(10) })).toEqual([]);
    expect(searchProducts(db, "", { maxPriceMinor: 6_000, currency: "PHP" }).map((p) => p.id)).toEqual([chips.id]);
    expect(searchProducts(db, "", { minPriceMinor: 6_000, currency: "PHP" }).map((p) => p.id)).toEqual([milk.id]);
  });

  it("lists recently purchased, frequent and favourite products", () => {
    const store = createStore(db, { name: "Save More" });
    const milk = createProduct(db, { name: "Milk" });
    const bread = createProduct(db, { name: "Bread" });
    const soap = createProduct(db, { name: "Soap" });
    updateProduct(db, soap.id, { isFavorite: 1 });

    buy(db, { productId: milk.id, storeId: store.id, priceMinor: 12_000, at: day(1) });
    buy(db, { productId: milk.id, storeId: store.id, priceMinor: 12_000, at: day(3) });
    buy(db, { productId: bread.id, storeId: store.id, priceMinor: 4_000, at: day(5) });

    expect(listRecentlyPurchasedProducts(db).map((p) => p.id)).toEqual([bread.id, milk.id]);
    expect(listFrequentlyPurchasedProducts(db).map((p) => p.id)).toEqual([milk.id]);
    expect(listFrequentlyPurchasedProducts(db, { minPurchases: 1 }).map((p) => p.id)).toEqual([milk.id, bread.id]);
    expect(listFavoriteProducts(db).map((p) => p.id)).toEqual([soap.id]);
  });

  it("computes purchase frequency, average quantity, gaps and favourite store", () => {
    const a = createStore(db, { name: "A" });
    const b = createStore(db, { name: "B" });
    const milk = createProduct(db, { name: "Milk" });

    buy(db, { productId: milk.id, storeId: a.id, quantity: 1, priceMinor: 12_000, at: day(1) });
    buy(db, { productId: milk.id, storeId: a.id, quantity: 3, priceMinor: 12_000, at: day(3) });
    buy(db, { productId: milk.id, storeId: b.id, quantity: 2, priceMinor: 12_000, at: day(9) });

    const stats = getProductPurchaseStats(db, milk.id);
    expect(stats.purchaseCount).toBe(3);
    expect(stats.totalQuantity).toBe(6);
    expect(stats.averageQuantity).toBe(2);
    expect(stats.averageDaysBetweenPurchases).toBe(4);
    expect(stats.favoriteStoreId).toBe(a.id);
    expect(stats.favoriteStoreName).toBe("A");
    expect(stats.favoriteStorePurchaseCount).toBe(2);

    expect(getProductPurchaseStats(db, "missing")).toMatchObject({
      purchaseCount: 0,
      averageDaysBetweenPurchases: null,
      favoriteStoreId: null,
    });
  });

  it("bundles price and purchase stats, and returns null for unknown products", () => {
    const milk = createProduct(db, { name: "Milk" });
    recordPrice(db, { productId: milk.id, currency: "PHP", regularPriceMinor: 12_000, capturedAt: day(1) });

    expect(getProductStats(db, milk.id)?.prices?.latestPriceMinor).toBe(12_000);
    expect(getProductStats(db, milk.id)?.purchases.purchaseCount).toBe(0);
    expect(getProductStats(db, "missing")).toBeNull();
  });
});
