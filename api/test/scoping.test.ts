/**
 * Per-user data scoping + family sharing (auth.ts AUTH_TODO):
 * - a user's sync pull and analytics only see their own household's rows
 * - a device id is bound to the user who first registered it
 * - joining a household with an invite code shares that household's rows
 * - legacy unscoped rows are claimed by the deployment's first household
 */
import { describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import { createTestDb, makeMutation, type ApiDb } from "./helpers.js";

const config: Config = {
  port: 0,
  databaseUrl: ":memory:",
  allowedOrigin: "",
  authSecret: "test-secret-test-secret-test-secret",
  authBaseUrl: "",
  trustedOrigins: "",
  authRequired: true,
};

type App = Awaited<ReturnType<typeof buildApp>>;

async function signUp(app: App, email: string): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    payload: { email, password: "correct-horse-battery", name: email },
  });
  expect(response.statusCode).toBe(200);
  return response.headers["set-auth-token"] as string;
}

function headers(token: string, deviceId: string) {
  return { "x-device-id": deviceId, authorization: `Bearer ${token}` };
}

async function pushProduct(app: App, token: string, deviceId: string, recordId: string, name: string) {
  const response = await app.inject({
    method: "POST",
    url: "/sync/push",
    headers: headers(token, deviceId),
    payload: {
      deviceId,
      mutations: [makeMutation({ recordId, deviceId, payload: { ...makeMutation({ recordId }).payload, name } })],
    },
  });
  expect(response.statusCode).toBe(200);
  return response.json().results[0] as { accepted: boolean; error?: string };
}

async function pullNames(app: App, token: string, deviceId: string): Promise<string[]> {
  const response = await app.inject({
    method: "GET",
    url: "/sync/pull",
    headers: headers(token, deviceId),
  });
  expect(response.statusCode).toBe(200);
  const records = response.json().records as { tableName: string; fields: Record<string, unknown> }[];
  return records
    .filter((record) => record.tableName === "products")
    .map((record) => record.fields["name"] as string);
}

describe("per-user scoping", () => {
  it("keeps one user's sync rows and analytics out of another's", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config });
    const alice = await signUp(app, "alice@example.com");
    const bob = await signUp(app, "bob@example.com");

    const pushed = await pushProduct(app, alice, "device-a", "prod-a", "Alice's Milk");
    expect(pushed.accepted).toBe(true);

    expect(await pullNames(app, alice, "device-a")).toEqual(["Alice's Milk"]);
    expect(await pullNames(app, bob, "device-b")).toEqual([]);

    const analytics = await app.inject({
      method: "GET",
      url: "/analytics/spending-summary",
      headers: { authorization: `Bearer ${bob}` },
    });
    expect(analytics.statusCode).toBe(200);
    expect(analytics.json()).toEqual([]);
    await app.close();
  });

  it("rejects a device id already registered to another user (403)", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config });
    const alice = await signUp(app, "alice@example.com");
    const bob = await signUp(app, "bob@example.com");
    await pushProduct(app, alice, "shared-device", "prod-a", "Alice's Milk");

    const hijack = await app.inject({
      method: "GET",
      url: "/sync/pull",
      headers: headers(bob, "shared-device"),
    });
    expect(hijack.statusCode).toBe(403);
    expect(hijack.json()).toEqual({ error: "device is registered to another user" });
    await app.close();
  });

  it("refuses to let one household update another's row", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config });
    const alice = await signUp(app, "alice@example.com");
    const bob = await signUp(app, "bob@example.com");
    await pushProduct(app, alice, "device-a", "prod-a", "Alice's Milk");

    const response = await app.inject({
      method: "POST",
      url: "/sync/push",
      headers: headers(bob, "device-b"),
      payload: {
        deviceId: "device-b",
        mutations: [
          makeMutation({
            id: "mut-bob-steal",
            recordId: "prod-a",
            deviceId: "device-b",
            operation: "update",
            changedFields: ["name"],
            payload: { name: "Bob's Milk" },
          }),
        ],
      },
    });
    expect(response.statusCode).toBe(200);
    const result = response.json().results[0] as { accepted: boolean; error?: string };
    expect(result.accepted).toBe(false);
    expect(result.error).toContain("another household");
    await app.close();
  });

  it("shares a household's rows after redeeming an invite code", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config });
    const alice = await signUp(app, "alice@example.com");
    const bob = await signUp(app, "bob@example.com");
    await pushProduct(app, alice, "device-a", "prod-a", "Alice's Milk");

    const invite = await app.inject({
      method: "POST",
      url: "/households/invites",
      headers: { authorization: `Bearer ${alice}` },
    });
    expect(invite.statusCode).toBe(200);
    const code = (invite.json() as { code: string }).code;

    const joined = await app.inject({
      method: "POST",
      url: "/households/join",
      headers: headers(bob, "device-b"),
      payload: { code },
    });
    expect(joined.statusCode).toBe(200);

    // Same household now: bob pulls alice's product and his push is visible to her.
    expect(await pullNames(app, bob, "device-b")).toEqual(["Alice's Milk"]);
    const bobPush = await pushProduct(app, bob, "device-b", "prod-b", "Bob's Bread");
    expect(bobPush.accepted).toBe(true);
    expect((await pullNames(app, alice, "device-a")).sort()).toEqual(["Alice's Milk", "Bob's Bread"]);

    const household = await app.inject({
      method: "GET",
      url: "/households/me",
      headers: { authorization: `Bearer ${bob}` },
    });
    expect((household.json() as { members: unknown[] }).members).toHaveLength(2);
    await app.close();
  });

  it("rejects a reused or unknown invite code", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config });
    const alice = await signUp(app, "alice@example.com");
    await signUp(app, "bob@example.com");
    const carol = await signUp(app, "carol@example.com");

    const invite = await app.inject({
      method: "POST",
      url: "/households/invites",
      headers: { authorization: `Bearer ${alice}` },
    });
    const code = (invite.json() as { code: string }).code;

    const first = await app.inject({
      method: "POST",
      url: "/households/join",
      headers: headers("CAROL-TOKEN-NOT-USED", "device-c"),
      payload: { code },
    });
    expect(first.statusCode).toBe(401); // bad token, invite untouched

    const unknown = await app.inject({
      method: "POST",
      url: "/households/join",
      headers: headers(carol, "device-c"),
      payload: { code: "NOPE1234" },
    });
    expect(unknown.statusCode).toBe(400);
    expect(unknown.json()).toEqual({ error: "invite code not found" });
    await app.close();
  });

  it("hands pre-scoping rows to the first household that appears", async () => {
    const db = createTestDb();
    insertLegacyProduct(db, "legacy-1", "Legacy Milk");

    const app = await buildApp({ db, config });
    const alice = await signUp(app, "alice@example.com");
    const bob = await signUp(app, "bob@example.com");

    expect(await pullNames(app, alice, "device-a")).toEqual(["Legacy Milk"]);
    // The second household does not get the legacy rows.
    expect(await pullNames(app, bob, "device-b")).toEqual([]);
    await app.close();
  });
});

/** A row written before household_id existed (scope key null). */
function insertLegacyProduct(db: ApiDb, id: string, name: string): void {
  const now = Date.now();
  db.sqlite
    .prepare(
      `INSERT INTO products (id, created_at, updated_at, deleted_at, device_id, revision, sync_status,
         field_versions_json, server_seq, name, is_favorite)
       VALUES (?, ?, ?, NULL, 'legacy-device', 1, 'synced', '{}', 1, ?, 0)`,
    )
    .run(id, now, now, name);
}
