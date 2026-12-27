import { createImageRecord, deleteImageRecord, getImageRecord, saveImageCutout } from "../repositories/images";
import { createTestDb } from "../test-helpers";
import type { Db } from "../types";

describe("images repository", () => {
  let db: Db;

  beforeEach(() => {
    db = createTestDb();
  });

  it("drops an image record and its cutout row when nothing references it", () => {
    const record = createImageRecord(db, {
      localUri: "file:///images/a.jpg",
      thumbnailUri: "file:///images/a-thumb.jpg",
    });
    saveImageCutout(db, { imageId: record.id, uri: "file:///images/a-cutout.png", width: 10, height: 10 });
    expect(getImageRecord(db, record.id)).toBeDefined();

    expect(deleteImageRecord(db, record.id)).toBe(true);
    expect(getImageRecord(db, record.id)).toBeUndefined();
    // Deleting twice is a no-op on the tombstone.
    expect(deleteImageRecord(db, record.id)).toBe(false);
  });
});
