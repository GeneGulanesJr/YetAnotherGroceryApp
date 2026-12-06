import type { SqlExecutor } from "@/lib/data-source";

/**
 * Data management over the desktop SQLite replica (specs.md "Data
 * Management"): backup/restore as a JSON snapshot, raw data export/import,
 * and the product-merge tool for duplicates.
 *
 * Desktop-only: the replica lives inside the Tauri build; the web build reads
 * the backend API and has nothing local to back up. Table list mirrors the
 * mobile schema (the replica runs the same embedded migrations).
 */

export const DATA_TABLES: readonly string[] = [
  "categories",
  "images",
  "stores",
  "products",
  "product_barcodes",
  "prices",
  "trips",
  "receipts",
  "receipt_lines",
  "receipt_aliases",
  "purchases",
  "shopping_lists",
  "shopping_list_items",
  "sync_conflicts",
];

export interface Snapshot {
  format: "yaga-backup";
  version: 1;
  exportedAt: string;
  tables: Record<string, Record<string, unknown>[]>;
}

/** Reads every managed table into a JSON-serializable snapshot. */
export async function exportSnapshot(executor: SqlExecutor): Promise<Snapshot> {
  const tables: Record<string, Record<string, unknown>[]> = {};
  for (const table of DATA_TABLES) {
    tables[table] = await executor.select<Record<string, unknown>>(`SELECT * FROM ${table}`);
  }
  return {
    format: "yaga-backup",
    version: 1,
    exportedAt: new Date().toISOString(),
    tables,
  };
}

/**
 * Replaces the replica's contents with the snapshot: every managed table is
 * emptied and re-inserted in one transaction. Foreign-key safe — tables are
 * cleared in reverse dependency order and refilled in schema order. Values
 * are inlined as SQLite literals (plugin-sql exec takes no bound params).
 */
export async function importSnapshot(executor: SqlExecutor, snapshot: Snapshot): Promise<number> {
  if (snapshot.format !== "yaga-backup" || snapshot.version !== 1) {
    throw new Error("Not a YAGA backup file (format/version mismatch).");
  }
  const clearOrder = [...DATA_TABLES].reverse();
  await executor.exec("BEGIN");
  try {
    for (const table of clearOrder) {
      await executor.exec(`DELETE FROM ${table}`);
    }
    let inserted = 0;
    for (const table of DATA_TABLES) {
      for (const row of snapshot.tables[table] ?? []) {
        const columns = Object.keys(row);
        if (columns.length === 0) {
          continue;
        }
        const values = columns.map((column) => sqlLiteral(row[column]));
        await executor.exec(
          `INSERT INTO ${table} (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${values.join(", ")})`,
        );
        inserted += 1;
      }
    }
    await executor.exec("COMMIT");
    return inserted;
  } catch (cause) {
    await executor.exec("ROLLBACK");
    throw cause;
  }
}

/** JSON value → SQLite literal; strings are escaped ('' doubles a quote). */
function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) {
    return "NULL";
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "boolean") {
    return value ? "1" : "0";
  }
  return `'${String(value).replace(/'/g, "''")}'`;
}

export async function mergeProducts(
  executor: SqlExecutor,
  keepId: string,
  duplicateId: string,
): Promise<void> {
  if (keepId === duplicateId) {
    throw new Error("Pick two different products.");
  }
  const keep = sqlLiteral(keepId);
  const duplicate = sqlLiteral(duplicateId);
  const now = sqlLiteral(Date.now());
  const statements = [
    `UPDATE OR REPLACE product_barcodes SET product_id = ${keep} WHERE product_id = ${duplicate}`,
    `UPDATE OR REPLACE prices SET product_id = ${keep} WHERE product_id = ${duplicate} AND deleted_at IS NULL`,
    `UPDATE OR REPLACE purchases SET product_id = ${keep} WHERE product_id = ${duplicate}`,
    `UPDATE OR REPLACE receipt_lines SET product_id = ${keep} WHERE product_id = ${duplicate}`,
    `UPDATE OR REPLACE receipt_aliases SET product_id = ${keep} WHERE product_id = ${duplicate}`,
    `UPDATE OR REPLACE shopping_list_items SET product_id = ${keep} WHERE product_id = ${duplicate}`,
    // The duplicate is tombstoned (never hard-deleted): sync removes it everywhere.
    `UPDATE products SET deleted_at = ${now}, updated_at = ${now} WHERE id = ${duplicate}`,
  ];
  await executor.exec("BEGIN");
  try {
    for (const statement of statements) {
      await executor.exec(statement);
    }
    await executor.exec("COMMIT");
  } catch (cause) {
    await executor.exec("ROLLBACK");
    throw cause;
  }
}

/**
 * Display timezone for analytics bucketing: the stored preference
 * (localStorage "yaga.timezone" = IANA name) or the system zone.
 */
export function getTimezoneOffsetMinutes(timeZone?: string): number {
  const zone = timeZone ?? getTimezonePreference();
  const now = new Date();
  const formatter = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" });
  const part = formatter.formatToParts(now).find((piece) => piece.type === "timeZoneName")?.value ?? "GMT";
  const match = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(part);
  if (match === null) {
    return 0;
  }
  const sign = match[1] === "-" ? -1 : 1;
  return sign * (Number(match[2]) * 60 + Number(match[3] ?? 0));
}

export const TIMEZONE_PREFERENCE_KEY = "yaga.timezone";

export function getTimezonePreference(): string {
  if (typeof localStorage === "undefined") {
    return "UTC";
  }
  return localStorage.getItem(TIMEZONE_PREFERENCE_KEY) ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function setTimezonePreference(timeZone: string): void {
  localStorage.setItem(TIMEZONE_PREFERENCE_KEY, timeZone);
}

export const COMMON_TIMEZONES = [
  "UTC",
  "Asia/Manila",
  "Asia/Singapore",
  "Asia/Tokyo",
  "Australia/Sydney",
  "Europe/London",
  "Europe/Berlin",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
] as const;
