import { useState } from "react";
import { FlatList, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";

import { FullScreenModal, PrimaryButton, Text, AppTextInput } from "./ui";
import { useTokens } from "../theme/tokens";
import { getDatabase } from "../db/database";
import { getDefaultCurrency } from "../db/repositories/meta";
import {
  getReceiptFindings,
  type ReceiptFinding,
  type ReceiptSummaryLine,
} from "../db/repositories/receipts";
import {
  getTripDetail,
  getTripSummary,
  setTripNotes,
  type TripCategorySpend,
  type TripMostExpensiveItem,
  type TripSummaryLine,
} from "../db/repositories/trips";
import { formatMoney } from "../utils/money";

const FINDING_ICON: Record<ReceiptFinding["kind"], string> = {
  "duplicate-charge": "copy-outline",
  "wrong-quantity": "duplicate-outline",
  "missing-discount": "pricetag-outline",
};

/**
 * Receipts attached to runs, newest first, with any overcharge against the
 * recorded shelf prices (icon + words, never color alone).
 */
export function ReceiptList({ receipts }: { receipts: readonly ReceiptSummaryLine[] }) {
  const t = useTokens();
  return (
    <View>
      <Text variant="title" className="mb-1 mt-6 min-h-12 py-3">
        Receipts
      </Text>
      {receipts.length === 0 ? (
        <Text variant="meta" tone="meta" className="mt-1">
          Attach a receipt photo from an active run to check what you paid against the shelf
          prices you recorded.
        </Text>
      ) : (
        receipts.map((receipt, index) => (
          <View
            key={receipt.id}
            className={`flex-row items-center gap-3 py-3 ${index === receipts.length - 1 ? "" : "border-b-2 border-line"}`}
          >
            <View className="flex-1">
              <Text>
                {receipt.capturedAt?.toLocaleDateString() ?? "Receipt"} · {receipt.lineCount} lines
              </Text>
              {receipt.overchargeMinor !== null && receipt.overchargeMinor > 0 ? (
                <View className="mt-0.5 flex-row items-center gap-1">
                  <Ionicons name="alert-circle-outline" size={14} color={t.cautionFg} />
                  <Text variant="meta" tone="caution" className="font-semibold">
                    {formatMoney({ amountMinor: receipt.overchargeMinor, currency: receipt.currency })}{" "}
                    over the shelf prices
                  </Text>
                </View>
              ) : null}
            </View>
            <Text className="font-semibold">
              {formatMoney({ amountMinor: receipt.totalMinor ?? 0, currency: receipt.currency })}
            </Text>
          </View>
        ))
      )}
    </View>
  );
}

export function TripDetailModal({
  trip,
  onClose,
}: {
  trip: TripSummaryLine;
  onClose: () => void;
}) {
  const db = getDatabase();
  const detail = getTripDetail(db, trip.id);
  const summary = getTripSummary(db, trip.id);
  const currency = trip.currency ?? getDefaultCurrency(db);
  const [notes, setNotes] = useState(detail?.notes ?? "");
  const [notesSaved, setNotesSaved] = useState(false);
  const findings = detail === null ? [] : detail.receipts.flatMap((receipt) => getReceiptFindings(db, receipt.id));

  if (detail === null || summary === null) {
    return (
      <FullScreenModal onClose={onClose}>
        <View className="flex-1 justify-center px-5">
          <Text tone="secondary">This run is no longer available.</Text>
          <View className="mt-6">
            <PrimaryButton label="Close" variant="secondary" onPress={onClose} />
          </View>
        </View>
      </FullScreenModal>
    );
  }

  const money = (amountMinor: number) => formatMoney({ amountMinor, currency });

  return (
    <FullScreenModal onClose={onClose}>
      <View className="flex-1 px-5 pt-6">
        <Text variant="display">{trip.storeName ?? "No store"}</Text>
        <Text tone="meta" className="mt-1">
          {trip.startedAt.toLocaleDateString()}
          {trip.endedAt !== null
            ? ` – ${trip.endedAt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
            : ""}
        </Text>

        <FlatList
          data={detail.lines}
          keyExtractor={(line) => line.id}
          className="mt-4 flex-1"
          ListEmptyComponent={<Text tone="meta">No purchases recorded.</Text>}
          ListHeaderComponent={
            <View>
              <RunSummary
                totalMinor={summary.totalMinor}
                currency={currency}
                savingsMinor={summary.totalSavingsMinor}
                overchargeMinor={summary.overchargeMinor}
                discrepancyCount={summary.pricingDiscrepancyCount}
                mostExpensive={summary.mostExpensiveItem}
                byCategory={summary.spendingByCategory}
                money={money}
              />
              {findings.length > 0 ? <FindingsBlock findings={findings} money={money} /> : null}
              <NotesBlock
                notes={notes}
                saved={notesSaved}
                onChange={(value) => {
                  setNotes(value);
                  setNotesSaved(false);
                }}
                onSave={() => {
                  setTripNotes(db, trip.id, notes);
                  setNotesSaved(true);
                }}
              />
              <Text variant="title" className="mb-1 mt-6 min-h-12 py-3">
                Items
              </Text>
            </View>
          }
          renderItem={({ item }) => (
            <View className="flex-row items-center gap-3 border-b-2 border-line py-3">
              <View className="flex-1">
                <Text>{item.productName}</Text>
                <Text variant="meta" tone="meta">
                  × {item.quantity}
                  {item.priceDiscrepancyMinor !== null && item.priceDiscrepancyMinor !== 0
                    ? ` · receipt ${item.priceDiscrepancyMinor > 0 ? "+" : "−"}${formatMoney({ amountMinor: Math.abs(item.priceDiscrepancyMinor), currency: item.currency })}`
                    : ""}
                </Text>
              </View>
              <Text>
                {formatMoney({ amountMinor: item.shelfPriceMinor * item.quantity, currency: item.currency })}
              </Text>
            </View>
          )}
        />

        <View className="flex-row items-baseline justify-between py-4">
          <Text tone="secondary">Total</Text>
          <Text variant="title" tone="brand">
            {money(detail.totalMinor)}
          </Text>
        </View>
        <View className="pb-4">
          <PrimaryButton label="Close" variant="secondary" onPress={onClose} />
        </View>
      </View>
    </FullScreenModal>
  );
}

function RunSummary({
  totalMinor,
  currency,
  savingsMinor,
  overchargeMinor,
  discrepancyCount,
  mostExpensive,
  byCategory,
  money,
}: {
  totalMinor: number;
  currency: string;
  savingsMinor: number;
  overchargeMinor: number;
  discrepancyCount: number;
  mostExpensive: TripMostExpensiveItem | null;
  byCategory: TripCategorySpend[];
  money: (amountMinor: number) => string;
}) {
  const t = useTokens();
  return (
    <View>
      <View className="mt-4 gap-2">
        {savingsMinor > 0 ? (
          <View className="flex-row items-center gap-2">
            <Ionicons name="trending-down" size={16} color={t.under} />
            <Text tone="under" className="font-semibold">
              Saved {money(savingsMinor)} against the shelf prices
            </Text>
          </View>
        ) : null}
        {overchargeMinor > 0 ? (
          <View className="flex-row items-center gap-2">
            <Ionicons name="trending-up" size={16} color={t.cautionFg} />
            <Text tone="caution" className="font-semibold">
              Overcharged {money(overchargeMinor)}
            </Text>
          </View>
        ) : null}
        {discrepancyCount > 0 ? (
          <Text tone="meta">
            {discrepancyCount} price discrepancy{discrepancyCount === 1 ? "" : "ies"} between shelf
            and receipt.
          </Text>
        ) : null}
        {mostExpensive !== null ? (
          <Text tone="meta">
            Most expensive: {mostExpensive.productName} × {mostExpensive.quantity} (
            {money(mostExpensive.lineTotalMinor)}).
          </Text>
        ) : null}
      </View>
      {byCategory.length > 1 || (byCategory.length === 1 && byCategory[0].categoryName !== null) ? (
        <View className="mt-4 rounded-2xl border-2 border-outline bg-card p-4">
          <Text variant="label" tone="secondary">
            By category
          </Text>
          {byCategory.map((bucket) => (
            <View key={bucket.categoryId ?? "none"} className="mt-2 flex-row items-baseline justify-between gap-3">
              <Text tone="secondary">{bucket.categoryName ?? "Uncategorized"}</Text>
              <Text className="font-semibold">
                {formatMoney({ amountMinor: bucket.totalMinor, currency })}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function FindingsBlock({ findings, money }: { findings: ReceiptFinding[]; money: (amountMinor: number) => string }) {
  const t = useTokens();
  return (
    <View className="mt-4">
      <Text variant="label" tone="secondary">
        Receipt check
      </Text>
      {findings.map((finding) => (
        <View key={finding.receiptLineId + finding.kind} className="mt-2 flex-row items-start gap-2">
          <Ionicons
            name={FINDING_ICON[finding.kind] as never}
            size={16}
            color={t.cautionFg}
            style={{ marginTop: 3 }}
          />
          <View className="flex-1">
            <Text variant="meta" className="font-semibold">
              {finding.message}
            </Text>
            {finding.amountMinor !== 0 ? (
              <Text variant="meta" tone="meta">
                {money(Math.abs(finding.amountMinor))}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

function NotesBlock({
  notes,
  saved,
  onChange,
  onSave,
}: {
  notes: string;
  saved: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
}) {
  return (
    <View className="mt-6">
      <Text variant="label" tone="secondary">
        Notes
      </Text>
      <AppTextInput
        value={notes}
        onChangeText={onChange}
        placeholder="Anything worth remembering about this run"
        multiline
        className="mt-2"
      />
      {saved ? (
        <Text variant="meta" tone="meta" className="mt-1">
          Saved.
        </Text>
      ) : (
        <View className="mt-2 self-start">
          <PrimaryButton label="Save note" variant="secondary" onPress={onSave} />
        </View>
      )}
    </View>
  );
}
