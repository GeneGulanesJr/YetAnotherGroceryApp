import { eq } from "drizzle-orm";

import { categories, products } from "../schema";
import {
  createCategory,
  findCategoryByName,
  listCategories,
  mergeCategory,
  renameCategory,
} from "../repositories/categories";
import { createProduct } from "../repositories/products";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

describe("category management", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("creates a custom category and rejects a duplicate name", () => {
    const snacks = createCategory(db, { name: "Snacks" });
    expect(findCategoryByName(db, "snacks")?.id).toBe(snacks.id);
    expect(() => createCategory(db, { name: " snacks " })).toThrow(/already exists/);
  });

  it("renames a category and refuses to collide with another", () => {
    const snacks = createCategory(db, { name: "Snacks" });
    const drinks = createCategory(db, { name: "Drinks" });

    expect(renameCategory(db, snacks.id, "  Chips  ")?.name).toBe("Chips");
    expect(() => renameCategory(db, snacks.id, "drinks")).toThrow(/already exists/);
    expect(renameCategory(db, "missing", "Nope")).toBeUndefined();
    expect(findCategoryByName(db, "Drinks")?.id).toBe(drinks.id);
  });

  it("merges a category: products and children move, source is tombstoned", () => {
    const snacks = createCategory(db, { name: "Snacks" });
    const chips = createCategory(db, { name: "Chips", parentId: snacks.id });
    const target = createCategory(db, { name: "Food" });
    const product = createProduct(db, { name: "Corn Chips", categoryId: snacks.id });

    const result = mergeCategory(db, snacks.id, target.id);

    expect(result?.movedProductCount).toBe(1);
    expect(result?.movedChildCategoryCount).toBe(1);
    expect(result?.source.deletedAt).not.toBeNull();
    expect(db.select().from(products).where(eq(products.id, product.id)).get()?.categoryId).toBe(target.id);
    expect(db.select().from(categories).where(eq(categories.id, chips.id)).get()?.parentId).toBe(target.id);
    expect(listCategories(db).map((category) => category.id)).not.toContain(snacks.id);
  });

  it("refuses to merge a category into itself and reports unknown ids", () => {
    const snacks = createCategory(db, { name: "Snacks" });
    expect(() => mergeCategory(db, snacks.id, snacks.id)).toThrow(/itself/);
    expect(mergeCategory(db, snacks.id, "missing")).toBeNull();
  });
});
