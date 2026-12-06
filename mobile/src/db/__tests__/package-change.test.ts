import { addBarcodeToProduct, getProductPackageChange, getScanPackageChange } from "../repositories/barcodes";
import { createProduct, updateProduct } from "../repositories/products";
import { addProductToTrip, completeTrip, startTrip } from "../repositories/trips";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

describe("package change detection", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("reports no change before any purchase and after a matching one", () => {
    const milk = createProduct(db, { name: "Milk", packageQuantity: 1, packageSize: "1", unit: "L" });
    expect(getProductPackageChange(db, milk.id)).toMatchObject({ changed: false, lastPurchase: null });

    const trip = startTrip(db, { currency: "PHP" });
    addProductToTrip(db, { tripId: trip.id, productId: milk.id, currency: "PHP", shelfPriceMinor: 12_000 });
    completeTrip(db, trip.id);

    const change = getProductPackageChange(db, milk.id);
    expect(change?.changed).toBe(false);
    expect(change?.lastPurchase).toMatchObject({ packageSize: "1", unit: "L" });
  });

  it("flags a package that changed since the last purchase", () => {
    const milk = createProduct(db, { name: "Milk", packageQuantity: 1, packageSize: "1", unit: "L" });
    const trip = startTrip(db, { currency: "PHP" });
    addProductToTrip(db, { tripId: trip.id, productId: milk.id, currency: "PHP", shelfPriceMinor: 12_000 });
    completeTrip(db, trip.id);

    updateProduct(db, milk.id, { packageSize: "1.5" });

    const change = getProductPackageChange(db, milk.id);
    expect(change?.changed).toBe(true);
    expect(change?.stored.packageSize).toBe("1.5");
    expect(change?.lastPurchase?.packageSize).toBe("1");
  });

  it("treats equivalent sizes as unchanged and resolves through a scan", () => {
    const milk = createProduct(db, { name: "Milk", packageSize: "500", unit: "g" });
    addBarcodeToProduct(db, { productId: milk.id, barcode: "4801234567890" });
    const trip = startTrip(db, { currency: "PHP" });
    addProductToTrip(db, { tripId: trip.id, productId: milk.id, currency: "PHP", shelfPriceMinor: 9_000 });
    completeTrip(db, trip.id);

    updateProduct(db, milk.id, { packageSize: "500.0" });
    expect(getProductPackageChange(db, milk.id)?.changed).toBe(false);

    expect(getScanPackageChange(db, "4801234567890", "ean-13")?.productId).toBe(milk.id);
    expect(getScanPackageChange(db, "0000000000000", "ean-13")).toBeNull();
    expect(getProductPackageChange(db, "missing")).toBeNull();
  });
});
