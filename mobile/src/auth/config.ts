import { getApiBaseUrl } from "../config";

/** Accounts live on the shared backend; without a base URL the app is offline-only. */
export const authConfigured = getApiBaseUrl() !== null;
