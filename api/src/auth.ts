/**
 * Route guards (spec: the backend owns authentication/authorization).
 *
 * Two layers:
 * 1. Device identity — sync routes require an `X-Device-Id` header
 *    identifying the syncing device; push bodies must echo it.
 * 2. Better Auth session — when `AUTH_REQUIRED` is on (the default), protected
 *    routes also require a valid session, sent either as the session cookie
 *    (Expo client) or as `Authorization: Bearer <token>` (web/desktop and the
 *    mobile sync transport). The user id lands on `request.userId`.
 *
 * `AUTH_REQUIRED=false` keeps the pre-auth wire contract for local
 * development and tests: device identity only, analytics open.
 */

import { fromNodeHeaders } from "better-auth/node";
import type { FastifyReply, FastifyRequest } from "fastify";

import type { Auth } from "./auth-instance.js";

export const DEVICE_ID_HEADER = "x-device-id";

declare module "fastify" {
  interface FastifyRequest {
    /** Set by the auth preHandler once the device header is validated. */
    deviceId: string;
    /** Better Auth user id; only set when a session was required and found. */
    userId?: string;
    /** Owning household resolved from the session ("" when the user has none yet). */
    householdId?: string;
  }
}

interface DeviceHeaders {
  [header: string]: unknown;
}

/** Extracts and validates the device identity, or returns null. */
export function checkDeviceId(headers: DeviceHeaders): string | null {
  const raw = headers[DEVICE_ID_HEADER];
  if (typeof raw !== "string" || raw.trim() === "") {
    return null;
  }
  return raw.trim();
}

export interface AuthGuardOptions {
  auth: Auth;
  /** False = device-identity-only mode (local dev, tests). */
  required: boolean;
}

/** Resolves the session when required; replies 401 and returns false on failure. */
async function requireSession(
  request: FastifyRequest,
  reply: FastifyReply,
  options: AuthGuardOptions,
): Promise<boolean> {
  if (!options.required) {
    return true;
  }
  try {
    const session = await options.auth.api.getSession({
      headers: fromNodeHeaders(request.headers),
    });
    if (!session?.user?.id) {
      void reply.code(401).send({ error: "unauthorized" });
      return false;
    }
    request.userId = session.user.id;
    return true;
  } catch {
    void reply.code(401).send({ error: "unauthorized" });
    return false;
  }
}

/** Sync-route guard: device header required, plus a session when enabled. */
export function createAuthPreHandler(options: AuthGuardOptions) {
  return async function authPreHandler(request: FastifyRequest, reply: FastifyReply) {
    const deviceId = checkDeviceId(request.headers);
    if (deviceId === null) {
      return reply.code(401).send({ error: `missing ${DEVICE_ID_HEADER} header` });
    }
    request.deviceId = deviceId;
    if (!(await requireSession(request, reply, options))) {
      return reply;
    }
  };
}

/**
 * Analytics-route guard: session when enabled, open access when not (device
 * identity is a sync concept, not an analytics one).
 */
export function createSessionPreHandler(options: AuthGuardOptions) {
  return async function sessionPreHandler(request: FastifyRequest, reply: FastifyReply) {
    if (!(await requireSession(request, reply, options))) {
      return reply;
    }
  };
}

export const AUTH_TODO = `
TODO(auth): per-user data scoping (device registration).
Session verification is live (see createAuthPreHandler); what remains from the
original plan:
  1. Bind the session user to the device id (device registration table) and
     reject devices that do not belong to the authenticated user.
  2. Scope all queries (sync + analytics) by the authenticated user id —
     the canonical tables are still keyed by device_id only, and pull is
     global, so user partitioning needs a schema migration (user_id column
     or user-scoped device keys) before it can be enforced.
No secret material lives in this repository.
`.trim();
