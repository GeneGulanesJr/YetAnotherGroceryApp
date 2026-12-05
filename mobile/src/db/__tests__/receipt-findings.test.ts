import { createProduct } from "../repositories/products";
import { createReceiptWithLines, getReceiptFindings } from "../repositories/receipts";
import { addProductToTrip, startTrip } from "../repositories/trips";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

describe("receipt findings", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("flags a wrong quantity and a missing discount", () => {
    const trip = startTrip(db, { currency: "PHP" });
    const milk = createProduct(db, { name: "Nestle Fresh Milk 1L" });
    addProductToTrip(db, {
      tripId: trip.id,
      productId: milk.id,
      currency: "PHP",
      shelfPriceMinor: 12_000,
      expectedUnitPriceMinor: 11_500, // shelf promised a cheaper checkout price
      quantity: 1,
    });

    const receipt = createReceiptWithLines(db, {
      tripId: trip.id,
      storeId: null,
      currency: "PHP",
      lines: [
        {
          lineType: "product",
          descriptionRaw: "NESTLE FRESH MILK 1L 120.00",
          descriptionCorrected: null,
          quantity: 2, // receipt says two, only one was scanned
          unitPriceMinor: 12_000,
          lineTotalMinor: 24_000,
        },
      ],
    });

    const findings = getReceiptFindings(db, receipt.id);
    expect(findings.map((finding) => finding.kind).sort()).toEqual(["missing-discount", "wrong-quantity"]);
    expect(findings.find((f) => f.kind === "wrong-quantity")?.amountMinor).toBe(12_000);
    expect(findings.find((f) => f.kind === "missing-discount")?.amountMinor).toBe(500);
  });

  it("flags a duplicate charge for the same product", () => {
    const trip = startTrip(db, { currency: "PHP" });
    const bread = createProduct(db, { name: "Bread" });
    addProductToTrip(db, { tripId: trip.id, productId: bread.id, currency: "PHP", shelfPriceMinor: 4_000 });

    const receipt = createReceiptWithLines(db, {
      tripId: trip.id,
      storeId: null,
      currency: "PHP",
      lines: [
        { lineType: "product", descriptionRaw: "BREAD 40.00", descriptionCorrected: null, quantity: 1, unitPriceMinor: 4_000, lineTotalMinor: 4_000 },
        { lineType: "product", descriptionRaw: "BREAD 40.00", descriptionCorrected: null, quantity: 1, unitPriceMinor: 4_000, lineTotalMinor: 4_000 },
      ],
    });

    const duplicates = getReceiptFindings(db, receipt.id).filter((f) => f.kind === "duplicate-charge");
    expect(duplicates).toHaveLength(1);
    expect(duplicates[0].amountMinor).toBe(4_000);
    expect(duplicates[0].message).toMatch(/more than once/);
  });

  it("reports nothing for a clean receipt or an unknown receipt", () => {
    const trip = startTrip(db, { currency: "PHP" });
    const soap = createProduct(db, { name: "Soap" });
    addProductToTrip(db, { tripId: trip.id, productId: soap.id, currency: "PHP", shelfPriceMinor: 3_000 });

    const receipt = createReceiptWithLines(db, {
      tripId: trip.id,
      storeId: null,
      currency: "PHP",
      lines: [
        { lineType: "product", descriptionRaw: "SOAP 30.00", descriptionCorrected: null, quantity: 1, unitPriceMinor: 3_000, lineTotalMinor: 3_000 },
      ],
    });

    expect(getReceiptFindings(db, receipt.id)).toEqual([]);
    expect(getReceiptFindings(db, "missing")).toEqual([]);
  });
});
