import { createImageRecord } from "../repositories/images";
import { createStore, listStores, updateStore } from "../repositories/stores";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

describe("stores repository", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("keeps an optional logo, and can replace it later", () => {
    const logo = createImageRecord(db, { localUri: "file:///save-more.png" });
    const store = createStore(db, { name: "Save More", logoImageId: logo.id });
    expect(store.logoImageId).toBe(logo.id);

    const plain = createStore(db, { name: "Puregold" });
    expect(plain.logoImageId).toBeNull();

    const nextLogo = createImageRecord(db, { localUri: "file:///save-more-2.png" });
    const relogoed = updateStore(db, store.id, { logoImageId: nextLogo.id });
    expect(relogoed?.logoImageId).toBe(nextLogo.id);
    expect(listStores(db).map((row) => row.name)).toEqual(["Puregold", "Save More"]);
  });
});
