import { isNull } from "drizzle-orm";
import * as schema from "./schema";
import type { Db } from "./types";

/**
 * Offline backup: everything the phone knows, as one JSON file the user can
 * keep or send somewhere. Sync is optional in this app, so this file is the
 * only way history leaves the device.
 *
 * Photos are referenced by their local file names only — the image files stay
 * in the app's images directory and are not bundled into the JSON.
 */

export const BACKUP_FORMAT = "yaga-backup";
export const BACKUP_VERSION = 1;

export interface BackupFile {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  /** Live rows per table, camelCase keys as the schema names them. */
  tables: Record<string, Record<string, unknown>[]>;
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
  };
}

export function serializeBackup(backup: BackupFile): string {
  return JSON.stringify(backup, null, 2);
}

/** `yaga-backup-2026-12-27.json` — date only, so a same-day export overwrites. */
export function backupFileName(now: Date = new Date()): string {
  const day = now.toISOString().slice(0, 10);
  return `yaga-backup-${day}.json`;
}
