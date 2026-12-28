import { eq, getTableColumns, isNull } from "drizzle-orm";
import * as schema from "./schema";
import { trackRestoreInsert } from "./outbox";
import type { Db } from "./types";

/**
 * Offline backup: everything the phone knows, as one JSON file the user can
 * keep or send somewhere. Sync is optional in this app, so this file is the
 * only way history leaves the device.
 *
 * Photos travel with the file: version 2 embeds each live image's full file and
 * thumbnail as base64 under `files` (keyed by image id) so a restore on another
 * phone — or after a reinstall, where sandbox paths change — still shows them.
 * `buildBackup`/`importBackup` stay pure DB code; the file bytes are read and
 * written by `backup-file.ts`.
 *
 * Restore is an additive merge: rows whose id is already on the device are
 * left alone (never overwritten, never resurrected from a tombstone), and
 * restored rows are queued in the outbox like any other local insert so a
 * signed-in device pushes them to its household. Rows whose referenced parent
 * is missing (e.g. a purchase whose product was deleted after the export) are
 * skipped rather than failing the whole restore.
 */

export const BACKUP_FORMAT = "yaga-backup";
export const BACKUP_VERSION = 2;

/** Base64 bytes of one image's files; either half may be absent. */
export interface BackupImageFiles {
  local?: string;
  thumbnail?: string;
}

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  /** Live rows per table, camelCase keys as the schema names them. */
  tables: Record<string, Record<string, unknown>[]>;
  /** Image file bytes, keyed by image id. Absent in version 1 backups. */
  files: Record<string, BackupImageFiles>;
}

/** Domain tables worth keeping; sync bookkeeping (outbox, cursors) is not. */
const BACKUP_TABLES = {
  categories: schema.categories,
  images: schema.images,
  stores: schema.stores,
  products: schema.products,
  product_barcodes: schema.productBarcodes,
  prices: schema.prices,
  trips: schema.trips,
  receipts: schema.receipts,
  receipt_lines: schema.receiptLines,
  purchases: schema.purchases,
  pantry_items: schema.pantryItems,
  price_alerts: schema.priceAlerts,
  shopping_lists: schema.shoppingLists,
  shopping_list_items: schema.shoppingListItems,
  receipt_aliases: schema.receiptAliases,
} as const;

/** Live (not deleted) rows of every domain table, newest schema shape. */
export function buildBackup(db: Db, now: Date = new Date()): BackupFile {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const [name, table] of Object.entries(BACKUP_TABLES)) {
    const rows = db
      .select()
      .from(table)
      .where(isNull(table.deletedAt))
      .all() as Record<string, unknown>[];
    tables[name] = rows;
  }
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: now.toISOString(),
    tables,
    files: {},
  };
}

export function serializeBackup(backup: BackupFile): string {
  return JSON.stringify(backup, null, 2);
}

/** Validates the file text and keeps only known tables / object rows. */
export function parseBackup(text: string): BackupFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("That file is not valid JSON.");
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("That file is not a YAGA backup.");
  }
  const raw = parsed as Record<string, unknown>;
  if (raw.format !== BACKUP_FORMAT) {
    throw new Error("That file is not a YAGA backup.");
  }
  if (typeof raw.version !== "number" || raw.version > BACKUP_VERSION) {
    throw new Error("That backup was made by a newer version of the app.");
  }
  if (typeof raw.tables !== "object" || raw.tables === null) {
    throw new Error("That backup has no tables.");
  }
  const rawTables = raw.tables as Record<string, unknown>;
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const name of Object.keys(BACKUP_TABLES)) {
    const rows = rawTables[name];
    tables[name] = Array.isArray(rows)
      ? rows.filter(
          (row): row is Record<string, unknown> => typeof row === "object" && row !== null,
        )
      : [];
  }
  const files: Record<string, BackupImageFiles> = {};
  const rawFiles = typeof raw.files === "object" && raw.files !== null ? (raw.files as Record<string, unknown>) : {};
  for (const [imageId, entry] of Object.entries(rawFiles)) {
    if (imageId === "" || typeof entry !== "object" || entry === null) {
      continue;
    }
    const rawEntry = entry as Record<string, unknown>;
    const kept: BackupImageFiles = {};
    if (typeof rawEntry.local === "string" && rawEntry.local !== "") {
      kept.local = rawEntry.local;
    }
    if (typeof rawEntry.thumbnail === "string" && rawEntry.thumbnail !== "") {
      kept.thumbnail = rawEntry.thumbnail;
    }
    if (kept.local !== undefined || kept.thumbnail !== undefined) {
      files[imageId] = kept;
    }
  }
  return {
    format: BACKUP_FORMAT,
    version: raw.version,
    exportedAt: typeof raw.exportedAt === "string" ? raw.exportedAt : "",
    tables,
    files,
  };
}

export interface BackupImportResult {
  /** Per table: rows added and rows left alone (already present or skipped). */
  tables: Record<string, { imported: number; skipped: number }>;
  imported: number;
  skipped: number;
}

/**
 * Merges a backup into the database in one transaction, parents first. See the
 * module comment for the merge policy. Throws only when the transaction itself
 * cannot run; individual bad rows are counted as skipped.
 */
export function importBackup(db: Db, backup: BackupFile): BackupImportResult {
  return db.transaction((tx) => {
    const tables: Record<string, { imported: number; skipped: number }> = {};
    let imported = 0;
    let skipped = 0;

    for (const [name, table] of Object.entries(BACKUP_TABLES)) {
      const columns = getTableColumns(table) as Record<string, { dataType: string }>;
      const idColumn = columns["id"] as never;
      let added = 0;
      let left = 0;

      for (const row of backup.tables[name] ?? []) {
        const id = row["id"];
        if (typeof id !== "string" || id === "") {
          left += 1;
          continue;
        }
        const exists = tx.select({ id: idColumn }).from(table).where(eq(idColumn, id)).get();
        if (exists !== undefined) {
          left += 1;
          continue;
        }
        const values: Record<string, unknown> = { id };
        for (const [key, value] of Object.entries(row)) {
          const column = columns[key];
          // householdId is server-owned: push stamps it for the current scope.
          if (column === undefined || key === "householdId") {
            continue;
          }
          values[key] = column.dataType === "date" ? toDate(value) : value;
        }
        try {
          trackRestoreInsert(tx, table, values as never);
          added += 1;
        } catch {
          // Missing parent (FK) or malformed row: skip it, keep the rest.
          left += 1;
        }
      }

      tables[name] = { imported: added, skipped: left };
      imported += added;
      skipped += left;
    }

    return { tables, imported, skipped };
  });
}

/** Backup JSON carries dates as ISO strings; drizzle wants Date objects. */
function toDate(value: unknown): Date | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value;
  }
  if (typeof value === "number") {
    return new Date(value);
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? null : new Date(parsed);
  }
  return null;
}

/** `yaga-backup-2026-12-27.json` — date only, so a same-day export overwrites. */
export function backupFileName(now: Date = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  return `yaga-backup-${day}.json`;
}
