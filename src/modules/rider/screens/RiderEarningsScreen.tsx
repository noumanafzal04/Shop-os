import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import {
  BanknoteIcon,
  BoxIcon,
  StorefrontIcon,
  WalletIcon,
} from "../../../common/ui/icons";
import { SafeScreen } from "../../../common/ui/SafeScreen";
import { SideMenu } from "../../../navigation/SideMenu";
import { ScreenHeader } from "../../../common/ui/ScreenHeader";
import { LoadFailed } from "../../../common/ui/LoadFailed";
import { SkeletonListRow } from "../../../common/ui/Skeleton";
import { money } from "../../../common/format";
import { radius, spacing, type ThemeColors, typography, useColors } from "../../../theme";
import { useRiderEarnings, useRiderHandIns } from "../hooks/useRider";

/**
 * What a rider earned, and what they are still holding.
 *
 * ── Two numbers that must never be added together ────────────────────
 *
 * EARNED is the delivery fee on jobs done in the chosen period — the rider's
 * money.
 *
 * CASH IN HAND is the shop's money, sitting in the rider's pocket because
 * somebody paid at the door. It ignores the period on purpose: "what am I
 * holding" is a fact about right now, and a rider looking at last month must
 * not be told they owe nothing.
 *
 * They are shown apart, worded apart, and coloured apart, because a rider who
 * reads the second as income spends it.
 */

type Range = "today" | "week" | "month";

const RANGES: { key: Range; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "week", label: "7 days" },
  { key: "month", label: "This month" },
];

function boundsFor(range: Range): { from: string; to: string } {
  const now = new Date();
  const iso = (d: Date) => d.toISOString().slice(0, 10);

  if (range === "today") return { from: iso(now), to: iso(now) };
  if (range === "week") {
    const from = new Date(now);
    from.setDate(from.getDate() - 6);
    return { from: iso(from), to: iso(now) };
  }
  return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: iso(now) };
}

export function RiderEarningsScreen() {
  const c = useColors();
  const styles = React.useMemo(() => makeStyles(c), [c]);
  const [range, setRange] = React.useState<Range>("today");
  const [menu, setMenu] = React.useState(false);
  const { from, to } = boundsFor(range);
  const earnings = useRiderEarnings(from, to);
  const handIns = useRiderHandIns();

  return (
    <SafeScreen edges={["top", "bottom"]}>
      <ScreenHeader
        title="Earnings"
        subtitle="Your money, and the shop's"
        onMenu={() => setMenu(true)}
      />
      <SideMenu visible={menu} onClose={() => setMenu(false)} />

      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.tabs}>
          {RANGES.map((r) => {
            const on = range === r.key;
            return (
              <Pressable
                key={r.key}
                style={[styles.tab, on && styles.tabOn]}
                accessibilityRole="button"
                accessibilityState={{ selected: on }}
                onPress={() => setRange(r.key)}
              >
                <Text style={[styles.tabText, on && styles.tabTextOn]}>{r.label}</Text>
              </Pressable>
            );
          })}
        </View>

        {earnings.isError ? (
          <LoadFailed
            what="your earnings"
            error={earnings.error}
            onRetry={() => earnings.refetch()}
            retrying={earnings.isFetching}
          />
        ) : earnings.isLoading ? (
          <View style={styles.skeletons}>
            {[0, 1, 2].map((i) => (
              <SkeletonListRow key={i} />
            ))}
          </View>
        ) : (
          <>
            {/* ── Yours ─────────────────────────────────────────────── */}
            <View style={styles.hero}>
              <WalletIcon size={20} color={c.onPrimary} />
              <Text style={styles.heroValue}>{money(earnings.data?.earned ?? 0)}</Text>
              <Text style={styles.heroLabel}>
                Earned from {earnings.data?.deliveries ?? 0} deliver
                {(earnings.data?.deliveries ?? 0) === 1 ? "y" : "ies"}
              </Text>
            </View>

            {/* ── Theirs ────────────────────────────────────────────── */}
            <View style={styles.cash}>
              <View style={styles.cashHead}>
                <BanknoteIcon size={18} color={c.onWarmSoft} />
                <Text style={styles.cashTitle}>Cash in hand</Text>
                <Text style={styles.cashValue}>{money(earnings.data?.cash_in_hand ?? 0)}</Text>
              </View>
              <Text style={styles.cashHint}>
                {(earnings.data?.cash_in_hand ?? 0) > 0 || (earnings.data?.owed_to_you ?? 0) > 0
                  ? handBackLine(earnings.data!)
                  : "You are not holding anybody's cash. Everything has been settled."}
              </Text>
            </View>

            {(earnings.data?.by_shop.length ?? 0) > 0 && (
              <>
                <Text style={styles.caption}>Owed to each shop</Text>
                <View style={styles.card}>
                  {earnings.data!.by_shop.map((s, i) => (
                    <View
                      key={`${s.shop}-${i}`}
                      style={[styles.shop, i < earnings.data!.by_shop.length - 1 && styles.shopDivided]}
                    >
                      <StorefrontIcon size={16} color={c.textMuted} />
                      <View style={styles.shopCopy}>
                        <Text style={styles.shopName} numberOfLines={1}>
                          {s.shop ?? "Shop"}
                        </Text>
                        <Text style={styles.shopMeta}>
                          {s.orders} order{s.orders === 1 ? "" : "s"}
                        </Text>
                      </View>
                      <Text style={styles.shopCash}>{money(s.cash)}</Text>
                    </View>
                  ))}
                </View>
              </>
            )}

            <View style={styles.note}>
              <BoxIcon size={15} color={c.textMuted} />
              <Text style={styles.noteText}>
                A shop settles with you from their own screen. Once they do, the amount above drops
                and what you earned stays.
              </Text>
            </View>

            {/* YOUR RECEIPTS — every hand-in a shop recorded, so "I gave it to
                them" is on your phone, not only in somebody's memory. */}
            {(handIns.data?.length ?? 0) > 0 && (
              <>
                <Text style={styles.caption}>Handed in</Text>
                <View style={styles.card} testID="hand-ins">
                  {handIns.data!.slice(0, 10).map((h, i) => (
                    <View key={h.id} style={[styles.shop, i < Math.min(handIns.data!.length, 10) - 1 && styles.shopDivided]}>
                      <View style={styles.shopCopy}>
                        <Text style={styles.shopName} numberOfLines={1}>{handInLine(h)}</Text>
                        <Text style={styles.shopMeta}>
                          {h.settled_at ? new Date(h.settled_at).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : ""}
                          {h.recorded_by ? ` · recorded by ${h.recorded_by}` : ""}
                          {h.short_by > 0 ? ` · short ${money(h.short_by)}${h.note ? ` (${h.note})` : ""}` : ""}
                        </Text>
                      </View>
                    </View>
                  ))}
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
    </SafeScreen>
  );
}

const makeStyles = (c: ThemeColors) =>
  StyleSheet.create({
    body: { padding: spacing.md, paddingBottom: spacing.xxl, gap: spacing.sm },

    tabs: {
      flexDirection: "row",
      backgroundColor: c.surfaceAlt,
      borderRadius: 14,
      padding: 3,
      gap: 3,
    },
    tab: { flex: 1, alignItems: "center", paddingVertical: 8, borderRadius: 11 },
    tabOn: { backgroundColor: c.surface },
    tabText: { ...typography.small, color: c.textMuted, fontWeight: "600" },
    tabTextOn: { color: c.text, fontWeight: "800" },

    hero: {
      backgroundColor: c.primary,
      borderRadius: radius.lg,
      padding: spacing.lg,
      alignItems: "center",
      gap: 4,
    },
    heroValue: { ...typography.display, color: c.onPrimary, fontSize: 28, lineHeight: 34 },
    heroLabel: { ...typography.small, color: c.brand[100] },

    cash: {
      backgroundColor: c.warmSoft,
      borderWidth: 1,
      borderColor: c.warm,
      borderRadius: radius.lg,
      padding: spacing.md,
      gap: 6,
    },
    cashHead: { flexDirection: "row", alignItems: "center", gap: 8 },
    cashTitle: { ...typography.label, color: c.onWarmSoft, flex: 1, fontSize: 14, lineHeight: 18 },
    cashValue: { ...typography.h3, color: c.onWarmSoft, fontSize: 18, lineHeight: 24 },
    cashHint: { ...typography.tiny, color: c.onWarmSoft, lineHeight: 16, opacity: 0.85 },

    caption: {
      ...typography.tiny,
      color: c.textMuted,
      fontWeight: "700",
      marginTop: spacing.sm,
    },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: c.border,
      overflow: "hidden",
    },
    shop: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
      paddingHorizontal: spacing.md,
      paddingVertical: 12,
    },
    shopDivided: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: c.border },
    shopCopy: { flex: 1, gap: 1 },
    shopName: { ...typography.body, color: c.text, fontSize: 15, lineHeight: 22, fontWeight: "500" },
    shopMeta: { ...typography.tiny, color: c.textMuted },
    shopCash: { ...typography.label, color: c.text, fontSize: 15, lineHeight: 22 },

    skeletons: { gap: spacing.sm, marginTop: spacing.sm },

    note: {
      flexDirection: "row",
      gap: 8,
      alignItems: "flex-start",
      marginTop: spacing.sm,
      paddingHorizontal: 2,
    },
    noteText: { ...typography.tiny, color: c.textMuted, flex: 1, lineHeight: 16 },
  });

/**
 * WHAT TO HAND BACK, said once and exactly. A pool rider keeps the delivery
 * fees, so the shops are owed less than the cash in the pocket — the rider
 * needs that number, not the gross they then have to work out at the counter.
 */
/** One receipt, in words: what changed hands and with which shop. */
export function handInLine(h: { amount_paid: number; shop: string | null; orders_count: number }): string {
  const shop = h.shop ?? "a shop";
  const orders = `${h.orders_count} ${h.orders_count === 1 ? "order" : "orders"}`;
  return h.amount_paid < 0 ? `${shop} paid you ${money(-h.amount_paid)} · ${orders}` : `Gave ${money(h.amount_paid)} to ${shop} · ${orders}`;
}

export function handBackLine(e: { cash_in_hand: number; to_hand_in?: number; owed_to_you?: number; cash_orders: number }): string {
  const orders = `${e.cash_orders} cash order${e.cash_orders === 1 ? "" : "s"}`;
  const back = e.to_hand_in ?? e.cash_in_hand;
  // Prepaid (transfer) orders carried from the pool: nothing collected, so the
  // shops owe the rider the fee — more than the cash they hold, here.
  if (back < 0) {
    return `The shops owe you ${money(-back)} in delivery fees on orders paid by transfer — they pay it when they settle.`;
  }
  const kept = Math.round((e.cash_in_hand - back) * 100) / 100;
  return kept > 0
    ? `From ${orders}. Hand ${money(back)} back to the shops — the other ${money(kept)} is your delivery fees.`
    : `From ${orders}. This is the shop's money — hand it back and they will mark it settled.`;
}
