import React from "react";
import { Text } from "react-native";
import ReactTestRenderer from "react-test-renderer";
import { ShopWithItems } from "../src/modules/marketplace/components/ShopWithItems";
import { ThemeProvider } from "../src/theme";
import type { PublicShop } from "../src/modules/marketplace/services/marketplaceService";
import { PROJECT_ROOT, codeOnly, fs, path } from "./support/node";

/**
 * A TIDY HOME, AND A SWITCH THAT SAYS WHERE IT GOES (USER 2026-12-02).
 *
 *  - "home screen main shop ki main photo show kro bss jaise kfc ki — card
 *    bht messy": the list cards are the shop's picture and its name; the menu
 *    photos stay on the shop's page
 *  - "switch to rider button rider side wala color, or switch customer
 *    primary": the side menu's switch wears the colour of the half it opens
 */
const shop = {
  slug: "burger-hut", business_name: "Burger Hut", business_type: "food", rating: 4.5, reviews_count: 12,
  city: "Lahore", is_open_now: true, cover_url: "https://example.test/cover.jpg",
  preview_products: [1, 2, 3, 4].map((i) => ({ id: `p${i}`, name: `Dish ${i}`, price: "450", original_price: null, image: `https://example.test/${i}.jpg` })),
} as unknown as PublicShop;

async function card(pictureOnly: boolean) {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider>
        <ShopWithItems shop={shop} pictureOnly={pictureOnly} onOpen={jest.fn()} onItem={jest.fn()} />
      </ThemeProvider>,
    );
  });
  return tree;
}
const said = (t: ReactTestRenderer.ReactTestRenderer) => t.root.findAllByType(Text).map((n) => [].concat(n.props.children as never).join("")).join(" | ");

it("a list card is the shop's picture and name — no strip of menu photos", async () => {
  const tidy = await card(true);
  expect(said(tidy)).toContain("Burger Hut");
  expect(said(tidy)).not.toContain("Dish 1");
  await ReactTestRenderer.act(() => tidy.unmount());

  // The strip is still there for whoever asks for it.
  const full = await card(false);
  expect(said(full)).toContain("Dish 1");
  await ReactTestRenderer.act(() => full.unmount());
});

it("a shop with no cover photo shows no dish in its place", async () => {
  const noCover = { ...(shop as object), cover_url: null } as unknown as PublicShop;
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(
      <ThemeProvider>
        <ShopWithItems shop={noCover} pictureOnly onOpen={jest.fn()} onItem={jest.fn()} />
      </ThemeProvider>,
    );
  });
  const uris = tree.root.findAll((n) => typeof n.props.uri === "string").map((n) => n.props.uri as string);
  expect(uris.some((u) => /example\.test\/\d\.jpg/.test(u))).toBe(false);
  await ReactTestRenderer.act(() => tree.unmount());
});

it("the home list and the shops list both use the tidy card", () => {
  const read = (rel: string) => codeOnly(fs.readFileSync(path.join(PROJECT_ROOT, rel), "utf8"));
  expect(read("src/modules/marketplace/screens/CustomerHomeScreen.tsx")).toMatch(/<ShopWithItems shop=\{s\} pictureOnly/);
  expect(read("src/modules/marketplace/screens/MarketScreen.tsx")).toMatch(/<ShopWithItems\s+pictureOnly/);
});

it("the side menu's switch wears the colour of the half it opens", () => {
  const menu = codeOnly(fs.readFileSync(path.join(PROJECT_ROOT, "src/navigation/SideMenu.tsx"), "utf8"));
  // Riding → shopping's colour; shopping → the rider's.
  expect(menu).toMatch(/const switchGround = \(onShift \? meadowThemes : carmineThemes\)\[isDark \? "dark" : "light"\]\.primary;/);
  expect(menu).toMatch(/styles\.switcher, \{ backgroundColor: switchGround \}/);
});
