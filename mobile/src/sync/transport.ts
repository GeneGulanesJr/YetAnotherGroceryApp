import { authClient } from "../auth/client";
import { getApiBaseUrl } from "../config";
import { getDeviceId } from "../db/context";
import type { SyncTransport } from "./engine";
import type {
  PullDeltaResponse,
  PushBatchRequest,
  PushBatchResponse,
} from "./protocol";

/**
 * HTTP transport for the sync protocol. The backend base URL comes from
 * app.json `extra.apiBaseUrl`; while it is unset the app stays fully
 * offline-first and sync reports "unconfigured" instead of failing.
 *
 * Requests carry the Better Auth session cookie that the Expo client keeps in
 * SecureStore, read per request so a refreshed session and background tasks
 * both work without React.
 */

export function createTransport(): SyncTransport | null {
  const baseUrl = getApiBaseUrl();
  if (baseUrl === null) {
    return null;
  }
  const headers = async (): Promise<Record<string, string>> => {
    const cookie = await authClient.getCookie();
    return {
      "Content-Type": "application/json",
      // Sync routes identify the device on every request (the server binds it
      // to the signed-in user's household).
      "X-Device-Id": getDeviceId(),
      ...(cookie ? { Cookie: cookie } : {}),
    };
  };

  return {
    async pushBatch(request: PushBatchRequest): Promise<PushBatchResponse> {
      const response = await fetch(`${baseUrl}/sync/push`, {
        method: "POST",
        headers: await headers(),
        body: JSON.stringify(request),
      });
      if (!response.ok) {
        throw new Error(`push failed: HTTP ${response.status}`);
      }
      return (await response.json()) as PushBatchResponse;
    },

    async pullDelta(cursor: string | null): Promise<PullDeltaResponse> {
      const query = cursor === null ? "" : `?cursor=${encodeURIComponent(cursor)}`;
      const response = await fetch(`${baseUrl}/sync/pull${query}`, {
        method: "GET",
        headers: await headers(),
      });
      if (!response.ok) {
        throw new Error(`pull failed: HTTP ${response.status}`);
      }
      return (await response.json()) as PullDeltaResponse;
    },
  };
}
