/**
 * Auth behavior: device-identity-only mode (AUTH_REQUIRED=false) and the
 * default session-guarded mode, exercised end-to-end against a real Better
 * Auth instance on in-memory SQLite — sign-up through /api/auth/*, then the
 * session token on sync and analytics routes. Route-level coverage of the
 * open mode lives in sync.test.ts and analytics.test.ts.
 */
import { describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import { createTestDb } from "./helpers.js";

const baseConfig: Config = {
  port: 0,
  databaseUrl: ":memory:",
  allowedOrigin: "",
  authSecret: "test-secret-test-secret-test-secret",
  authBaseUrl: "",
  trustedOrigins: "",
  authRequired: true,
};

const CREDENTIALS = { email: "shopper@example.com", password: "correct-horse-battery", name: "Shopper" };

/** Signs up through the mounted Better Auth handler and returns the bearer token. */
async function signUp(app: Awaited<ReturnType<typeof buildApp>>): Promise<string> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/sign-up/email",
    payload: CREDENTIALS,
  });
  expect(response.statusCode).toBe(200);
  const token = response.headers["set-auth-token"];
  expect(typeof token).toBe("string");
  return token as string;
}

describe("auth: device-identity-only mode (AUTH_REQUIRED=false)", () => {
  it("serves sync routes with only the device header", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config: { ...baseConfig, authRequired: false } });
    const response = await app.inject({ method: "GET", url: "/sync/pull", headers: { "x-device-id": "d1" } });
    expect(response.statusCode).toBe(200);
    await app.close();
  });

  it("keeps analytics open without any identity headers", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config: { ...baseConfig, authRequired: false } });
    const response = await app.inject({ method: "GET", url: "/analytics/spending-summary" });
    expect(response.statusCode).toBe(200);
    await app.close();
  });
});

describe("auth: session mode (default)", () => {
  it("rejects sync routes without a session (401)", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config: baseConfig });
    const response = await app.inject({ method: "GET", url: "/sync/pull", headers: { "x-device-id": "d1" } });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
    await app.close();
  });

  it("rejects analytics routes without a session (401)", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config: baseConfig });
    const response = await app.inject({ method: "GET", url: "/analytics/spending-summary" });
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: "unauthorized" });
    await app.close();
  });

  it("rejects an invalid bearer token (401)", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config: baseConfig });
    const response = await app.inject({
      method: "GET",
      url: "/sync/pull",
      headers: { "x-device-id": "d1", authorization: "Bearer not-a-session" },
    });
    expect(response.statusCode).toBe(401);
    await app.close();
  });

  it("accepts a session token on sync and analytics routes", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config: baseConfig });
    const token = await signUp(app);
    const headers = { "x-device-id": "d1", authorization: `Bearer ${token}` };

    const sync = await app.inject({ method: "GET", url: "/sync/pull", headers });
    expect(sync.statusCode).toBe(200);
    const analytics = await app.inject({ method: "GET", url: "/analytics/spending-summary", headers });
    expect(analytics.statusCode).toBe(200);
    await app.close();
  });

  it("accepts the session cookie the Expo client stores", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config: baseConfig });
    const response = await app.inject({
      method: "POST",
      url: "/api/auth/sign-up/email",
      payload: CREDENTIALS,
    });
    const setCookie = response.headers["set-cookie"];
    const cookie = (Array.isArray(setCookie) ? setCookie : [setCookie])
      .map((entry) => String(entry).split(";")[0])
      .join("; ");

    const sync = await app.inject({
      method: "GET",
      url: "/sync/pull",
      headers: { "x-device-id": "d1", cookie },
    });
    expect(sync.statusCode).toBe(200);
    await app.close();
  });

  it("signs in an existing account and rejects a wrong password", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config: baseConfig });
    await signUp(app);

    const ok = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      payload: { email: CREDENTIALS.email, password: CREDENTIALS.password },
    });
    expect(ok.statusCode).toBe(200);

    const bad = await app.inject({
      method: "POST",
      url: "/api/auth/sign-in/email",
      payload: { email: CREDENTIALS.email, password: "wrong-password" },
    });
    expect(bad.statusCode).toBe(401);
    await app.close();
  });

  it("keeps /health open without a session", async () => {
    const db = createTestDb();
    const app = await buildApp({ db, config: baseConfig });
    const response = await app.inject({ method: "GET", url: "/health" });
    expect(response.statusCode).toBe(200);
    await app.close();
  });
});
