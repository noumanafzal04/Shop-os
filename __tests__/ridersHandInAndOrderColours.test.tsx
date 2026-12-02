import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { Text } from "react-native";
import { ThemeProvider } from "@cartze/core/theme/ThemeProvider";
import { SafeAreaProvider } from "react-native-safe-area-context";

/**
 * "AIK ORDER COMPLETE HUA PAISE ABHI RIDER K PAS HAIN — WO KISY DEGA? RECORD
 * KAISE HOGA?"
 *
 *  - the Riders list puts whoever is holding cash first
 *  - a hand-in short of what is owed cannot be recorded without a reason
 *  - when prepaid orders' fees outweigh the cash, the screen says the shop
 *    owes the rider, not the other way round
 *  - the order list is coloured by stage and filtered by day and payment
 */
const mockSettle = jest.fn(() => Promise.resolve({}));
let mockStatement: Record<string, unknown> = {};
jest.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
  useRoute: () => ({ params: { id: "r1", name: "Bilal" } }),
}));
jest.mock("../src/modules/riders/hooks/useRiders", () => ({
  useRiderStatement: () => mockStatement,
  useRiderSettlements: () => ({ data: [] }),
  useSettleRider: () => ({ mutateAsync: mockSettle, isPending: false }),
}));

import { holdingFirst } from "../src/modules/riders/screens/RidersScreen";
import { RiderSettleScreen } from "../src/modules/riders/screens/RiderSettleScreen";
import { cashWithRider, toneOf } from "../src/modules/orders/components/OrderCard";
import { queryFor } from "../src/modules/orders/screens/OrdersScreen";
import { PROJECT_ROOT, codeOnly, fs, path } from "./support/node";

const order = { id: "o1", order_number: "ORD-000020", total: "2100.00", delivery_fee: "100.00", payment_method: "cod", rider_self_claimed: false, delivered_at: "2026-12-02T10:00:00Z" };

async function mount() {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <ThemeProvider><RiderSettleScreen /></ThemeProvider>
      </SafeAreaProvider>,
    );
  });
  return tree;
}
const said = (t: ReactTestRenderer.ReactTestRenderer) => t.root.findAllByType(Text).map((n) => [].concat(n.props.children as never).join("")).join(" | ");
const button = (t: ReactTestRenderer.ReactTestRenderer) =>
  t.root.findAll((n) => typeof n.props.title === "string" && typeof n.props.onPress === "function" && /^(Cash received|Paid )/.test(n.props.title))[0];
const input = (t: ReactTestRenderer.ReactTestRenderer, label: RegExp) =>
  t.root.findAll((n) => typeof n.props.label === "string" && label.test(n.props.label) && typeof n.props.onChangeText === "function")[0];

test("whoever holds cash comes first", () => {
  const list = holdingFirst([
    { id: "a", name: "Ahmed", phone: null, is_active: true, unsettled_orders: 0, cash_in_hand: 0 },
    { id: "b", name: "Bilal", phone: null, is_active: true, unsettled_orders: 2, cash_in_hand: 4200 },
    { id: "c", name: "Chand", phone: null, is_active: true, unsettled_orders: 1, cash_in_hand: 900 },
  ]);
  expect(list.map((r) => r.id)).toEqual(["b", "c", "a"]);
});

test("a short hand-in cannot be recorded without saying why", async () => {
  mockStatement = { data: { rider: {}, orders: [order], cash_in_hand: 2100, rider_earned: 0, to_hand_in: 2100 }, isLoading: false, isError: false };
  const t = await mount();
  expect(said(t)).toContain("Bilal hands in");
  expect(said(t)).toContain("all of it comes to you");

  await act(async () => { input(t, /^Amount received/).props.onChangeText("2000"); });
  expect(button(t).props.disabled).toBe(true);
  await act(async () => { input(t, /^Why less/).props.onChangeText("Change given"); });
  expect(button(t).props.disabled).toBe(false);
  await act(async () => { await button(t).props.onPress(); });
  expect(mockSettle).toHaveBeenCalledWith({ amount_paid: 2000, note: "Change given" });
});

test("prepaid pool orders: the shop owes the rider and says so", async () => {
  mockStatement = { data: { rider: {}, orders: [{ ...order, payment_method: "transfer", rider_self_claimed: true }], cash_in_hand: 0, rider_earned: 100, to_hand_in: -100 }, isLoading: false, isError: false };
  const t = await mount();
  expect(said(t)).toContain("You owe Bilal");
  expect(button(t).props.title).toMatch(/^Paid .* to Bilal$/);
});

test("the list is coloured by stage and filtered by day and payment", () => {
  expect(toneOf("pending")).toBe("waiting");
  expect(toneOf("preparing")).toBe("working");
  expect(toneOf("out_for_delivery")).toBe("moving");
  expect(toneOf("completed")).toBe("done");
  expect(toneOf("cancelled")).toBe("cancelled");

  expect(queryFor("all", "yesterday", "cash_with_rider")).toEqual({ when: "yesterday", cash_with_rider: true });
  expect(queryFor("completed", "all", "transfer")).toEqual({ status: "completed", payment: "transfer" });
  expect(queryFor("all", "all", "all")).toEqual({});

  const base = { payment_method: "cod", delivered_at: "x", rider_id: "r", rider_settlement_id: null } as never;
  expect(cashWithRider(base)).toBe(true);
  expect(cashWithRider({ ...(base as object), rider_settlement_id: "s" } as never)).toBe(false);
  expect(cashWithRider({ ...(base as object), payment_method: "transfer" } as never)).toBe(false);
});

test("the day and payment filters are ChipBars, so they take only their height", () => {
  // "filter cutt rahy hoty partner app main": a bare horizontal ScrollView
  // took the list's room. ChipBar's own ScrollView is flexGrow 0.
  const screen = codeOnly(fs.readFileSync(path.join(PROJECT_ROOT, "src/modules/orders/screens/OrdersScreen.tsx"), "utf8"));
  expect(screen.match(/<ChipBar /g)?.length).toBe(2);
  expect(screen).not.toMatch(/<ScrollView/);
});
