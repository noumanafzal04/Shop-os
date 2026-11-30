import React from "react";
import ReactTestRenderer, { act } from "react-test-renderer";
import { ThemeProvider } from "@cartze/core/theme/ThemeProvider";
import { SafeAreaProvider } from "react-native-safe-area-context";

/**
 * THE SHOP'S OWN DELIVERY RULES, ON THE PHONE.
 *
 * A shopkeeper works from the partner app, and the transfer account, the
 * below-minimum choice and the per-km fee were only on the web panel. They
 * are read from the shop's settings and saved back as they were chosen.
 */
const mockSave = jest.fn(() => Promise.resolve({}));
jest.mock("@react-navigation/native", () => ({ useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }) }));
// ONE object, as react-query hands back: a fresh one each render re-runs the
// screen's fill effect for ever.
const mockSettings = {
  data: { pickup_enabled: true, delivery_enabled: true, min_order_amount: 800, below_minimum: "refuse", delivery_fee_per_km: 20, delivery_fee_base_km: 3, transfer_details: "JazzCash 0300 1234567" },
  isLoading: false, isError: false, refetch: () => {},
};
jest.mock("../src/modules/shop/hooks/useShop", () => ({
  useShopSettings: () => mockSettings,
  useSaveSettings: () => ({ mutateAsync: mockSave, isPending: false }),
}));

import { ShopScreen } from "../src/modules/shop/screens/ShopScreen";

test("the rules are read from the shop and saved back as chosen", async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(
      <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, left: 0, right: 0, bottom: 0 } }}>
        <ThemeProvider><ShopScreen /></ThemeProvider>
      </SafeAreaProvider>,
    );
  });

  const input = (label: string) => tree.root.findAll((n) => n.props.label === label && typeof n.props.onChangeText === "function")[0];
  expect(input("Take payment by transfer").props.value).toBe("JazzCash 0300 1234567");
  expect(input("Extra per km").props.value).toBe("20");

  const fee = tree.root.findAll((n) => n.props.accessibilityRole === "radio" && n.props.children === "Charge a small order fee")[0];
  expect(tree.root.findAll((n) => n.props.accessibilityRole === "radio" && n.props.children === "Refuse the order")[0].props.accessibilityState).toEqual({ checked: true });
  await act(async () => { fee.props.onPress(); });
  await act(async () => { input("Take payment by transfer").props.onChangeText("  "); });

  const saveButton = tree.root.findAll((n) => n.props.title === "Save settings" && typeof n.props.onPress === "function")[0];
  await act(async () => { await saveButton.props.onPress(); });
  expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ below_minimum: "fee", transfer_details: null, delivery_fee_per_km: 20 }));
});
