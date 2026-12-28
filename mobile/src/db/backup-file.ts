import { eq } from "drizzle-orm";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

import { readImageBase64, writeRestoredImage } from "../capture/images";
import {
  backupFileName,
  buildBackup,
  importBackup,
  parseBackup,
  serializeBackup,
  type BackupFile,
  type BackupImageFiles,
  type BackupImportResult,
} from "./backup";
import { images } from "./schema";
import type { Db } from "./types";

/**
 * File-system half of the offline backup: write the JSON into the app's cache
 * directory and hand it to the system share sheet so it can leave the phone
 * (Files app, Drive, email to yourself). Cache on purpose — the share sheet
 * copies the file where the user wants it, and the stale copy is disposable.
 * Restore picks a file back through the system picker, writes the embedded
 * photos into the images directory, and validates the rest.
 */
export interface BackupExport {
  uri: string;
  filename: string;
  bytes: number;
  tables: Record<string, number>;
  photos: number;
}

export async function exportBackup(db: Db): Promise<BackupExport> {
  const now = new Date();
  const backup = buildBackup(db, now);
  backup.files = await collectImageFiles(backup);
  const text = serializeBackup(backup);
  const filename = backupFileName(now);
  const file = new File(Paths.cache, filename);
  if (file.exists) {
    file.delete();
  }
  file.create({ overwrite: true });
  file.write(text);

  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(file.uri, {
      mimeType: "application/json",
      UTI: "public.json",
      dialogTitle: "Save your YAGA backup",
    });
  }

  const tables: Record<string, number> = {};
  for (const [name, rows] of Object.entries(backup.tables)) {
    tables[name] = rows.length;
  }
  return {
    uri: file.uri,
    filename,
    bytes: text.length,
    tables,
    photos: Object.keys(backup.files).length,
  };
}

/** Reads every live image's full file + thumbnail as base64, keyed by image id. */
async function collectImageFiles(backup: BackupFile): Promise<Record<string, BackupImageFiles>> {
  const files: Record<string, BackupImageFiles> = {};
  for (const row of backup.tables.images ?? []) {
    const id = row.id;
    if (typeof id !== "string" || id === "") {
      continue;
    }
    const [local, thumbnail] = await Promise.all([
      readImageBase64(typeof row.localUri === "string" ? row.localUri : null),
      readImageBase64(typeof row.thumbnailUri === "string" ? row.thumbnailUri : null),
    ]);
    const entry: BackupImageFiles = {};
    if (local !== null) {
      entry.local = local;
    }
    if (thumbnail !== null) {
      entry.thumbnail = thumbnail;
    }
    if (entry.local !== undefined || entry.thumbnail !== undefined) {
      files[id] = entry;
    }
  }
  return files;
}

/** Opens the system picker and parses the chosen backup; null when canceled. */
export async function pickBackupFile(): Promise<BackupFile | null> {
  const picked = await File.pickFileAsync({
    mimeTypes: ["application/json", "text/plain"],
  });
  if (picked.canceled) {
    return null;
  }
  return parseBackup(await picked.result.text());
}

/**
 * Restores a backup including its embedded photos: images not already on this
 * device are written back into the images directory and their rows repointed
 * at the new file paths before the additive row merge runs.
 */
export async function restoreBackup(
  db: Db,
  backup: BackupFile,
): Promise<BackupImportResult & { photos: number }> {
  let photos = 0;
  for (const [imageId, files] of Object.entries(backup.files)) {
    const row = (backup.tables.images ?? []).find((candidate) => candidate.id === imageId);
    if (row === undefined) {
      continue;
    }
    const exists = db.select({ id: images.id }).from(images).where(eq(images.id, imageId)).get();
    if (exists !== undefined) {
      // Existing local row wins; do not leave duplicate files behind.
      continue;
    }
    if (typeof files.local === "string" && files.local !== "") {
      const uri = await writeRestoredImage(`${imageId}.jpg`, files.local);
      if (uri !== null) {
        row.localUri = uri;
        photos += 1;
      }
    }
    if (typeof files.thumbnail === "string" && files.thumbnail !== "") {
      const uri = await writeRestoredImage(`${imageId}-thumb.jpg`, files.thumbnail);
      if (uri !== null) {
        row.thumbnailUri = uri;
      }
    }
  }
  const result = importBackup(db, backup);
  return { ...result, photos };
}
