import { assessProductPrice, getProductPriceStats, recordPrice } from "../repositories/prices";
import { createProduct } from "../repositories/products";
import { createStore } from "../repositories/stores";
import { assessPriceAgainstHistory } from "../../utils/priceAssessment";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

const day = (n: number) => new Date(Date.UTC(2026, 0, n));

describe("price stats + assessment", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("returns null without observations and never mixes currencies", () => {
    const product = createProduct(db, { name: "Milk" });
    expect(getProductPriceStats(db, product.id)).toBeNull();

    recordPrice(db, { productId: product.id, currency: "PHP", regularPriceMinor: 12_000, capturedAt: day(1) });
    recordPrice(db, { productId: product.id, currency: "USD", regularPriceMinor: 999, capturedAt: day(2) });

    const stats = getProductPriceStats(db, product.id);
    expect(stats?.currency).toBe("USD");
    expect(stats?.observationCount).toBe(1);
    expect(getProductPriceStats(db, product.id, { currency: "PHP" })?.latestPriceMinor).toBe(12_000);
  });

  it("computes lowest, highest, average, best-price date and movement", () => {
    const product = createProduct(db, { name: "Milk" });
    recordPrice(db, { productId: product.id, currency: "PHP", regularPriceMinor: 12_000, capturedAt: day(1) });
    recordPrice(db, { productId: product.id, currency: "PHP", regularPriceMinor: 10_000, capturedAt: day(5) });
    recordPrice(db, { productId: product.id, currency: "PHP", regularPriceMinor: 14_000, capturedAt: day(9) });

    const stats = getProductPriceStats(db, product.id);

    expect(stats?.lowestPriceMinor).toBe(10_000);
    expect(stats?.bestPriceMinor).toBe(10_000);
    expect(stats?.bestPriceRecordedAt).toEqual(day(5));
    expect(stats?.highestPriceMinor).toBe(14_000);
    expect(stats?.averagePriceMinor).toBe(12_000);
    expect(stats?.latestPriceMinor).toBe(14_000);
    expect(stats?.previousPriceMinor).toBe(10_000);
    expect(stats?.priceMovementMinor).toBe(4_000);
    expect(stats?.differenceFromAverageMinor).toBe(2_000);
  });

  it("scopes stats to one store when asked", () => {
    const product = createProduct(db, { name: "Milk" });
    const store = createStore(db, { name: "Save More" });
    recordPrice(db, { productId: product.id, currency: "PHP", regularPriceMinor: 12_000, capturedAt: day(1) });
    recordPrice(db, {
      productId: product.id,
      storeId: store.id,
      currency: "PHP",
      regularPriceMinor: 9_000,
      capturedAt: day(2),
    });

    expect(getProductPriceStats(db, product.id)?.lowestPriceMinor).toBe(9_000);
    expect(getProductPriceStats(db, product.id, { storeId: store.id })?.observationCount).toBe(1);
  });

  it("classifies a candidate price as below / average / above with a good-deal flag", () => {
    const history = [10_000, 12_000, 14_000];

    expect(assessPriceAgainstHistory({ priceMinor: 9_000, historyMinor: history })).toMatchObject({
      verdict: "below",
      goodDeal: true,
      differenceFromAverageMinor: -3_000,
    });
    expect(assessPriceAgainstHistory({ priceMinor: 12_000, historyMinor: history })).toMatchObject({
      verdict: "average",
      goodDeal: false,
    });
    expect(assessPriceAgainstHistory({ priceMinor: 15_000, historyMinor: history })).toMatchObject({
      verdict: "above",
      goodDeal: false,
    });
    expect(assessPriceAgainstHistory({ priceMinor: 10_100, historyMinor: history })?.goodDeal).toBe(true);
    expect(assessPriceAgainstHistory({ priceMinor: 10_500, historyMinor: history })?.goodDeal).toBe(false);
    expect(assessPriceAgainstHistory({ priceMinor: 10_000, historyMinor: [] })).toBeNull();
  });

  it("assesses a shelf price against the product's own history", () => {
    const product = createProduct(db, { name: "Milk" });
    recordPrice(db, { productId: product.id, currency: "PHP", regularPriceMinor: 12_000, capturedAt: day(1) });
    recordPrice(db, { productId: product.id, currency: "PHP", regularPriceMinor: 12_500, capturedAt: day(2) });

    expect(assessProductPrice(db, product.id, 11_000)?.verdict).toBe("below");
    expect(assessProductPrice(db, product.id, 12_200)?.verdict).toBe("average");
    expect(assessProductPrice(db, "missing", 11_000)).toBeNull();
  });
});
