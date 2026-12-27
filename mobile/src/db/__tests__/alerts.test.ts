import { getPriceAlert, listPriceAlerts, removePriceAlert, setPriceAlert } from "../repositories/alerts";
import { recordPrice } from "../repositories/prices";
import { createProduct } from "../repositories/products";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

describe("price alerts", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("creates one alert per product and currency, and retargets it", () => {
    const milk = createProduct(db, { name: "Milk 1L" });

    const first = setPriceAlert(db, { productId: milk.id, currency: "PHP", targetMinor: 10_000 });
    const retargeted = setPriceAlert(db, { productId: milk.id, currency: "PHP", targetMinor: 8_500 });

    expect(retargeted.id).toBe(first.id);
    expect(retargeted.targetMinor).toBe(8_500);
    expect(listPriceAlerts(db)).toHaveLength(1);
    expect(getPriceAlert(db, milk.id, "PHP")?.targetMinor).toBe(8_500);
    // A different currency is its own alert.
    setPriceAlert(db, { productId: milk.id, currency: "USD", targetMinor: 200 });
    expect(listPriceAlerts(db)).toHaveLength(2);
  });

  it("rejects a non-positive target", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    expect(() => setPriceAlert(db, { productId: milk.id, currency: "PHP", targetMinor: 0 })).toThrow(
      /greater than zero/,
    );
  });

  it("derives triggered from the latest observed price", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    setPriceAlert(db, { productId: milk.id, currency: "PHP", targetMinor: 9_000 });

    // No price captured yet: watching, not triggered.
    expect(listPriceAlerts(db)[0]).toMatchObject({ latestMinor: null, triggered: false });

    recordPrice(db, { productId: milk.id, currency: "PHP", regularPriceMinor: 9_500 });
    const expensive = listPriceAlerts(db)[0];
    expect(expensive.latestMinor).toBe(9_500);
    expect(expensive.triggered).toBe(false);

    // A later, cheaper observation sets it off.
    recordPrice(db, { productId: milk.id, currency: "PHP", regularPriceMinor: 8_800 });
    const cheap = listPriceAlerts(db)[0];
    expect(cheap.latestMinor).toBe(8_800);
    expect(cheap.triggered).toBe(true);
    expect(cheap.productName).toBe("Milk 1L");
  });

  it("removes an alert softly so it stops being listed", () => {
    const milk = createProduct(db, { name: "Milk 1L" });
    const alert = setPriceAlert(db, { productId: milk.id, currency: "PHP", targetMinor: 9_000 });
    expect(removePriceAlert(db, alert.id)).toBe(true);
    expect(listPriceAlerts(db)).toHaveLength(0);
    expect(getPriceAlert(db, milk.id, "PHP")).toBeUndefined();
  });
});
