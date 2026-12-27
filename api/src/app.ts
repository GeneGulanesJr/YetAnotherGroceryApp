/**
 * Fastify application factory: health, sync (device-header guarded), and
 * analytics routes. Kept as a factory so tests drive it with in-memory
 * SQLite through fastify.inject and server.ts stays a thin bootstrap.
 */
import cors from "@fastify/cors";
import fastify, { type FastifyInstance } from "fastify";
import { toNodeHandler } from "better-auth/node";

import { createAuthPreHandler, createSessionPreHandler } from "./auth.js";
import { createAuth, type Auth } from "./auth-instance.js";import {
  getSpendingByCategory,
  getSpendingByStore,
  getPriceWatch,
  getSpendingSeries,
  getSpendingSummary,
  searchProducts,
  getProductAnalytics,
  getStoreAnalytics,
  getCategoryAnalytics,
  getShoppingBehavior,
  getPriceIntelligence,
  getReceiptAnalytics,
  getSavingsSummary,
  type AnalyticsFilters,
  type Granularity,
  type SearchFilters,
} from "./analytics/queries.js";
import {
  getPantry,
  getPriceAlerts,
  getRecommendations,
  getSpendingForecast,
} from "./analytics/insights.js";
import { loadConfig, type Config } from "./config.js";
import type { ApiDb } from "./db/client.js";
import { applyPushBatch, BatchValidationError } from "./sync/apply.js";
import { decodeCursor } from "./sync/cursor.js";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, pullDelta } from "./sync/pull.js";
import {
  createInvite,
  DeviceOwnershipError,
  getHousehold,
  householdOfUser,
  InviteError,
  redeemInvite,
  removeMember,
  resolveHousehold,
} from "./scope.js";

export interface AppOptions {
  db: ApiDb;
  config: Config;
  /** Auth instance override (test seam); defaults to a Better Auth instance on `db`. */
  auth?: Auth;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { db, config } = options;
  const app = fastify({ logger: false });

  await app.register(cors, {
    origin: config.allowedOrigin === "" ? true : config.allowedOrigin,
  });

  app.get("/health", async () => ({ status: "ok", time: Date.now() }));

  // Better Auth owns /api/auth/*; protected routes resolve sessions through
  // the same instance (see auth.ts). AUTH_REQUIRED=false keeps the legacy
  // device-identity-only mode for local development and tests.
  const auth = options.auth ?? createAuth(db, config);
  const guard = { auth, required: config.authRequired };
  const syncAuth = createAuthPreHandler(guard);
  const analyticsAuth = createSessionPreHandler(guard);

  /**
   * Data scope for this request: the household the session user + device
   * belong to, or null when auth is off (local dev / unscoped tests). Throws
   * DeviceOwnershipError when a device is registered to someone else.
   */
  const resolveScope = (request: { userId?: string; deviceId?: string }): string | null => {
    if (!config.authRequired || request.userId === undefined) {
      return null;
    }
    return resolveHousehold(db, request.userId, request.deviceId ?? "");
  };

  const authHandler = toNodeHandler(auth);
  // Encapsulated so the no-op body parser only applies to auth routes:
  // Better Auth reads the raw request stream itself.
  await app.register(
    async function authRoutes(scope) {
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser("*", (_request, _payload, done) => done(null));
      scope.all("/*", async (request, reply) => {
        reply.hijack();
        await authHandler(request.raw, reply.raw);
      });
    },
    { prefix: "/api/auth" },
  );

  // Sync routes: device identity + session (when AUTH_REQUIRED).
  await app.register(
    async function syncRoutes(sync) {
      sync.addHook("preHandler", syncAuth);

      sync.post("/push", async (request, reply) => {
        const body = request.body as { deviceId?: unknown; mutations?: unknown } | null;
        if (typeof body !== "object" || body === null || typeof body.deviceId !== "string") {
          return reply.code(400).send({ error: "body must be PushBatchRequest with a deviceId" });
        }
        if (body.deviceId !== request.deviceId) {
          return reply.code(403).send({ error: "body deviceId does not match X-Device-Id header" });
        }
        let scope: string | null;
        try {
          scope = resolveScope(request);
        } catch (cause) {
          if (cause instanceof DeviceOwnershipError) {
            return reply.code(403).send({ error: cause.message });
          }
          throw cause;
        }
        try {
          const { results, cursor } = applyPushBatch(db, request.deviceId, body.mutations, scope);
          return { results, cursor };
        } catch (cause) {
          if (cause instanceof BatchValidationError) {
            return reply.code(400).send({ error: cause.message });
          }
          throw cause;
        }
      });

      sync.get("/pull", async (request, reply) => {
        const query = request.query as { cursor?: string; limit?: string };
        const afterSeq = decodeCursor(query.cursor);
        if (afterSeq === null) {
          return reply.code(400).send({ error: "invalid cursor" });
        }
        const limit = parseLimit(query.limit);
        if (limit === null) {
          return reply.code(400).send({ error: "limit must be an integer between 1 and 500" });
        }
        let scope: string | null;
        try {
          scope = resolveScope(request);
        } catch (cause) {
          if (cause instanceof DeviceOwnershipError) {
            return reply.code(403).send({ error: cause.message });
          }
          throw cause;
        }
        return pullDelta(db, afterSeq, limit, scope);
      });
    },
    { prefix: "/sync" },
  );

  // Households (family sharing): the caller's own household, invite codes and
  // redemption. Session-guarded like analytics; invite codes are the only way
  // to join someone else's data.
  await app.register(
    async function householdRoutes(households) {
      households.addHook("preHandler", analyticsAuth);

      const requireHousehold = (
        request: { userId?: string },
        reply: { code: (status: number) => { send: (body: unknown) => unknown } },
      ): string | null => {
        const householdId = request.userId === undefined ? null : householdOfUser(db, request.userId);
        if (householdId === null) {
          void reply.code(403).send({ error: "no household yet — sync once to create one" });
          return null;
        }
        return householdId;
      };

      households.get("/me", async (request, reply) => {
        const householdId = requireHousehold(request, reply);
        if (householdId === null) {
          return reply;
        }
        return getHousehold(db, householdId);
      });

      households.post("/invites", async (request, reply) => {
        const householdId = requireHousehold(request, reply);
        if (householdId === null) {
          return reply;
        }
        return createInvite(db, householdId, request.userId ?? "");
      });

      households.post("/join", async (request, reply) => {
        const body = request.body as { code?: unknown } | null;
        if (typeof body?.code !== "string" || body.code.trim() === "") {
          return reply.code(400).send({ error: "code is required" });
        }
        if (request.userId === undefined) {
          return reply.code(401).send({ error: "unauthorized" });
        }
        try {
          return { householdId: redeemInvite(db, body.code, request.userId) };
        } catch (cause) {
          if (cause instanceof InviteError) {
            return reply.code(400).send({ error: cause.message });
          }
          throw cause;
        }
      });

      households.delete("/members/:userId", async (request, reply) => {
        const householdId = requireHousehold(request, reply);
        if (householdId === null) {
          return reply;
        }
        const household = getHousehold(db, householdId);
        if (household?.ownerUserId !== request.userId) {
          return reply.code(403).send({ error: "only the household owner can remove members" });
        }
        const target = (request.params as { userId: string }).userId;
        if (target === request.userId) {
          return reply.code(400).send({ error: "the owner cannot remove themselves" });
        }
        return { removed: removeMember(db, householdId, target) };
      });
    },
    { prefix: "/households" },
  );

  // Analytics routes: read-only aggregations, session-guarded (auth.ts).
  await app.register(
    async function analyticsRoutes(analytics) {
      analytics.addHook("preHandler", analyticsAuth);
      // Scope every aggregation to the caller's household. "" (no household
      // yet) matches no rows — never the unscoped global read.
      analytics.addHook("preHandler", async (request) => {
        if (config.authRequired && request.userId !== undefined) {
          request.householdId = householdOfUser(db, request.userId) ?? "";
        }
      });

      const parseFilters = (query: Record<string, unknown>, householdId?: string): AnalyticsFilters | string => {
        const filters: AnalyticsFilters = {};
        if (householdId !== undefined) {
          filters.householdId = householdId;
        }
        if (query["rangeDays"] !== undefined) {
          const value = Number(query["rangeDays"]);
          if (!Number.isInteger(value) || value <= 0) {
            return "rangeDays must be a positive integer";
          }
          filters.rangeDays = value;
        }
        if (query["currency"] !== undefined) {
          const value = query["currency"];
          if (typeof value !== "string" || value.trim() === "") {
            return "currency must be a non-empty string";
          }
          filters.currency = value.trim();
        }
        if (query["tz"] !== undefined) {
          const value = Number(query["tz"]);
          if (!Number.isFinite(value)) {
            return "tz must be a number of minutes";
          }
          filters.tzOffsetMinutes = value;
        }
        return filters;
      };

      analytics.get("/spending-summary", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getSpendingSummary(db, filters);
      });

      analytics.get("/spending-series", async (request, reply) => {
        const query = request.query as Record<string, unknown>;
        const granularity = query["granularity"];
        if (granularity !== "day" && granularity !== "week" && granularity !== "month") {
          return reply.code(400).send({ error: "granularity must be one of day, week, month" });
        }
        const filters = parseFilters(query, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getSpendingSeries(db, granularity as Granularity, filters);
      });

      analytics.get("/spending-by-store", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getSpendingByStore(db, filters);
      });

      analytics.get("/spending-by-category", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getSpendingByCategory(db, filters);
      });

      analytics.get("/price-watch", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getPriceWatch(db, filters);
      });

      // Search takes its own query shape (text, barcode, windows) on top of
      // the shared analytics filters.
      analytics.get("/search", async (request, reply) => {
        const query = request.query as Record<string, unknown>;
        const filters = parseFilters(query, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        const search: SearchFilters = { ...filters };
        for (const key of ["query", "barcode", "categoryId", "storeId"] as const) {
          const value = query[key];
          if (typeof value === "string" && value.trim() !== "") {
            search[key] = value.trim();
          }
        }
        for (const key of ["purchasedFrom", "purchasedTo", "minPriceMinor", "maxPriceMinor"] as const) {
          const value = Number(query[key]);
          if (Number.isFinite(value)) {
            search[key] = value;
          }
        }
        if (query["favoritesOnly"] === "true") {
          search.favoritesOnly = true;
        }
        if (query["recentOnly"] === "true") {
          search.recentOnly = true;
        }
        const limit = Number(query["limit"]);
        if (Number.isInteger(limit) && limit > 0) {
          search.limit = Math.min(limit, 500);
        }
        return searchProducts(db, search);
      });

      analytics.get("/products", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getProductAnalytics(db, filters);
      });

      analytics.get("/stores", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getStoreAnalytics(db, filters);
      });

      analytics.get("/categories", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getCategoryAnalytics(db, filters);
      });

      analytics.get("/behavior", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getShoppingBehavior(db, filters);
      });

      analytics.get("/price-intelligence", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getPriceIntelligence(db, filters);
      });

      analytics.get("/receipts", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getReceiptAnalytics(db, filters);
      });

      analytics.get("/savings", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getSavingsSummary(db, filters);
      });

      analytics.get("/pantry", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getPantry(db, filters);
      });

      analytics.get("/forecast", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getSpendingForecast(db, filters);
      });

      analytics.get("/recommendations", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getRecommendations(db, filters);
      });

      analytics.get("/price-alerts", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>, request.householdId);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getPriceAlerts(db, filters);
      });
    },
    { prefix: "/analytics" },
  );

  return app;
}

function parseLimit(raw: string | undefined): number | null {
  if (raw === undefined) {
    return DEFAULT_PAGE_SIZE;
  }
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > MAX_PAGE_SIZE) {
    return null;
  }
  return value;
}

export { loadConfig };
