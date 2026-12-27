import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

import { backupFileName, buildBackup, serializeBackup } from "./backup";
import type { Db } from "./types";

/**
 * File-system half of the offline backup: write the JSON into the app's cache
 * directory and hand it to the system share sheet so it can leave the phone
 * (Files app, Drive, email to yourself). Cache on purpose — the share sheet
 * copies the file where the user wants it, and the stale copy is disposable.
 */
export interface BackupExport {
  uri: string;
  filename: string;
  bytes: number;
  tables: Record<string, number>;
}

export async function exportBackup(db: Db): Promise<BackupExport> {
  const now = new Date();
  const backup = buildBackup(db, now);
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
  return { uri: file.uri, filename, bytes: text.length, tables };
}
