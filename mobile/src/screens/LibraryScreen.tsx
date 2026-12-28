import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, Image, Pressable, ScrollView, View } from "react-native";
import { useFocusEffect, type RouteProp } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

import { ScreenContainer } from "../components/ScreenContainer";
import {
  AppTextInput,
  BottomSheet,
  Chip,
  EmptyState,
  Field,
  FullScreenModal,
  ListRow,
  PrimaryButton,
  Text,
} from "../components/ui";
import { getDatabase } from "../db/database";
import { ingestImage, pickProductPhoto, discardImage } from "../capture/images";
import { listCategories } from "../db/repositories/categories";
import {
  archiveProduct,
  getProductDetail,
  searchProducts,
  updateProduct,
  type ProductDetail,
  type ProductListItem,
} from "../db/repositories/products";
import { priceHistoryForProduct, getProductPriceStats } from "../db/repositories/prices";
import { getProductPurchaseStats } from "../db/repositories/products";
import { getImageRecord } from "../db/repositories/images";
import { getPriceAlert, removePriceAlert, setPriceAlert } from "../db/repositories/alerts";
import { getDefaultCurrency } from "../db/repositories/meta";
import type { RootStackParamList } from "../navigation/types";
import { useTokens } from "../theme/tokens";
import { formatMoney, parseMoney } from "../utils/money";
import { isProbablyBarcode } from "../utils/barcode";
import { unitPriceBaseLabel, unitPriceMinor } from "../utils/units";

type LibraryNavigation = NativeStackNavigationProp<RootStackParamList>;

export function LibraryScreen({
  navigation,
  route,
}: {
  navigation: LibraryNavigation;
  route: RouteProp<RootStackParamList, "Library">;
}) {
  const [query, setQuery] = useState("");
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [categoryId, setCategoryId] = useState<string | null>(null);
  const categories = listCategories(getDatabase());
  const [products, setProducts] = useState<ProductListItem[]>(() =>
    searchProducts(getDatabase(), ""),
  );
  // Home opens a specific product straight away.
  const [detail, setDetail] = useState<ProductDetail | null>(() =>
    route.params?.productId === undefined ? null : getProductDetail(getDatabase(), route.params.productId),
  );
  const [addOpen, setAddOpen] = useState(false);

  const refresh = useCallback(
    () =>
      setProducts(
        searchProducts(getDatabase(), query, {
          favoritesOnly: favoritesOnly || undefined,
          categoryId: categoryId ?? undefined,
        }),
      ),
    [query, favoritesOnly, categoryId],
  );
  useFocusEffect(refresh);

  const runSearch = (value: string) => {
    setQuery(value);
    setProducts(
      searchProducts(getDatabase(), value, {
        categoryId: categoryId ?? undefined,
        favoritesOnly: favoritesOnly || undefined,
      }),
    );
  };

  const setFilter = (next: { favoritesOnly?: boolean; categoryId?: string | null }) => {
    const nextFavorites = next.favoritesOnly ?? favoritesOnly;
    const nextCategory = next.categoryId === undefined ? categoryId : next.categoryId;
    setFavoritesOnly(nextFavorites);
    setCategoryId(nextCategory);
    setProducts(
      searchProducts(getDatabase(), query, {
        favoritesOnly: nextFavorites || undefined,
        categoryId: nextCategory ?? undefined,
      }),
    );
  };

  const t = useTokens();

  return (
    <ScreenContainer>
      <View className="flex-1 px-5 pt-4">
        <AppTextInput
          value={query}
          onChangeText={runSearch}
          placeholder="Search products and brands"
          accessibilityLabel="Search products and brands"
        />

        <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mt-2">
          <View className="flex-row">
            <Chip
              label="Favourites"
              selected={favoritesOnly}
              onPress={() => setFilter({ favoritesOnly: !favoritesOnly })}
            />
            {categories.map((category) => (
              <Chip
                key={category.id}
                label={category.name}
                selected={categoryId === category.id}
                onPress={() =>
                  setFilter({ categoryId: categoryId === category.id ? null : category.id })
                }
              />
            ))}
          </View>
        </ScrollView>

        <FlatList
          data={products}
          keyExtractor={(product) => product.id}
          className="mt-2 flex-1"
          contentContainerClassName="pb-4 flex-grow"
          keyboardShouldPersistTaps="handled"
          ListEmptyComponent={
            <EmptyState
              icon="library-outline"
              title={query.trim() === "" ? "Nothing here yet" : "No matches"}
              message={
                query.trim() === ""
                  ? "Products appear as you snap items and capture prices."
                  : "Try a shorter name or the brand."
              }
            />
          }
          renderItem={({ item, index }) => (
            <Pressable
              onPress={() => setDetail(getProductDetail(getDatabase(), item.id))}
              accessibilityRole="button"
              android_ripple={{ color: t.line }}
              className={`min-h-16 flex-row items-center gap-3 py-3 ${index === products.length - 1 ? "" : "border-b border-line"}`}
            >
              {item.photoImageId !== null ? <PhotoThumb imageId={item.photoImageId} /> : null}
              <View className="flex-1">
                <Text>{item.name}</Text>
                <Text variant="meta" tone="meta">
                  {[item.brand, item.categoryName].filter(Boolean).join(" · ") || "No details"}
                </Text>
              </View>
              {item.lastPriceMinor !== null ? (
                <Text className="font-semibold">
                  {formatMoney({ amountMinor: item.lastPriceMinor, currency: item.lastCurrency ?? "PHP" })}
                </Text>
              ) : null}
            </Pressable>
          )}
        />

        <View className="pb-4 pt-2">
          <PrimaryButton
            label="Add product"
            icon="add"
            variant="secondary"
            onPress={() => setAddOpen(true)}
          />
        </View>
      </View>

      {addOpen ? (
        <AddProductSheet
          onClose={() => setAddOpen(false)}
          onGo={(go) => {
            setAddOpen(false);
            go(navigation);
          }}
        />
      ) : null}

      {detail !== null ? (
        <ProductDetailModal
          detail={detail}
          onClose={() => {
            setDetail(null);
            refresh();
          }}
          onCapturePrice={(productId) => {
            setDetail(null);
            navigation.navigate("PriceCapture", { productId });
          }}
        />
      ) : null}
    </ScreenContainer>
  );
}

function PhotoThumb({ imageId }: { imageId: string }) {
  const uri = getImageRecord(getDatabase(), imageId)?.localUri ?? null;
  if (uri === null) {
    return null;
  }
  return <Image source={{ uri }} className="h-12 w-12 rounded-xl border-2 border-outline" />;
}

function ProductDetailModal({
  detail,
  onClose,
  onCapturePrice,
}: {
  detail: ProductDetail;
  onClose: () => void;
  onCapturePrice: (productId: string) => void;
}) {
  const prices = priceHistoryForProduct(getDatabase(), detail.product.id, 10);
  const product = detail.product;
  const [photoUri, setPhotoUri] = useState(
    product.photoImageId === null ? null : (getImageRecord(getDatabase(), product.photoImageId)?.localUri ?? null),
  );
  const [photoId, setPhotoId] = useState(product.photoImageId);
  const [photoBusy, setPhotoBusy] = useState(false);
  const replacePhoto = async () => {
    setPhotoBusy(true);
    try {
      const picked = await pickProductPhoto();
      if (picked !== null) {
        const db = getDatabase();
        const { record } = await ingestImage(db, picked);
        updateProduct(db, product.id, { photoImageId: record.id });
        // Nothing references the old photo any more: drop its row and files.
        if (photoId !== null) {
          discardImage(db, photoId);
        }
        setPhotoId(record.id);
        setPhotoUri(record.localUri ?? picked);
      }
    } finally {
      setPhotoBusy(false);
    }
  };
  const [shelfLife, setShelfLife] = useState(
    product.shelfLifeDays === null ? "" : String(product.shelfLifeDays),
  );
  const latestShelfLife = useRef(shelfLife);
  useEffect(() => {
    latestShelfLife.current = shelfLife;
  }, [shelfLife]);

  // Saved on blur and once more when the sheet closes, so typing then tapping
  // Close still persists. New pantry lots derive their use-by date from it.
  const persistShelfLife = (value: string, productId: string, currentDays: number | null) => {
    const days = Number.parseInt(value.trim(), 10);
    const next = Number.isFinite(days) && days > 0 ? days : null;
    if (next !== currentDays) {
      updateProduct(getDatabase(), productId, { shelfLifeDays: next });
    }
  };
  const productId = product.id;
  const currentShelfLifeDays = product.shelfLifeDays;
  useEffect(
    () => () => persistShelfLife(latestShelfLife.current, productId, currentShelfLifeDays),
    [productId, currentShelfLifeDays],
  );

  const alertCurrency = getDefaultCurrency(getDatabase());
  const alert = getPriceAlert(getDatabase(), product.id, alertCurrency);
  const [alertTarget, setAlertTarget] = useState(
    alert === undefined ? "" : (alert.targetMinor / 100).toFixed(2),
  );
  const persistAlert = (value: string) => {
    const trimmed = value.trim();
    if (trimmed === "") {
      if (alert !== undefined) {
        removePriceAlert(getDatabase(), alert.id);
      }
      return;
    }
    const { amountMinor } = parseMoney(trimmed, alertCurrency);
    if (amountMinor > 0) {
      setPriceAlert(getDatabase(), {
        productId: product.id,
        currency: alertCurrency,
        targetMinor: amountMinor,
      });
    }
  };

  const unitPrice =
    product.packageSize !== null
      ? unitPriceMinor(
          detail.lastPrice?.regularPriceMinor ?? 0,
          product.packageQuantity,
          product.packageSize,
          product.unit,
        )
      : null;

  return (
    <FullScreenModal onClose={onClose}>
      <View className="flex-1 px-5 pt-6">
        <View className="flex-row items-center gap-3">
          {photoUri !== null ? (
            <Image source={{ uri: photoUri }} className="h-24 w-24 rounded-2xl border-2 border-outline" />
          ) : null}
          <View className="flex-1">
            <Text variant="display">{product.name}</Text>
          </View>
        </View>
        <View className="mt-3">
          <PrimaryButton
            label={photoUri === null ? "Add photo" : "Replace photo"}
            icon="image-outline"
            variant="secondary"
            loading={photoBusy}
            onPress={() => void replacePhoto()}
          />
        </View>
        <Text tone="secondary" className="mt-1">
          {[product.brand, detail.category?.name]
            .filter((part): part is string => part !== null && part !== undefined)
            .join(" · ") || "No details yet"}
        </Text>
        {product.packageSize !== null ? (
          <Text tone="meta" className="mt-1">
            {product.packageQuantity !== null ? `${product.packageQuantity} × ` : ""}
            {product.packageSize} {product.unit ?? ""}
            {unitPrice !== null
              ? `, ${formatMoney({ amountMinor: unitPrice.minorPerDisplayUnit, currency: detail.lastPrice?.currency ?? "PHP" })} per ${unitPriceBaseLabel(unitPrice.baseUnit)}`
              : ""}
          </Text>
        ) : null}
        {detail.barcodes.length > 0 ? (
          <Text variant="meta" tone="meta" className="mt-2">
            {detail.barcodes.join(" · ")}
          </Text>
        ) : null}
        {product.notes !== null ? (
          <Text tone="secondary" className="mt-3">
            {product.notes}
          </Text>
        ) : null}

        <ProductStatsBlock productId={product.id} />

        <View className="mt-6">
          <Field label="Shelf life (days)" hint="Optional — new pantry lots get a use-by date from it">
            <AppTextInput
              value={shelfLife}
              onChangeText={setShelfLife}
              onBlur={() => persistShelfLife(shelfLife, product.id, product.shelfLifeDays)}
              onSubmitEditing={() => persistShelfLife(shelfLife, product.id, product.shelfLifeDays)}
              keyboardType="number-pad"
              placeholder="e.g. 7"
            />
          </Field>
          <Field label="Price alert" hint="Optional — tell me when it drops to this price">
            <AppTextInput
              value={alertTarget}
              onChangeText={setAlertTarget}
              onBlur={() => persistAlert(alertTarget)}
              onSubmitEditing={() => persistAlert(alertTarget)}
              keyboardType="decimal-pad"
              placeholder={`e.g. ${formatMoney({ amountMinor: detail.lastPrice?.regularPriceMinor ?? 0, currency: alertCurrency })}`}
            />
          </Field>
        </View>

        <Text variant="label" tone="secondary" className="mt-6">
          Price history
        </Text>
        <FlatList
          data={prices}
          keyExtractor={(price) => price.id}
          className="mt-1 flex-1"
          ListEmptyComponent={
            <Text tone="meta" className="mt-2">
              No prices captured yet.
            </Text>
          }
          renderItem={({ item }) => (
            <View className="flex-row items-center justify-between gap-3 border-b border-line py-3">
              <Text tone="secondary">
                {item.capturedAt.toLocaleDateString()}
                {item.promotionalPriceMinor !== null ? ", promo" : ""}
                {item.loyaltyPriceMinor !== null ? ", loyalty" : ""}
              </Text>
              <Text className="font-semibold">
                {formatMoney({ amountMinor: item.regularPriceMinor, currency: item.currency })}
              </Text>
            </View>
          )}
        />

        <View className="gap-3 pb-4 pt-3">
          <PrimaryButton label="Capture price" icon="pricetag-outline" onPress={() => onCapturePrice(product.id)} />
          <View className="flex-row gap-3">
            <View className="flex-1">
              <PrimaryButton
                label={product.isFavorite === 1 ? "Unfavorite" : "Favorite"}
                icon={product.isFavorite === 1 ? "star" : "star-outline"}
                variant="secondary"
                onPress={() => {
                  updateProduct(getDatabase(), product.id, {
                    isFavorite: product.isFavorite === 1 ? 0 : 1,
                  });
                  onClose();
                }}
              />
            </View>
            <View className="flex-1">
              <PrimaryButton
                label="Archive"
                icon="archive-outline"
                variant="danger"
                onPress={() => {
                  const photoImageId = product.photoImageId;
                  archiveProduct(getDatabase(), product.id);
                  // The repository tombstoned the photo row; drop its files too.
                  if (photoImageId !== null) {
                    discardImage(getDatabase(), photoImageId);
                  }
                  onClose();
                }}
              />
            </View>
          </View>
          <PrimaryButton label="Close" variant="secondary" onPress={onClose} />
        </View>
      </View>
    </FullScreenModal>
  );
}

function ProductStatsBlock({ productId }: { productId: string }) {
  const priceStats = getProductPriceStats(getDatabase(), productId);
  const purchaseStats = getProductPurchaseStats(getDatabase(), productId);
  if (priceStats === null && purchaseStats.purchaseCount === 0) {
    return null;
  }
  const currency = priceStats?.currency ?? "PHP";
  const row = (label: string, value: string) => (
    <View key={label} className="mt-2 flex-row items-baseline justify-between gap-3">
      <Text tone="secondary">{label}</Text>
      <Text className="font-semibold">{value}</Text>
    </View>
  );
  return (
    <View className="mt-6 rounded-2xl border-2 border-outline bg-card p-4">
      <Text variant="label" tone="secondary">
        History
      </Text>
      {priceStats !== null
        ? [
            row("Lowest", formatMoney({ amountMinor: priceStats.lowestPriceMinor, currency })),
            row("Highest", formatMoney({ amountMinor: priceStats.highestPriceMinor, currency })),
            row("Average", formatMoney({ amountMinor: priceStats.averagePriceMinor, currency })),
            row(
              "Best price",
              `${formatMoney({ amountMinor: priceStats.bestPriceMinor, currency })} on ${priceStats.bestPriceRecordedAt.toLocaleDateString()}`,
            ),
            priceStats.priceMovementMinor !== null
              ? row(
                  "Recent movement",
                  `${priceStats.priceMovementMinor > 0 ? "▲" : "▼"} ${formatMoney({ amountMinor: Math.abs(priceStats.priceMovementMinor), currency })}`,
                )
              : null,
          ]
        : null}
      {purchaseStats.purchaseCount > 0
        ? [
            row("Bought", `${purchaseStats.purchaseCount}×`),
            row("Average quantity", String(purchaseStats.averageQuantity)),
            purchaseStats.averageDaysBetweenPurchases !== null
              ? row("About every", `${purchaseStats.averageDaysBetweenPurchases} days`)
              : null,
            purchaseStats.lastPurchasedAt !== null
              ? row("Last bought", purchaseStats.lastPurchasedAt.toLocaleDateString())
              : null,
            purchaseStats.favoriteStoreName !== null
              ? row("Favourite store", purchaseStats.favoriteStoreName)
              : null,
          ]
        : null}
    </View>
  );
}

/**
 * The ways to add a product without snapping it (snapping is the center tab):
 * scan a barcode live, type one, or add a product that has none.
 */
function AddProductSheet({
  onClose,
  onGo,
}: {
  onClose: () => void;
  onGo: (go: (navigation: LibraryNavigation) => void) => void;
}) {
  const [barcode, setBarcode] = useState("");
  const typed = barcode.trim();
  const valid = isProbablyBarcode(typed);
  const lookUp = () => {
    if (valid) {
      onGo((navigation) => navigation.navigate("ProductResolve", { barcode: typed }));
    }
  };
  return (
    <BottomSheet onClose={onClose}>
      <Text variant="title">Add product</Text>
      <ListRow
        icon="scan-outline"
        title="Scan barcode live"
        detail="Then photograph or type the price"
        onPress={() => onGo((navigation) => navigation.navigate("Scanner"))}
      />
      <ListRow
        icon="create-outline"
        title="Add product without barcode"
        onPress={() => onGo((navigation) => navigation.navigate("ManualProduct", {}))}
        last
      />
      <View className="mt-4">
        <Field label="Type a barcode" hint={typed !== "" && !valid ? "Enter a valid barcode (6–14 digits)" : undefined}>
          <View className="flex-row gap-2">
            <View className="flex-1">
              <AppTextInput
                value={barcode}
                onChangeText={setBarcode}
                keyboardType="number-pad"
                placeholder="e.g. 4800017234567"
                onSubmitEditing={lookUp}
              />
            </View>
            <PrimaryButton label="Look up" variant="secondary" disabled={!valid} onPress={lookUp} />
          </View>
        </Field>
      </View>
    </BottomSheet>
  );
}
