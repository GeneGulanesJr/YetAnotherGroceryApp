/** Environment-driven configuration (see .env.example). */
export interface Config {
  port: number;
  databaseUrl: string;
  /** CORS allow-origin value; empty string allows all origins (development). */
  allowedOrigin: string;
  /** Better Auth signing secret; empty falls back to Better Auth's dev default. */
  authSecret: string;
  /** Public base URL of this API, used by Better Auth for cookies and links. */
  authBaseUrl: string;
  /** Extra Better Auth trusted origins, comma-separated (e.g. the app scheme). */
  trustedOrigins: string;
  /** False = device-identity-only mode (local dev, tests). */
  authRequired: boolean;
}

function intEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: intEnv("PORT", 8787),
    databaseUrl: env.DATABASE_URL ?? "file:local.db",
    allowedOrigin: env.ALLOWED_ORIGIN ?? "",
    authSecret: env.BETTER_AUTH_SECRET ?? "",
    authBaseUrl: env.BETTER_AUTH_URL ?? "",
    trustedOrigins: env.TRUSTED_ORIGINS ?? "",
    authRequired: (env.AUTH_REQUIRED ?? "true") !== "false",
  };
}
