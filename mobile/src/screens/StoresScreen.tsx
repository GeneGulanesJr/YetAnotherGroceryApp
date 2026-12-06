import { useCallback, useState } from "react";
import { ScrollView, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";

import { ScreenContainer } from "../components/ScreenContainer";
import {
  AppTextInput,
  BottomSheet,
  EmptyState,
  Field,
  ListRow,
  Notice,
  PrimaryButton,
  Text,
} from "../components/ui";
import { getDatabase } from "../db/database";
import {
  createStore,
  listStores,
  updateStore,
} from "../db/repositories/stores";
import type { Store } from "../db/schema";

/**
 * Store management (specs.md: store name, optional branch and address).
 * Stores are otherwise created implicitly when a run starts, so this is where
 * details like branches get filled in afterwards.
 */
export function StoresScreen() {
  const [stores, setStores] = useState<Store[]>(() => listStores(getDatabase()));
  const [editing, setEditing] = useState<Store | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => setStores(listStores(getDatabase())), []);
  useFocusEffect(refresh);

  return (
    <ScreenContainer>
      <ScrollView contentContainerClassName="flex-grow px-5 pb-8 pt-4">
        <Text tone="secondary">
          Stores appear here as soon as a run mentions them. Add the branch and address so past
          runs are easy to tell apart.
        </Text>

        {stores.length === 0 ? (
          <EmptyState
            icon="storefront-outline"
            title="No stores yet"
            message="They show up automatically when you shop, or add one below."
          />
        ) : (
          <View className="mt-4">
            {stores.map((store, index) => (
              <ListRow
                key={store.id}
                icon="storefront-outline"
                title={store.name}
                detail={[store.branch, store.address].filter(Boolean).join(" · ") || undefined}
                onPress={() => setEditing(store)}
                last={index === stores.length - 1}
              />
            ))}
          </View>
        )}

        <View className="mt-4">
          <PrimaryButton label="Add store" icon="add" onPress={() => setAdding(true)} />
        </View>

        {error !== null ? (
          <View className="mt-4">
            <Notice>{error}</Notice>
          </View>
        ) : null}
      </ScrollView>

      {adding ? (
        <StoreFormSheet
          title="New store"
          onClose={() => setAdding(false)}
          onSubmit={(input) => {
            try {
              createStore(getDatabase(), input);
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "Could not create store.");
              return false;
            }
            setError(null);
            refresh();
            return true;
          }}
        />
      ) : null}

      {editing !== null ? (
        <StoreFormSheet
          title={`Edit ${editing.name}`}
          initial={editing}
          onClose={() => setEditing(null)}
          onSubmit={(input) => {
            updateStore(getDatabase(), editing.id, input);
            refresh();
            return true;
          }}
        />
      ) : null}
    </ScreenContainer>
  );
}

function StoreFormSheet({
  title,
  initial,
  onClose,
  onSubmit,
}: {
  title: string;
  initial?: Store;
  onClose: () => void;
  onSubmit: (input: { name: string; branch: string | null; address: string | null }) => boolean;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [branch, setBranch] = useState(initial?.branch ?? "");
  const [address, setAddress] = useState(initial?.address ?? "");
  const valid = name.trim().length > 0;
  const save = () => {
    if (
      onSubmit({
        name: name.trim(),
        branch: branch.trim() === "" ? null : branch.trim(),
        address: address.trim() === "" ? null : address.trim(),
      })
    ) {
      onClose();
    }
  };
  return (
    <BottomSheet onClose={onClose}>
      <Text variant="title">{title}</Text>
      <Field label="Name">
        <AppTextInput value={name} onChangeText={setName} placeholder="e.g. Save More" autoFocus />
      </Field>
      <Field label="Branch" hint="Optional">
        <AppTextInput value={branch} onChangeText={setBranch} placeholder="e.g. FM 3" />
      </Field>
      <Field label="Address" hint="Optional">
        <AppTextInput value={address} onChangeText={setAddress} placeholder="Street, city" />
      </Field>
      <PrimaryButton label="Save" disabled={!valid} onPress={save} />
    </BottomSheet>
  );
}
