"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  DesktopSqliteDataSource,
  getApiBaseUrl,
  isTauriRuntime,
  type SqlExecutor,
} from "@/lib/data-source";
import {
  COMMON_TIMEZONES,
  exportSnapshot,
  getTimezonePreference,
  importSnapshot,
  mergeProducts,
  setTimezonePreference,
} from "@/lib/data-management";
import { pullOnce, type PullResult } from "@/sync/engine";
import { createFetchTransport } from "@/sync/transport";

/**
 * Settings shell (desktop wrapper spec). The synchronization panel drives the
 * desktop SQLite replica's pull engine through the shared fetch transport;
 * the replica itself only exists inside the Tauri runtime, so the web build
 * reports why a local sync is unavailable instead of failing.
 */

async function pullIntoReplica(): Promise<PullResult> {
  const transport = createFetchTransport();
  if (transport === null) {
    return { status: "unconfigured", pulled: 0, conflicts: 0 };
  }
  if (!isTauriRuntime()) {
    return {
      status: "error",
      pulled: 0,
      conflicts: 0,
      error:
        "the offline replica lives inside the desktop app — run the Tauri build to sync locally",
    };
  }
  const { default: Database } = await import("@tauri-apps/plugin-sql");
  const db = await Database.load("sqlite:yaga.db");
  const executor: SqlExecutor = {
    select: (sql, params) => db.select(sql, params),
    exec: (sql) => db.execute(sql).then(() => undefined),
  };
  // Ensure the replica schema (sync tables included) exists before pulling.
  await new DesktopSqliteDataSource(executor).initialize();
  return pullOnce(executor, transport);
}

function resultText(result: PullResult): string {
  switch (result.status) {
    case "unconfigured":
      return "No backend configured — set NEXT_PUBLIC_API_BASE_URL to enable synchronization.";
    case "ok":
      return `Pulled ${result.pulled} ${result.pulled === 1 ? "record" : "records"}; ${
        result.conflicts
      } field ${result.conflicts === 1 ? "conflict" : "conflicts"} audited.`;
    case "error":
      return `Sync failed: ${result.error ?? "unknown error"}`;
  }
}

export default function SettingsPage() {
  const router = useRouter();
  const baseUrl = getApiBaseUrl();
  const [syncing, setSyncing] = useState(false);
  const [result, setResult] = useState<PullResult | null>(null);
  const [timezone, setTimezoneState] = useState(() => getTimezonePreference());
  const [dataStatus, setDataStatus] = useState<string | null>(null);
  const restoreInput = useRef<HTMLInputElement>(null);

  async function handleSyncNow(): Promise<void> {
    setSyncing(true);
    try {
      setResult(await pullIntoReplica());
    } catch (cause) {
      setResult({
        status: "error",
        pulled: 0,
        conflicts: 0,
        error: cause instanceof Error ? cause.message : "sync failed",
      });
    } finally {
      setSyncing(false);
    }
  }

  async function withReplica<T>(action: (executor: SqlExecutor) => Promise<T>, success: (value: T) => string): Promise<void> {
    if (!isTauriRuntime()) {
      setDataStatus("The offline replica lives inside the desktop app — run the Tauri build to manage local data.");
      return;
    }
    try {
      const { default: Database } = await import("@tauri-apps/plugin-sql");
      const db = await Database.load("sqlite:yaga.db");
      const executor: SqlExecutor = {
        select: (sql, params) => db.select(sql, params),
        exec: (sql) => db.execute(sql).then(() => undefined),
      };
      await new DesktopSqliteDataSource(executor).initialize();
      setDataStatus(success(await action(executor)));
      router.refresh();
    } catch (cause) {
      setDataStatus(cause instanceof Error ? cause.message : "Operation failed.");
    }
  }

  async function handleRestore(file: File): Promise<void> {
    try {
      const snapshot = JSON.parse(await file.text());
      await withReplica(
        (executor) => importSnapshot(executor, snapshot),
        (count) => `Restored ${count} rows from backup.`,
      );
    } catch (cause) {
      setDataStatus(cause instanceof Error ? cause.message : "Could not read that backup file.");
    }
  }

  function changeTimezone(next: string): void {
    setTimezonePreference(next);
    setTimezoneState(next);
    router.refresh();
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-xl font-bold tracking-tight">Settings</h2>
        <p className="text-sm text-muted-foreground">
          Account, synchronization, currency, timezone, and data-management preferences.
        </p>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Synchronization</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm text-muted-foreground">
          <p>
            Backend:{" "}
            {baseUrl === null ? (
              <span>not configured</span>
            ) : (
              <span className="text-foreground">{baseUrl}</span>
            )}
          </p>
          <p>
            The desktop app keeps a local SQLite replica in sync through delta
            pulls with field-level last-write-wins conflict resolution; the web
            build reads backend data directly.
          </p>
          <div className="flex items-center gap-3">
            <Button onClick={handleSyncNow} disabled={syncing || baseUrl === null}>
              {syncing ? "Syncing…" : "Sync now"}
            </Button>
            {result !== null && (
              <p
                role="status"
                aria-live="polite"
                className={result.status === "error" ? "text-destructive" : undefined}
              >
                {resultText(result)}
              </p>
            )}
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Preferences</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm text-muted-foreground">
          <div className="flex items-center gap-3">
            <label htmlFor="timezone" className="shrink-0">
              Timezone for day and month buckets
            </label>
            <select
              id="timezone"
              value={timezone}
              onChange={(event) => changeTimezone(event.target.value)}
              className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            >
              {COMMON_TIMEZONES.map((zone) => (
                <option key={zone} value={zone}>
                  {zone}
                </option>
              ))}
            </select>
          </div>
          <p>Account and currency preferences live on the mobile app; analytics use the timezone above.</p>
        </CardContent>
      </Card>

      <DataManagementCard
        status={dataStatus}
        onStatus={setDataStatus}
        onExport={async () => {
          await withReplica(async (executor) => {
            const snapshot = await exportSnapshot(executor);
            const blob = new Blob([JSON.stringify(snapshot, null, 1)], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement("a");
            anchor.href = url;
            anchor.download = `yaga-backup-${new Date().toISOString().slice(0, 10)}.json`;
            anchor.click();
            URL.revokeObjectURL(url);
            return "Backup downloaded.";
          }, (message) => message);
        }}
        onRestoreClick={() => restoreInput.current?.click()}
        onRestoreFile={(file) => void handleRestore(file)}
        restoreRef={restoreInput}
      />

      <MergeProductsCard onStatus={setDataStatus} withReplica={withReplica} />
    </div>
  );
}

function DataManagementCard({
  status,
  onStatus,
  onExport,
  onRestoreClick,
  onRestoreFile,
  restoreRef,
}: {
  status: string | null;
  onStatus: (status: string | null) => void;
  onExport: () => Promise<void>;
  onRestoreClick: () => void;
  onRestoreFile: (file: File) => void;
  restoreRef: React.Ref<HTMLInputElement>;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Backup &amp; restore</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm text-muted-foreground">
        <p>
          Back up the desktop replica to a JSON file, restore from a previous
          backup, or merge duplicate products. These run against the local
          replica inside the desktop app.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => void onExport()}>Download backup</Button>
          <Button variant="outline" onClick={onRestoreClick}>
            Restore from backup…
          </Button>
          <input
            ref={restoreRef}
            type="file"
            accept="application/json,.json"
            className="hidden"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file !== undefined) {
                onRestoreFile(file);
                event.target.value = "";
              }
            }}
          />
          {status !== null ? (
            <p role="status" aria-live="polite" className="max-w-sm text-xs">
              {status}
            </p>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}

function MergeProductsCard({
  onStatus,
  withReplica,
}: {
  onStatus: (status: string | null) => void;
  withReplica: <T>(action: (executor: SqlExecutor) => Promise<T>, success: (value: T) => string) => Promise<void>;
}) {
  const [keepId, setKeepId] = useState("");
  const [duplicateId, setDuplicateId] = useState("");

  return (
    <Card>
      <CardHeader>
        <CardTitle>Product merge tool</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm text-muted-foreground">
        <p>
          Merge a duplicate product into the one you keep: its prices,
          purchases, barcodes and receipts are repointed, and the duplicate is
          tombstoned so every device removes it on the next sync.
        </p>
        <div className="grid gap-3 md:grid-cols-2">
          <label className="block">
            <span className="mb-1 block">Keep (product ID)</span>
            <input
              value={keepId}
              onChange={(event) => setKeepId(event.target.value)}
              placeholder="e.g. from the search page"
              className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block">
            <span className="mb-1 block">Remove (duplicate product ID)</span>
            <input
              value={duplicateId}
              onChange={(event) => setDuplicateId(event.target.value)}
              placeholder="e.g. from the search page"
              className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm"
            />
          </label>
        </div>
        <Button
          disabled={keepId.trim() === "" || duplicateId.trim() === ""}
          onClick={() => {
            void withReplica(
              (executor) => mergeProducts(executor, keepId.trim(), duplicateId.trim()).then(() => "Products merged."),
              (message) => message,
            );
            onStatus(null);
          }}
        >
          Merge products
        </Button>
      </CardContent>
    </Card>
  );
}
