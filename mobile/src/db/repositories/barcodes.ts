import { and, desc, eq, isNull } from "drizzle-orm";
import {
  productBarcodes,
  products,
  purchases,
  type Product,
  type ProductBarcode,
} from "../schema";
import { trackInsert } from "../outbox";
import type { Executor } from "../types";
import { barcodeLookupKeys, type ScannedFormat } from "../../utils/barcode";

export interface BarcodeMatch {
  product: Product;
  barcodeRecord: ProductBarcode;
}

/** The scan-resolution lookup: barcode -> live product, ignoring tombstones. */
export function findByBarcode(db: Executor, barcode: string): BarcodeMatch | null {
  const row = db
    .select({ barcodeRecord: productBarcodes, product: products })
    .from(productBarcodes)
    .innerJoin(products, eq(products.id, productBarcodes.productId))
    .where(
      and(
        eq(productBarcodes.barcode, barcode),
        isNull(productBarcodes.deletedAt),
        isNull(products.deletedAt),
      ),
    )
    .get();
  return row ?? null;
}

/** Resolves a raw scan through every alias key (UPC-A/EAN-13, UPC-E, weighed-item code). */
export function findByScan(
  db: Executor,
  raw: string,
  format: ScannedFormat,
): BarcodeMatch | null {
  for (const key of barcodeLookupKeys(raw, format)) {
    const match = findByBarcode(db, key);
    if (match !== null) {
      return match;
    }
  }
  return null;
}

export function listBarcodesForProduct(
  db: Executor,
  productId: string,
): ProductBarcode[] {
  return db
    .select()
    .from(productBarcodes)
    .where(
      and(
        eq(productBarcodes.productId, productId),
        isNull(productBarcodes.deletedAt),
      ),
    )
    .all();
}

/**
 * Associates a barcode with a product. Throws if the barcode is already live
 * for another product — the caller must resolve the conflict first.
 */
export function addBarcodeToProduct(
  db: Executor,
  input: { productId: string; barcode: string },
): ProductBarcode {
  const existing = findByBarcode(db, input.barcode);
  if (existing !== null && existing.product.id !== input.productId) {
    throw new Error(
      `Barcode ${input.barcode} is already assigned to another product`,
    );
  }
  return trackInsert(db, productBarcodes, {
    productId: input.productId,
    barcode: input.barcode,
  });
}

export interface PackageSnapshot {
  packageQuantity: number | null;
  packageSize: string | null;
  unit: string | null;
}

export interface ProductPackageChange {
  productId: string;
  /** Package details currently stored on the product row. */
  stored: PackageSnapshot;
  /** Package details recorded on the most recent purchase, if any. */
  lastPurchase: (PackageSnapshot & { purchaseId: string; purchasedAt: Date }) | null;
  /** True when the last purchase recorded a package that differs from the stored one. */
  changed: boolean;
}

/**
 * Spec: "Package size confirmation" / "Detect possible product changes". The
 * purchase snapshot is what makes a change detectable — the product row only
 * ever holds the latest values.
 */
export function getProductPackageChange(
  db: Executor,
  productId: string,
): ProductPackageChange | null {
  const product = db
    .select()
    .from(products)
    .where(and(eq(products.id, productId), isNull(products.deletedAt)))
    .get();
  if (product === undefined) {
    return null;
  }

  const stored: PackageSnapshot = {
    packageQuantity: product.packageQuantity,
    packageSize: product.packageSize,
    unit: product.unit,
  };

  const lastPurchase = db
    .select()
    .from(purchases)
    .where(and(eq(purchases.productId, productId), isNull(purchases.deletedAt)))
    .orderBy(desc(purchases.purchasedAt), desc(purchases.id))
    .limit(1)
    .get();

  if (lastPurchase === undefined) {
    return { productId, stored, lastPurchase: null, changed: false };
  }

  const recorded: PackageSnapshot & { purchaseId: string; purchasedAt: Date } = {
    purchaseId: lastPurchase.id,
    purchasedAt: lastPurchase.purchasedAt,
    packageQuantity: lastPurchase.packageQuantity,
    packageSize: lastPurchase.packageSize,
    unit: lastPurchase.unit,
  };

  return {
    productId,
    stored,
    lastPurchase: recorded,
    changed: !isEmptyPackage(recorded) && !samePackage(stored, recorded),
  };
}

/** Scan-side wrapper: resolves the barcode, then reports the package change. */
export function getScanPackageChange(
  db: Executor,
  raw: string,
  format: ScannedFormat,
): ProductPackageChange | null {
  const match = findByScan(db, raw, format);
  return match === null ? null : getProductPackageChange(db, match.product.id);
}

function isEmptyPackage(snapshot: PackageSnapshot): boolean {
  return (
    snapshot.packageQuantity === null &&
    snapshot.packageSize === null &&
    snapshot.unit === null
  );
}

function samePackage(a: PackageSnapshot, b: PackageSnapshot): boolean {
  return (
    a.packageQuantity === b.packageQuantity &&
    normalizeSize(a.packageSize) === normalizeSize(b.packageSize) &&
    normalizeUnit(a.unit) === normalizeUnit(b.unit)
  );
}

/** "500" and "500.0" are the same package; anything unparseable compares as text. */
function normalizeSize(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed === "") {
    return null;
  }
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) ? String(parsed) : trimmed.toLowerCase();
}

function normalizeUnit(value: string | null): string | null {
  if (value === null) {
    return null;
  }
  const trimmed = value.trim().toLowerCase();
  return trimmed === "" ? null : trimmed;
}
