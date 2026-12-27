import { authClient } from "../auth/client";
import { getApiBaseUrl } from "../config";
import { getDeviceId } from "../db/context";

/**
 * Family sharing client: the household the signed-in account belongs to, the
 * invite code to bring someone in, and joining with someone else's code.
 * Same session cookie + device header as the sync transport; household routes
 * are server-optional, so an unconfigured server just reports null.
 */

export interface HouseholdView {
  id: string;
  name: string | null;
  ownerUserId: string;
  members: { userId: string; role: string; joinedAt: number }[];
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const baseUrl = getApiBaseUrl();
  if (baseUrl === null) {
    throw new Error("No sync server is set up yet.");
  }
  const cookie = await authClient.getCookie();
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      "X-Device-Id": getDeviceId(),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers ?? {}),
    },
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message =
      typeof body === "object" && body !== null && "error" in body
        ? String((body as { error: unknown }).error)
        : `Request failed: HTTP ${response.status}`;
    throw new Error(message);
  }
  return body as T;
}

/** The caller's household, or null when they have not synced yet. */
export async function fetchHousehold(): Promise<HouseholdView | null> {
  try {
    return await request<HouseholdView>("/households/me");
  } catch (cause) {
    if (cause instanceof Error && cause.message.includes("no household yet")) {
      return null;
    }
    throw cause;
  }
}

export async function createHouseholdInvite(): Promise<{ code: string; expiresAt: number }> {
  return request<{ code: string; expiresAt: number }>("/households/invites", { method: "POST", body: "{}" });
}

export async function joinHousehold(code: string): Promise<void> {
  await request<{ householdId: string }>("/households/join", {
    method: "POST",
    body: JSON.stringify({ code }),
  });
}
