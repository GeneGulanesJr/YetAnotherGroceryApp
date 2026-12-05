"use client";

import { createAuthClient } from "better-auth/react";

import { getApiBaseUrl } from "@/lib/data-source";
import { TOKEN_KEY } from "@/lib/auth-token";

/**
 * Better Auth client for the shared backend (`/api/auth/*`). Every request
 * carries the bearer token from localStorage, and every response that hands
 * back a fresh token (`set-auth-token`) replaces it — so `ApiDataSource` and
 * the sync transport authenticate with the same session.
 *
 * `baseURL` is empty when no backend is configured; the auth pages then say
 * so instead of calling these methods.
 */
export const authClient = createAuthClient({
  baseURL: getApiBaseUrl() ?? "",
  fetchOptions: {
    auth: {
      type: "Bearer",
      token: () => (typeof localStorage === "undefined" ? "" : (localStorage.getItem(TOKEN_KEY) ?? "")),
    },
    onSuccess: (ctx) => {
      const token = ctx.response.headers.get("set-auth-token");
      if (token && typeof localStorage !== "undefined") {
        localStorage.setItem(TOKEN_KEY, token);
      }
    },
  },
});
