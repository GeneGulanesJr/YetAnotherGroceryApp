import Constants from "expo-constants";

/**
 * Shared backend base URL, from app.json `extra.apiBaseUrl` (EAS env
 * overrides possible later). `null` means no backend is configured: the app
 * stays fully offline-first, sync reports "unconfigured", and the account
 * screen shows why signing in is unavailable.
 */
export function getApiBaseUrl(): string | null {
  const url = (Constants.expoConfig?.extra as { apiBaseUrl?: string | null } | undefined)
    ?.apiBaseUrl;
  return typeof url === "string" && url !== "" ? url.replace(/\/$/, "") : null;
}
