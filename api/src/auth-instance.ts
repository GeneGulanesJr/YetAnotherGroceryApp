/**
 * Better Auth instance (spec: the backend owns authentication).
 *
 * Email + password accounts over the same SQLite database as the sync
 * schema, plus two plugins the clients need:
 * - `expo()` — deep-link/trusted-origin handling for the Expo client.
 * - `bearer()` — accepts `Authorization: Bearer <session token>`, which is
 *   what the web/desktop build and the mobile sync transport send.
 */
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { expo } from "@better-auth/expo";
import { bearer } from "better-auth/plugins";

import type { Config } from "./config.js";
import type { ApiDb } from "./db/client.js";
import * as authSchema from "./db/auth-schema.js";

export type Auth = ReturnType<typeof createAuth>;

export function createAuth(db: ApiDb, config: Config) {
  return betterAuth({
    database: drizzleAdapter(db.drizzle, { provider: "sqlite", schema: authSchema }),
    secret: config.authSecret === "" ? undefined : config.authSecret,
    baseURL: config.authBaseUrl === "" ? undefined : config.authBaseUrl,
    trustedOrigins: [
      ...(config.allowedOrigin === "" ? [] : [config.allowedOrigin]),
      ...config.trustedOrigins
        .split(",")
        .map((origin) => origin.trim())
        .filter((origin) => origin !== ""),
    ],
    emailAndPassword: { enabled: true },
    plugins: [expo(), bearer()],
  });
}
