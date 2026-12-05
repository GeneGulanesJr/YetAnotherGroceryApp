import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { categories, products, type Category } from "../schema";
import { trackDelete, trackInsert, trackUpdate } from "../outbox";
import type { Db } from "../types";

const DEFAULT_CATEGORY_NAMES = [
  "Produce",
  "Bakery",
  "Dairy",
  "Meat",
  "Seafood",
  "Pantry",
  "Frozen",
  "Beverages",
  "Snacks",
  "Household",
  "Personal Care",
  "Other",
] as const;

/** Seeds the default categories once; existing rows are never duplicated. */
export function ensureDefaultCategories(db: Db): void {
  const existing = new Set(listCategories(db).map((c) => c.name));
  for (const name of DEFAULT_CATEGORY_NAMES) {
    if (!existing.has(name)) {
      trackInsert(db, categories, { name, parentId: null, defaultUnit: null });
    }
  }
}

export function listCategories(db: Db): Category[] {
  return db
    .select()
    .from(categories)
    .where(isNull(categories.deletedAt))
    .orderBy(asc(categories.name))
    .all();
}

/** Case-insensitive lookup used by the manual capture form. */
export function findCategoryByName(db: Db, name: string): Category | undefined {
  return db
    .select()
    .from(categories)
    .where(
      sql`lower(${categories.name}) = lower(${name}) and ${categories.deletedAt} is null`,
    )
    .get();
}

export function getCategory(db: Db, id: string): Category | undefined {
  return db
    .select()
    .from(categories)
    .where(and(eq(categories.id, id), isNull(categories.deletedAt)))
    .get();
}

export interface CategoryInput {
  name: string;
  parentId?: string | null;
  defaultUnit?: string | null;
}

/**
 * Custom category. Names are unique among live categories (case-insensitive),
 * so a duplicate is a caller error rather than a silent second row.
 */
export function createCategory(db: Db, input: CategoryInput): Category {
  const name = input.name.trim();
  if (name === "") {
    throw new Error("Category name is required");
  }
  if (findCategoryByName(db, name) !== undefined) {
    throw new Error(`Category "${name}" already exists`);
  }
  return trackInsert(db, categories, {
    name,
    parentId: input.parentId ?? null,
    defaultUnit: input.defaultUnit ?? null,
  });
}

/** Renames a live category; returns undefined when the id is unknown or tombstoned. */
export function renameCategory(
  db: Db,
  id: string,
  name: string,
): Category | undefined {
  const trimmed = name.trim();
  if (trimmed === "") {
    throw new Error("Category name is required");
  }
  if (getCategory(db, id) === undefined) {
    return undefined;
  }
  const clash = findCategoryByName(db, trimmed);
  if (clash !== undefined && clash.id !== id) {
    throw new Error(`Category "${trimmed}" already exists`);
  }
  return trackUpdate(db, categories, id, { name: trimmed });
}

export interface MergeCategoryResult {
  source: Category;
  target: Category;
  movedProductCount: number;
  movedChildCategoryCount: number;
}

/**
 * Merges `sourceId` into `targetId`: every live product and child category
 * pointing at the source is repointed to the target, then the source is
 * tombstoned. Runs in one transaction so the outbox never sees a half-merge.
 */
export function mergeCategory(
  db: Db,
  sourceId: string,
  targetId: string,
): MergeCategoryResult | null {
  if (sourceId === targetId) {
    throw new Error("Cannot merge a category into itself");
  }
  const source = getCategory(db, sourceId);
  const target = getCategory(db, targetId);
  if (source === undefined || target === undefined) {
    return null;
  }

  return db.transaction((tx) => {
    const productIds = tx
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.categoryId, sourceId), isNull(products.deletedAt)))
      .all();
    for (const row of productIds) {
      trackUpdate(tx, products, row.id, { categoryId: targetId });
    }

    const childIds = tx
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.parentId, sourceId), isNull(categories.deletedAt)))
      .all();
    for (const row of childIds) {
      trackUpdate(tx, categories, row.id, { parentId: targetId });
    }

    trackDelete(tx, categories, sourceId);
    // Re-read so the returned source carries the real tombstone timestamp.
    const tombstoned = tx
      .select()
      .from(categories)
      .where(eq(categories.id, sourceId))
      .get()!;

    return {
      source: tombstoned,
      target,
      movedProductCount: productIds.length,
      movedChildCategoryCount: childIds.length,
    };
  });
}
