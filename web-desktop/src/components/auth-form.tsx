"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import { getApiBaseUrl } from "@/lib/data-source";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * Email + password form against the backend's Better Auth endpoints. Shared
 * by /sign-in and /sign-up so both the web build and the static Tauri export
 * render the same client-side flow.
 */
export function AuthForm({ mode }: { mode: "sign-in" | "sign-up" }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const configured = getApiBaseUrl() !== null;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const credentials = { email: email.trim(), password };
      const { error: authError } =
        mode === "sign-in"
          ? await authClient.signIn.email(credentials)
          : await authClient.signUp.email({ ...credentials, name: name.trim() });
      if (authError) {
        setError(authError.message ?? "Authentication failed. Check your details and try again.");
        return;
      }
      router.push("/");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="w-full max-w-sm">
      <CardHeader>
        <CardTitle>{mode === "sign-in" ? "Sign in" : "Create an account"}</CardTitle>
      </CardHeader>
      <CardContent>
        {!configured ? (
          <p className="text-sm text-muted-foreground">
            No backend configured — set NEXT_PUBLIC_API_BASE_URL to enable accounts.
          </p>
        ) : (
          <form onSubmit={(event) => void submit(event)} className="space-y-4">
            {mode === "sign-up" ? (
              <div className="space-y-1">
                <label htmlFor="name" className="text-sm font-medium">
                  Name
                </label>
                <input
                  id="name"
                  autoComplete="name"
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                  required
                />
              </div>
            ) : null}
            <div className="space-y-1">
              <label htmlFor="email" className="text-sm font-medium">
                Email
              </label>
              <input
                id="email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                required
              />
            </div>
            <div className="space-y-1">
              <label htmlFor="password" className="text-sm font-medium">
                Password
              </label>
              <input
                id="password"
                type="password"
                autoComplete={mode === "sign-in" ? "current-password" : "new-password"}
                minLength={8}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                required
              />
            </div>
            {error !== null ? <p className="text-sm text-destructive">{error}</p> : null}
            <Button type="submit" className="w-full" disabled={busy}>
              {busy ? "Working…" : mode === "sign-in" ? "Sign in" : "Create account"}
            </Button>
            <p className="text-sm text-muted-foreground">
              {mode === "sign-in" ? (
                <>
                  No account?{" "}
                  <Link href="/sign-up" className="underline">
                    Sign up
                  </Link>
                </>
              ) : (
                <>
                  Already registered?{" "}
                  <Link href="/sign-in" className="underline">
                    Sign in
                  </Link>
                </>
              )}
            </p>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
