/**
 * Session token shared by the Better Auth client and the non-React API
 * clients (`ApiDataSource`, sync transport).
 *
 * The web and Tauri builds are both static/ client-rendered, so there is no
 * Next.js server to hold a session cookie: the `bearer` plugin on the backend
 * accepts `Authorization: Bearer <session token>` instead, and the token
 * lives in localStorage.
 */

const TOKEN_KEY = "yaga.bearer-token";

/** Signed-in session token, or null when signed out / during prerender. */
export async function getApiAuthToken(): Promise<string | null> {
  return typeof localStorage === "undefined" ? null : localStorage.getItem(TOKEN_KEY);
}

export function setApiAuthToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearApiAuthToken(): void {
  localStorage.removeItem(TOKEN_KEY);
}

export { TOKEN_KEY };
