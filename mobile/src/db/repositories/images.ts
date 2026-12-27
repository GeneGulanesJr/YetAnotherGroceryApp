import { and, eq, isNull } from "drizzle-orm";
import { imageCutouts, images, type ImageRecord } from "../schema";
import { now } from "../context";
import { trackDelete, trackInsert, trackUpdate } from "../outbox";
import type { Db } from "../types";

export interface ImageInput {
  localUri?: string | null;
  thumbnailUri?: string | null;
  mimeType?: string | null;
  width?: number | null;
  height?: number | null;
  fileSize?: number | null;
  sha256?: string | null;
  capturedAt?: Date;
}

/**
 * Persists image metadata after the file pipeline (compress/thumbnail) has
 * written the bytes to disk. Binary data never enters SQLite (spec).
 */
export function createImageRecord(db: Db, input: ImageInput): ImageRecord {
  return trackInsert(db, images, {
    localUri: input.localUri ?? null,
    remoteObjectKey: null,
    thumbnailUri: input.thumbnailUri ?? null,
    mimeType: input.mimeType ?? null,
    width: input.width ?? null,
    height: input.height ?? null,
    fileSize: input.fileSize ?? null,
    sha256: input.sha256 ?? null,
    uploadStatus: "pending",
    capturedAt: input.capturedAt ?? now(),
  });
}

/** Local-only sticker art: written directly, so it never enters the sync outbox. */
export function saveImageCutout(
  db: Db,
  input: { imageId: string; uri: string; width: number; height: number },
): void {
  const row = { ...input, createdAt: now() };
  db.insert(imageCutouts).values(row).onConflictDoUpdate({ target: imageCutouts.imageId, set: row }).run();
}

export function markImageUploaded(
  db: Db,
  id: string,
  remoteObjectKey: string,
): ImageRecord | undefined {
  return trackUpdate(db, images, id, {
    remoteObjectKey,
    uploadStatus: "uploaded",
  });
}

export function getImageRecord(db: Db, id: string): ImageRecord | undefined {
  return db
    .select()
    .from(images)
    .where(and(eq(images.id, id), isNull(images.deletedAt)))
    .get();
}

/**
 * Tombstones an image no longer referenced by a product or store and drops its
 * local cutout row. The files on disk go with it — see `discardImage` in
 * capture/images.ts, which owns the file system side.
 */
export function deleteImageRecord(db: Db, id: string): boolean {
  db.delete(imageCutouts).where(eq(imageCutouts.imageId, id)).run();
  return trackDelete(db, images, id);
}
