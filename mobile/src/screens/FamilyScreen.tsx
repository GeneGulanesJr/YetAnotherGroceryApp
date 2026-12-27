import { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";

import { useFocusEffect } from "@react-navigation/native";

import { ScreenContainer } from "../components/ScreenContainer";
import {
  AppTextInput,
  Card,
  Field,
  Notice,
  PrimaryButton,
  Text,
} from "../components/ui";
import {
  createHouseholdInvite,
  fetchHousehold,
  joinHousehold,
  type HouseholdView,
} from "../sync/household";
import { syncNow } from "../sync/client";

/**
 * Family sharing: everyone in a household syncs the same pantry, purchases and
 * products. You start in your own household; an invite code moves you into
 * someone else's, and their data becomes yours too (and vice versa).
 */
export function FamilySharingScreen() {
  const [household, setHousehold] = useState<HouseholdView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [invite, setInvite] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setHousehold(await fetchHousehold());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load your household.");
    } finally {
      setLoaded(true);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  const makeInvite = async () => {
    setBusy(true);
    try {
      const created = await createHouseholdInvite();
      setInvite(created.code);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create an invite.");
    } finally {
      setBusy(false);
    }
  };

  const join = async () => {
    setBusy(true);
    try {
      await joinHousehold(code.trim());
      setCode("");
      setInvite(null);
      await refresh();
      void syncNow();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not join that household.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ScreenContainer>
      <ScrollView contentContainerClassName="px-5 pb-8 pt-4">
        <Text tone="secondary">
          Everyone in your household shares the same products, purchases and pantry. Start with your
          own, then bring family in with an invite code.
        </Text>

        <View className="mt-4">
          <Card>
            <Text variant="label" tone="secondary">
              Household
            </Text>
            <Text className="mt-1 font-semibold">
              {!loaded ? "Checking…" : household === null ? "Set up on first sync" : householdSummary(household)}
            </Text>
            {household === null && loaded ? (
              <Text variant="meta" tone="meta" className="mt-1">
                Sync once while signed in and your household is created automatically.
              </Text>
            ) : null}
          </Card>
        </View>

        <Text variant="label" tone="secondary" className="mb-2 mt-8">
          Invite someone
        </Text>
        <PrimaryButton
          label="Create invite code"
          icon="person-add-outline"
          onPress={() => void makeInvite()}
          loading={busy}
        />
        {invite !== null ? (
          <View className="mt-3">
            <Card>
              <Text variant="label" tone="secondary">
                Share this code
              </Text>
              <Text variant="display" className="mt-1">
                {invite}
              </Text>
              <Text variant="meta" tone="meta" className="mt-1">
                Good for one week and one person.
              </Text>
            </Card>
          </View>
        ) : null}

        <Text variant="label" tone="secondary" className="mb-2 mt-8">
          Join a household
        </Text>
        <Field label="Invite code" hint="Joining moves this account into their household">
          <AppTextInput
            value={code}
            onChangeText={setCode}
            placeholder="e.g. K7M2PQRS"
            autoCapitalize="characters"
            autoCorrect={false}
          />
        </Field>
        <PrimaryButton
          label="Join household"
          icon="enter-outline"
          disabled={code.trim() === ""}
          loading={busy}
          onPress={() => void join()}
        />

        {error !== null ? (
          <View className="mt-4">
            <Notice>{error}</Notice>
          </View>
        ) : null}
      </ScrollView>
    </ScreenContainer>
  );
}

function householdSummary(household: HouseholdView): string {
  const count = household.members.length;
  return `${count} ${count === 1 ? "person" : "people"} sharing`;
}
