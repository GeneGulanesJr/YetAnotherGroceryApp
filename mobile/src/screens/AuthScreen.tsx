import { useState } from "react";
import { ScrollView, View } from "react-native";

import { authClient } from "../auth/client";
import { authConfigured } from "../auth/config";
import { ScreenContainer } from "../components/ScreenContainer";
import { AppTextInput, Chip, Field, Notice, PrimaryButton, Text } from "../components/ui";

/**
 * Account screen: email + password sign-in/sign-up against the shared
 * backend's Better Auth endpoints, plus the signed-in view (email + sign
 * out). Signing in stores the session cookie in SecureStore; the sync
 * transport picks it up on its next request.
 */

type Mode = "sign-in" | "sign-up";

export function AuthScreen() {
  return (
    <ScreenContainer>
      <ScrollView contentContainerClassName="px-5 pb-8 pt-4" keyboardShouldPersistTaps="handled">
        <Text tone="secondary">
          Optional. An account syncs your library and prices between devices; everything works
          offline without one.
        </Text>
        {authConfigured ? (
          <Account />
        ) : (
          <Notice>
            No backend configured. Set `extra.apiBaseUrl` in app.json to enable accounts.
          </Notice>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}

function Account() {
  const { data: session, isPending } = authClient.useSession();
  if (isPending) {
    return (
      <Text tone="meta" className="mt-4">
        Loading…
      </Text>
    );
  }
  return session ? <SignedInView email={session.user.email} /> : <SignedOutView />;
}

function SignedInView({ email }: { email: string }) {
  return (
    <View className="mt-6">
      <Text variant="label" tone="secondary">
        Signed in as
      </Text>
      <Text variant="title" className="mt-1">
        {email}
      </Text>
      <View className="mt-6">
        <PrimaryButton
          label="Sign out"
          variant="secondary"
          icon="log-out-outline"
          onPress={() => void authClient.signOut()}
        />
      </View>
    </View>
  );
}

function SignedOutView() {
  const [mode, setMode] = useState<Mode>("sign-in");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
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
      }
    } finally {
      setBusy(false);
    }
  };

  const canSubmit =
    !busy &&
    email.includes("@") &&
    password.length >= 8 &&
    (mode === "sign-in" || name.trim().length > 0);

  return (
    <View className="mt-6">
      <View className="mb-5 flex-row">
        {(["sign-in", "sign-up"] as const).map((value) => (
          <Chip
            key={value}
            label={value === "sign-in" ? "Sign in" : "Sign up"}
            selected={mode === value}
            onPress={() => {
              setMode(value);
              setError(null);
            }}
          />
        ))}
      </View>

      {mode === "sign-up" ? (
        <Field label="Name">
          <AppTextInput
            autoCapitalize="words"
            autoComplete="name"
            value={name}
            onChangeText={setName}
            placeholder="Your name"
          />
        </Field>
      ) : null}

      <Field label="Email">
        <AppTextInput
          autoCapitalize="none"
          autoComplete="email"
          keyboardType="email-address"
          value={email}
          onChangeText={setEmail}
          placeholder="you@example.com"
        />
      </Field>

      <Field label="Password">
        <AppTextInput
          autoCapitalize="none"
          secureTextEntry
          value={password}
          onChangeText={setPassword}
          placeholder="At least 8 characters"
        />
      </Field>

      {error !== null ? <Notice>{error}</Notice> : null}

      <View className="mt-6">
        <PrimaryButton
          label={mode === "sign-in" ? "Sign in" : "Create account"}
          onPress={() => void submit()}
          disabled={!canSubmit}
          loading={busy}
        />
      </View>
    </View>
  );
}
