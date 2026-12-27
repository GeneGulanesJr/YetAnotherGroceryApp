import { useCallback, useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { Ionicons } from "@expo/vector-icons";

import { ScreenContainer } from "../components/ScreenContainer";
import {
  AppTextInput,
  BottomSheet,
  Chip,
  EmptyState,
  Field,
  PrimaryButton,
  Text,
} from "../components/ui";
import { getDatabase } from "../db/database";
import {
  addPantryLot,
  consumePantryProduct,
  dueForRestock,
  listPantry,
  pantryLotsFefo,
  removePantryLot,
  setPantryLotExpiry,
  setPantryLotQuantity,
  type PantryLine,
  type RestockSuggestion,
} from "../db/repositories/pantry";
import { searchProducts } from "../db/repositories/products";
import type { PantryItem } from "../db/schema";
import { useTokens } from "../theme/tokens";

/**
 * Pantry inventory (specs.md "Pantry inventory"): roughly how much of each
 * product is at home, with an optional use-by date per lot. Tap a line to use
 * one unit — it always comes off the earliest-expiring lot first. Dates are
 * entirely optional; a product with a shelf life set fills the date in on its
 * own when a purchase lands.
 */
export function InventoryScreen() {
  const [lines, setLines] = useState<PantryLine[]>(() => listPantry(getDatabase()));
  const [restock, setRestock] = useState<RestockSuggestion[]>(() => dueForRestock(getDatabase()));
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const t = useTokens();

  const refresh = useCallback(() => {
    setLines(listPantry(getDatabase()));
    setRestock(dueForRestock(getDatabase()));
  }, []);
  useFocusEffect(refresh);

  const consume = (productId: string) => {
    consumePantryProduct(getDatabase(), productId);
    refresh();
  };

  return (
    <ScreenContainer>
      <ScrollView contentContainerClassName="flex-grow px-5 pb-8 pt-4">
        <Text tone="secondary">
          What is at home right now. Purchases land here on their own; tap a line to use one up.
        </Text>

        {lines.length === 0 ? (
          <EmptyState
            icon="basket-outline"
            title="Nothing in the pantry"
            message="Confirmed purchases show up here, or add something by hand below."
          />
        ) : (
          <View className="mt-4">
            {lines.map((line, index) => (
              <Pressable
                key={line.productId}
                onPress={() => consume(line.productId)}
                accessibilityRole="button"
                accessibilityLabel={`Use one ${line.productName}`}
                accessibilityHint="Takes one off the earliest-expiring lot"
                android_ripple={{ color: t.line }}
                className={`min-h-14 flex-row items-center gap-3 py-3 ${
                  index === lines.length - 1 ? "" : "border-b-2 border-line"
                }`}
              >
                <View className="flex-1">
                  <Text className="font-semibold">{line.productName}</Text>
                  <Text variant="meta" tone="meta">
                    {`About ${line.totalQuantity} left`}
                  </Text>
                </View>
                {line.expiresAt !== null ? (
                  <View className="rounded-full border-2 border-outline bg-tint px-2.5 py-1">
                    <Text variant="meta" tone="brand" className="font-semibold">
                      {`use by ${shortDate(line.expiresAt)}`}
                    </Text>
                  </View>
                ) : null}
                <Pressable
                  onPress={() => setSheet({ mode: "lots", productId: line.productId, name: line.productName })}
                  accessibilityRole="button"
                  accessibilityLabel={`Lots for ${line.productName}`}
                  hitSlop={8}
                  className="h-10 w-10 items-center justify-center"
                >
                  <Ionicons name="ellipsis-horizontal" size={20} color={t.ink2} />
                </Pressable>
              </Pressable>
            ))}
          </View>
        )}

        <View className="mt-4">
          <PrimaryButton label="Add to pantry" icon="add" onPress={() => setSheet({ mode: "pick" })} />
        </View>

        {restock.length > 0 ? (
          <View className="mt-8">
            <Text variant="label" tone="secondary" className="mb-1">
              Probably time to buy
            </Text>
            {restock.map((item) => (
              <View key={item.productId} className="flex-row items-baseline justify-between gap-3 py-2">
                <Text className="flex-1 font-semibold">{item.productName}</Text>
                <Text variant="meta" tone="meta">
                  {`about every ${item.cadenceDays}d · ${item.daysSinceLast}d ago`}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
      </ScrollView>

      {sheet !== null ? (
        <PantrySheet
          sheet={sheet}
          onNavigate={setSheet}
          onClose={() => setSheet(null)}
          onChanged={refresh}
        />
      ) : null}
    </ScreenContainer>
  );
}

type SheetState =
  | { mode: "pick" }
  | { mode: "lots"; productId: string; name: string }
  | { mode: "lot"; productId: string; name: string; lot?: PantryItem };

function PantrySheet({
  sheet,
  onNavigate,
  onClose,
  onChanged,
}: {
  sheet: SheetState;
  onNavigate: (next: SheetState) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  if (sheet.mode === "pick") {
    return <ProductPickerSheet onPick={(productId, name) => onNavigate({ mode: "lot", productId, name })} onClose={onClose} />;
  }
  if (sheet.mode === "lots") {
    return (
      <LotsSheet
        productId={sheet.productId}
        name={sheet.name}
        onAdd={() => onNavigate({ mode: "lot", productId: sheet.productId, name: sheet.name })}
        onEdit={(lot) => onNavigate({ mode: "lot", productId: sheet.productId, name: sheet.name, lot })}
        onChanged={onChanged}
        onClose={onClose}
      />
    );
  }
  return (
    <LotFormSheet
      productId={sheet.productId}
      name={sheet.name}
      lot={sheet.lot}
      onChanged={onChanged}
      onClose={onClose}
    />
  );
}

function ProductPickerSheet({
  onPick,
  onClose,
}: {
  onPick: (productId: string, name: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const matches = searchProducts(getDatabase(), query, { limit: 12 });

  return (
    <BottomSheet onClose={onClose}>
      <Text variant="title">Add to pantry</Text>
      <Field label="Product">
        <AppTextInput value={query} onChangeText={setQuery} placeholder="Search your products" autoFocus />
      </Field>
      <View className="flex-row flex-wrap gap-y-3">
        {matches.map((product) => (
          <Chip
            key={product.id}
            label={product.name}
            selected={false}
            onPress={() => onPick(product.id, product.name)}
          />
        ))}
      </View>
      {matches.length === 0 ? (
        <Text variant="meta" tone="meta" className="mt-2">
          No matching products yet. Save a product in the Library first.
        </Text>
      ) : null}
    </BottomSheet>
  );
}

function LotsSheet({
  productId,
  name,
  onAdd,
  onEdit,
  onChanged,
  onClose,
}: {
  productId: string;
  name: string;
  onAdd: () => void;
  onEdit: (lot: PantryItem) => void;
  onChanged: () => void;
  onClose: () => void;
}) {
  const [lots, setLots] = useState<PantryItem[]>(() => pantryLotsFefo(getDatabase(), productId));
  const tokens = useTokens();

  const remove = (lot: PantryItem) => {
    removePantryLot(getDatabase(), lot.id);
    setLots(pantryLotsFefo(getDatabase(), productId));
    onChanged();
  };

  return (
    <BottomSheet onClose={onClose}>
      <Text variant="title">{name}</Text>
      <Text variant="meta" tone="meta" className="mt-1 mb-4">
        Lots are used soonest-expiring first.
      </Text>
      {lots.map((lot) => (
        <Pressable
          key={lot.id}
          onPress={() => onEdit(lot)}
          accessibilityRole="button"
          accessibilityLabel={`Edit lot with about ${lot.quantity} left`}
          android_ripple={{ color: tokens.line }}
          className="min-h-14 flex-row items-center gap-3 border-b-2 border-line py-3"
        >
          <View className="flex-1">
            <Text className="font-semibold">{`About ${lot.quantity} left`}</Text>
            <Text variant="meta" tone="meta">
              {lot.expiresAt === null ? "No use-by date" : `Use by ${shortDate(lot.expiresAt)}`}
            </Text>
          </View>
          <Pressable
            onPress={() => remove(lot)}
            accessibilityRole="button"
            accessibilityLabel="Remove lot"
            hitSlop={8}
            className="h-10 w-10 items-center justify-center"
          >
            <Ionicons name="trash-outline" size={20} color={tokens.ink2} />
          </Pressable>
        </Pressable>
      ))}
      <View className="mt-4">
        <PrimaryButton label="Add another lot" icon="add" onPress={onAdd} />
      </View>
    </BottomSheet>
  );
}

function LotFormSheet({
  productId,
  name,
  lot,
  onChanged,
  onClose,
}: {
  productId: string;
  name: string;
  lot?: PantryItem;
  onChanged: () => void;
  onClose: () => void;
}) {
  const [quantity, setQuantity] = useState(String(lot?.quantity ?? 1));
  const [useBy, setUseBy] = useState(lot?.expiresAt ? toDateInput(lot.expiresAt) : "");
  const parsedQuantity = Number.parseInt(quantity, 10);
  const trimmedUseBy = useBy.trim();
  const validDate = trimmedUseBy === "" || parseDateInput(trimmedUseBy) !== null;
  const valid = Number.isFinite(parsedQuantity) && parsedQuantity > 0 && validDate;

  const save = () => {
    const expiresAt = trimmedUseBy === "" ? null : parseDateInput(trimmedUseBy);
    const db = getDatabase();
    if (lot !== undefined) {
      setPantryLotQuantity(db, lot.id, parsedQuantity);
      setPantryLotExpiry(db, lot.id, expiresAt);
    } else {
      addPantryLot(db, { productId, quantity: parsedQuantity, expiresAt });
    }
    onChanged();
    onClose();
  };

  return (
    <BottomSheet onClose={onClose}>
      <Text variant="title">{name}</Text>
      <Text variant="meta" tone="meta" className="mt-1 mb-4">
        {lot === undefined ? "New lot" : "Edit lot"}
      </Text>
      <Field label="Quantity">
        <AppTextInput
          value={quantity}
          onChangeText={setQuantity}
          keyboardType="number-pad"
          placeholder="1"
          autoFocus={lot === undefined}
        />
      </Field>
      <Field label="Use by" hint="Optional — leave blank if you are not tracking dates">
        <AppTextInput value={useBy} onChangeText={setUseBy} placeholder="YYYY-MM-DD" />
      </Field>
      <PrimaryButton label="Save" disabled={!valid} onPress={save} />
    </BottomSheet>
  );
}

/** Loose date for the chip: day + short month, no year for this year's dates. */
function shortDate(date: Date): string {
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

function toDateInput(date: Date): string {
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/** Parses YYYY-MM-DD as a local date; anything else is rejected. */
function parseDateInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (match === null) {
    return null;
  }
  const [, year, month, day] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  // Rejects rollovers like 2026-02-31.
  return date.getMonth() === Number(month) - 1 && date.getDate() === Number(day) ? date : null;
}
