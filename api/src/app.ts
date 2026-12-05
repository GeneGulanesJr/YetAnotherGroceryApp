/**
 * Fastify application factory: health, sync (device-header guarded), and
 * analytics routes. Kept as a factory so tests drive it with in-memory
 * SQLite through fastify.inject and server.ts stays a thin bootstrap.
 */
import cors from "@fastify/cors";
import fastify, { type FastifyInstance } from "fastify";
import { toNodeHandler } from "better-auth/node";

import { createAuthPreHandler, createSessionPreHandler } from "./auth.js";
import { createAuth, type Auth } from "./auth-instance.js";
import {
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
import { loadConfig, type Config } from "./config.js";
import type { ApiDb } from "./db/client.js";
import { applyPushBatch, BatchValidationError } from "./sync/apply.js";
import { decodeCursor } from "./sync/cursor.js";
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, pullDelta } from "./sync/pull.js";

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
        try {
          const { results, cursor } = applyPushBatch(db, request.deviceId, body.mutations);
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
        return pullDelta(db, afterSeq, limit);
      });
    },
    { prefix: "/sync" },
  );

  // Analytics routes: read-only aggregations, session-guarded (auth.ts).
  await app.register(
    async function analyticsRoutes(analytics) {
      analytics.addHook("preHandler", analyticsAuth);

      const parseFilters = (query: Record<string, unknown>): AnalyticsFilters | string => {
        const filters: AnalyticsFilters = {};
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
        const filters = parseFilters(request.query as Record<string, unknown>);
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
        const filters = parseFilters(query);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getSpendingSeries(db, granularity as Granularity, filters);
      });

      analytics.get("/spending-by-store", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getSpendingByStore(db, filters);
      });

      analytics.get("/spending-by-category", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getSpendingByCategory(db, filters);
      });

      analytics.get("/price-watch", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getPriceWatch(db, filters);
      });

      // Search takes its own query shape (text, barcode, windows) on top of
      // the shared analytics filters.
      analytics.get("/search", async (request, reply) => {
        const query = request.query as Record<string, unknown>;
        const filters = parseFilters(query);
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
        const filters = parseFilters(request.query as Record<string, unknown>);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getProductAnalytics(db, filters);
      });

      analytics.get("/stores", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getStoreAnalytics(db, filters);
      });

      analytics.get("/categories", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getCategoryAnalytics(db, filters);
      });

      analytics.get("/behavior", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getShoppingBehavior(db, filters);
      });

      analytics.get("/price-intelligence", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getPriceIntelligence(db, filters);
      });

      analytics.get("/receipts", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getReceiptAnalytics(db, filters);
      });

      analytics.get("/savings", async (request, reply) => {
        const filters = parseFilters(request.query as Record<string, unknown>);
        if (typeof filters === "string") {
          return reply.code(400).send({ error: filters });
        }
        return getSavingsSummary(db, filters);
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
