import {
  addListItem,
  createList,
  estimateListTotalByStore,
  suggestFrequentProducts,
  suggestQuantityForProduct,
} from "../repositories/lists";
import { createProduct } from "../repositories/products";
import { recordPrice } from "../repositories/prices";
import { createStore } from "../repositories/stores";
import { addProductToTrip, completeTrip, startTrip } from "../repositories/trips";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

function buy(db: Db, productId: string, storeId: string | undefined, quantity: number, priceMinor: number) {
  const trip = startTrip(db, { currency: "PHP", storeId: storeId ?? null });
  addProductToTrip(db, {
    tripId: trip.id,
    productId,
    storeId: storeId ?? null,
    currency: "PHP",
    shelfPriceMinor: priceMinor,
    quantity,
  });
  completeTrip(db, trip.id);
}

describe("shopping list smarts", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("suggests a quantity from purchase history, never below one", () => {
    const milk = createProduct(db, { name: "Milk" });
    expect(suggestQuantityForProduct(db, milk.id).suggestedQuantity).toBe(1);

    buy(db, milk.id, undefined, 2, 12_000);
    buy(db, milk.id, undefined, 4, 12_000);

    const suggestion = suggestQuantityForProduct(db, milk.id);
    expect(suggestion.purchaseCount).toBe(2);
    expect(suggestion.averageQuantity).toBe(3);
    expect(suggestion.suggestedQuantity).toBe(3);
  });

  it("suggests frequent products that are not already on the list", () => {
    const milk = createProduct(db, { name: "Milk" });
    const bread = createProduct(db, { name: "Bread" });
    recordPrice(db, { productId: milk.id, currency: "PHP", regularPriceMinor: 12_000, capturedAt: day(1) });
    buy(db, milk.id, undefined, 1, 12_000);
    buy(db, milk.id, undefined, 1, 12_000);
    buy(db, bread.id, undefined, 1, 4_000);

    const suggestions = suggestFrequentProducts(db, { minPurchases: 2 });
    expect(suggestions.map((s) => s.productId)).toEqual([milk.id]);
    expect(suggestions[0]).toMatchObject({
      productName: "Milk",
      purchaseCount: 2,
      estimatedPriceMinor: 12_000,
      currency: "PHP",
    });

    const list = createList(db, { name: "Weekly" });
    addListItem(db, { listId: list.id, productId: milk.id, quantity: 1 });
    expect(suggestFrequentProducts(db, { minPurchases: 2 })).toEqual([]);
  });

  it("estimates a list total from latest prices and per store from history", () => {
    const store = createStore(db, { name: "Save More" });
    const milk = createProduct(db, { name: "Milk" });
    const bread = createProduct(db, { name: "Bread" });
    recordPrice(db, { productId: milk.id, currency: "PHP", regularPriceMinor: 12_000, capturedAt: day(1) });
    recordPrice(db, { productId: bread.id, currency: "PHP", regularPriceMinor: 4_000, capturedAt: day(1) });
    // Two purchases at the store so its history is deep enough for both lines.
    buy(db, milk.id, store.id, 1, 11_000);
    buy(db, milk.id, store.id, 1, 11_000);
    buy(db, bread.id, store.id, 1, 3_500);
    buy(db, bread.id, store.id, 1, 3_500);

    const list = createList(db, { name: "Weekly", currency: "PHP" });
    addListItem(db, { listId: list.id, productId: milk.id, quantity: 2 });
    addListItem(db, { listId: list.id, productId: bread.id, quantity: 1 });

    const [baseline, ...byStore] = estimateListTotalByStore(db, list.id);

    expect(baseline).toMatchObject({ storeId: null, estimatedTotalMinor: 28_000, complete: true });
    expect(byStore).toHaveLength(1);
    expect(byStore[0]).toMatchObject({
      storeId: store.id,
      storeName: "Save More",
      estimatedTotalMinor: 25_500,
      complete: true,
    });
  });

  it("returns an empty estimate for an unknown list and marks unpriced lines", () => {
    const milk = createProduct(db, { name: "Milk" });
    const list = createList(db, { name: "Weekly", currency: "PHP" });
    addListItem(db, { listId: list.id, productId: milk.id, quantity: 1 });

    expect(estimateListTotalByStore(db, "missing")).toEqual([]);
    const [baseline] = estimateListTotalByStore(db, list.id);
    expect(baseline).toMatchObject({ estimatedTotalMinor: 0, unpricedItemCount: 1, complete: false });
  });
});
