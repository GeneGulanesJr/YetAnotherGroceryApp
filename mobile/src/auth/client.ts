import { createAuthClient } from "better-auth/react";
import { expoClient } from "@better-auth/expo/client";
import * as SecureStore from "expo-secure-store";

import { getApiBaseUrl } from "../config";

/**
 * Better Auth client for the shared backend (`/api/auth/*`). The Expo plugin
 * keeps the session cookie in SecureStore, so the sync transport can read it
 * outside React — including from background tasks — via `getCookie()`.
 *
 * `baseURL` is empty when no backend is configured; nothing calls these
 * methods then (see `authConfigured`).
 */
export const authClient = createAuthClient({
  baseURL: getApiBaseUrl() ?? "",
  plugins: [
    expoClient({
      scheme: "yaga",
      storagePrefix: "yaga",
      storage: SecureStore,
    }),
  ],
});
