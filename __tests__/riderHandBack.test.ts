import { handBackLine, handInLine } from "../src/modules/rider/screens/RiderEarningsScreen";

/**
 * A POOL RIDER IS TOLD WHAT GOES BACK, not just what is in the pocket.
 * Found by the end-to-end run: the shop's statement said "to hand in" and the
 * rider's own screen only had the gross.
 */
describe("the rider's hand-back line", () => {
  it("names what goes back and what is the rider's fee", () => {
    const line = handBackLine({ cash_in_hand: 4949.6, to_hand_in: 4709.6, cash_orders: 2 });
    expect(line).toContain("4,709.60");
    expect(line).toContain("240");
    expect(line).toContain("2 cash orders");
  });

  it("says it is all the shop's when the rider keeps no fee", () => {
    expect(handBackLine({ cash_in_hand: 2000, to_hand_in: 2000, cash_orders: 1 })).toMatch(/shop's money/);
  });

  it("falls back to the gross for a server that sends no hand-back figure", () => {
    expect(handBackLine({ cash_in_hand: 2000, cash_orders: 1 })).toMatch(/shop's money/);
  });

  it("says the shops owe the rider when transfer orders' fees outweigh the cash", () => {
    const line = handBackLine({ cash_in_hand: 0, to_hand_in: -100, owed_to_you: 100, cash_orders: 0 });
    expect(line).toMatch(/shops owe you/);
    expect(line).toContain("100");
  });

  it("reads each receipt as what changed hands, and with which shop", () => {
    expect(handInLine({ amount_paid: 2000, shop: "Lahori Karahi", orders_count: 2 })).toMatch(/^Gave Rs 2,000 to Lahori Karahi · 2 orders$/);
    expect(handInLine({ amount_paid: -100, shop: "Lahori Karahi", orders_count: 1 })).toMatch(/^Lahori Karahi paid you Rs 100 · 1 order$/);
  });
});
