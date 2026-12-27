import { Text } from "react-native";
import { act, create, type ReactTestInstance, type ReactTestRenderer } from "react-test-renderer";

import { InventoryScreen } from "../InventoryScreen";
import { addPantryLot, listPantry } from "../../db/repositories/pantry";
import { createProduct } from "../../db/repositories/products";
import { createTestDb } from "../../db/test-helpers";
import type { Db } from "../../db/types";

/**
 * Screen-level checks for the inventory list: the real migrated schema on
 * better-sqlite3, swapped in for the app's expo-sqlite handle.
 */
let mockDb: Db;

jest.mock("../../db/database", () => ({
  getDatabase: () => mockDb,
}));

jest.mock("@expo/vector-icons", () => ({
  // Icon fonts need expo-asset, which is not part of the jest environment.
  Ionicons: () => null,
}));

jest.mock("@react-navigation/native", () => ({
  useFocusEffect: (effect: () => void) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { useEffect } = require("react") as typeof import("react");
    useEffect(effect, [effect]);
  },
}));

function flatText(node: unknown): string {
  if (node === null || node === undefined || typeof node === "boolean") {
    return "";
  }
  if (Array.isArray(node)) {
    return node.map(flatText).join("");
  }
  return typeof node === "string" || typeof node === "number" ? String(node) : "";
}

function screenText(renderer: ReactTestRenderer): string {
  return renderer.root
    .findAllByType(Text)
    .map((node) => flatText(node.props.children))
    .join(" | ");
}

function byLabel(renderer: ReactTestRenderer, label: string): ReactTestInstance | undefined {
  return renderer.root.findAll((node) => node.props.accessibilityLabel === label)[0];
}

describe("InventoryScreen", () => {
  beforeEach(() => {
    mockDb = createTestDb();
  });

  it("lists products with a loose count and chips only dated lots", () => {
    const milk = createProduct(mockDb, { name: "Milk 1L" });
    const rice = createProduct(mockDb, { name: "Rice 5kg" });
    addPantryLot(mockDb, { productId: milk.id, quantity: 2, expiresAt: new Date(2026, 2, 12) });
    addPantryLot(mockDb, { productId: rice.id, quantity: 1 });

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<InventoryScreen />);
    });

    const shown = screenText(renderer);
    expect(shown).toContain("Milk 1L");
    expect(shown).toContain("About 2 left");
    expect(shown).toContain("About 1 left");
    expect(shown.match(/use by/gi)).toHaveLength(1);
    act(() => renderer.unmount());
  });

  it("consumes one unit when a line is tapped", () => {
    const milk = createProduct(mockDb, { name: "Milk 1L" });
    addPantryLot(mockDb, { productId: milk.id, quantity: 2 });

    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<InventoryScreen />);
    });

    const row = byLabel(renderer, "Use one Milk 1L");
    expect(row).toBeDefined();
    act(() => {
      row!.props.onPress();
    });

    expect(listPantry(mockDb)[0].totalQuantity).toBe(1);
    expect(screenText(renderer)).toContain("About 1 left");
    act(() => renderer.unmount());
  });

  it("shows the empty state when nothing is in the pantry", () => {
    let renderer!: ReactTestRenderer;
    act(() => {
      renderer = create(<InventoryScreen />);
    });
    expect(screenText(renderer)).toContain("Nothing in the pantry");
    act(() => renderer.unmount());
  });
});
