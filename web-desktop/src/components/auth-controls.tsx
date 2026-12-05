"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";

import { authClient } from "@/lib/auth-client";
import { clearApiAuthToken } from "@/lib/auth-token";
import { cn } from "@/lib/utils";

const baseItem =
  "flex items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors";

const ghostItem = cn(baseItem, "text-muted-foreground hover:bg-accent hover:text-accent-foreground");

const primaryItem = cn(baseItem, "bg-primary text-primary-foreground hover:bg-primary/90");

export function AuthControls({
  variant = "header",
  className,
}: {
  variant?: "header" | "sidebar";
  className?: string;
}) {
  const router = useRouter();
  const { data: session } = authClient.useSession();

  async function signOut() {
    await authClient.signOut();
    clearApiAuthToken();
    router.refresh();
  }

  return (
    <div
      className={cn(
        "flex items-center gap-2",
        variant === "sidebar" && "w-full flex-col items-stretch gap-1",
        className,
      )}
    >
      {session ? (
        <>
          <span className={cn(ghostItem, "cursor-default")}>{session.user.email}</span>
          <button
            type="button"
            onClick={() => void signOut()}
            className={variant === "sidebar" ? ghostItem : cn(ghostItem, "px-3")}
          >
            Sign out
          </button>
        </>
      ) : (
        <>
          <Link href="/sign-in" className={variant === "sidebar" ? ghostItem : cn(ghostItem, "px-3")}>
            Sign in
          </Link>
          <Link href="/sign-up" className={primaryItem}>
            Sign up
          </Link>
        </>
      )}
    </div>
  );
}
