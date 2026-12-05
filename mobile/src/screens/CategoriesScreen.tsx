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
  createCategory,
  listCategories,
  mergeCategory,
  renameCategory,
} from "../db/repositories/categories";
import type { Category } from "../db/schema";

/**
 * Category management (specs.md: custom categories, rename, merge). Merging
 * repoints every product and child category to the target and tombstones the
 * source, so the change syncs like any other edit.
 */
export function CategoriesScreen() {
  const [categories, setCategories] = useState<Category[]>(() => listCategories(getDatabase()));
  const [addOpen, setAddOpen] = useState(false);
  const [renaming, setRenaming] = useState<Category | null>(null);
  const [merging, setMerging] = useState<Category | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => setCategories(listCategories(getDatabase())), []);
  useFocusEffect(refresh);

  return (
    <ScreenContainer>
      <ScrollView contentContainerClassName="flex-grow px-5 pb-8 pt-4">
        <Text tone="secondary">
          Categories group products for the summaries and reports. Built-in ones can be renamed
          and merged too.
        </Text>

        {categories.length === 0 ? (
          <EmptyState icon="folder-open-outline" title="No categories" message="Add one to get started." />
        ) : (
          <View className="mt-4">
            {categories.map((category, index) => (
              <ListRow
                key={category.id}
                icon="folder-outline"
                title={category.name}
                onPress={() => setRenaming(category)}
                last={index === categories.length - 1}
              />
            ))}
          </View>
        )}

        <View className="mt-4">
          <PrimaryButton label="Add category" icon="add" onPress={() => setAddOpen(true)} />
        </View>

        {error !== null ? (
          <View className="mt-4">
            <Notice>{error}</Notice>
          </View>
        ) : null}
      </ScrollView>

      {addOpen ? (
        <CategoryFormSheet
          title="New category"
          onClose={() => setAddOpen(false)}
          onSubmit={(name) => {
            try {
              createCategory(getDatabase(), { name });
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "Could not create category.");
              return false;
            }
            setError(null);
            refresh();
            return true;
          }}
        />
      ) : null}

      {renaming !== null ? (
        <CategoryFormSheet
          title={`Rename ${renaming.name}`}
          initialName={renaming.name}
          onClose={() => setRenaming(null)}
          secondaryLabel="Merge into another…"
          onSecondary={() => {
            const source = renaming;
            setRenaming(null);
            setMerging(source);
          }}
          onSubmit={(name) => {
            try {
              renameCategory(getDatabase(), renaming.id, name);
            } catch (cause) {
              setError(cause instanceof Error ? cause.message : "Could not rename category.");
              return false;
            }
            setError(null);
            refresh();
            return true;
          }}
        />
      ) : null}

      {merging !== null ? <MergeSheet source={merging} onClose={() => setMerging(null)} onDone={refresh} /> : null}
    </ScreenContainer>
  );
}

/** Build on rename: tap a row to rename, long-press actions live in the merge picker. */
function MergeSheet({
  source,
  onClose,
  onDone,
}: {
  source: Category;
  onClose: () => void;
  onDone: () => void;
}) {
  const [targetId, setTargetId] = useState<string | null>(null);
  const targets = listCategories(getDatabase()).filter((category) => category.id !== source.id);

  return (
    <BottomSheet onClose={onClose}>
      <Text variant="title">Merge {source.name} into…</Text>
      <Text tone="secondary" className="mt-1">
        All products in {source.name} move to the category you pick.
      </Text>
      <View className="mt-3">
        {targets.map((category, index) => (
          <ListRow
            key={category.id}
            icon={targetId === category.id ? "radio-button-on" : "radio-button-off"}
            title={category.name}
            onPress={() => setTargetId(category.id)}
            last={index === targets.length - 1}
          />
        ))}
      </View>
      <View className="mt-4">
        <PrimaryButton
          label="Merge"
          disabled={targetId === null}
          onPress={() => {
            if (targetId !== null) {
              mergeCategory(getDatabase(), source.id, targetId);
              onDone();
              onClose();
            }
          }}
        />
      </View>
    </BottomSheet>
  );
}

function CategoryFormSheet({
  title,
  initialName = "",
  onClose,
  onSubmit,
  secondaryLabel,
  onSecondary,
}: {
  title: string;
  initialName?: string;
  onClose: () => void;
  onSubmit: (name: string) => boolean;
  secondaryLabel?: string;
  onSecondary?: () => void;
}) {
  const [name, setName] = useState(initialName);
  const valid = name.trim().length > 0;
  return (
    <BottomSheet onClose={onClose}>
      <Text variant="title">{title}</Text>
      <Field label="Name">
        <AppTextInput
          value={name}
          onChangeText={setName}
          placeholder="e.g. Frozen"
          autoFocus
          onSubmitEditing={() => {
            if (valid && onSubmit(name)) {
              onClose();
            }
          }}
        />
      </Field>
      <View className="gap-3">
        <PrimaryButton
          label="Save"
          disabled={!valid}
          onPress={() => {
            if (onSubmit(name)) {
              onClose();
            }
          }}
        />
        {secondaryLabel !== undefined && onSecondary !== undefined ? (
          <PrimaryButton label={secondaryLabel} variant="secondary" onPress={onSecondary} />
        ) : null}
      </View>
    </BottomSheet>
  );
}
