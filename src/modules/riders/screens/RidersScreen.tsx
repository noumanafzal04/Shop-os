import React from "react";
import { FlatList, RefreshControl, StyleSheet, Text, View } from "react-native";
import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { SafeScreen } from "@cartze/core/ui/SafeScreen";
import { ScreenHeader } from "@cartze/core/ui/ScreenHeader";
import { LoadFailed } from "@cartze/core/ui/LoadFailed";
import { Skeleton } from "@cartze/core/ui/Skeleton";
import { EmptyState } from "@cartze/core/ui/EmptyState";
import { Touchable } from "@cartze/core/ui/Touchable";
import { money } from "@cartze/core/format";
import { ChevronRightIcon, MotorcycleIcon } from "@cartze/core/ui/icons";
import { spacing, typography, useColors, type ThemeColors } from "@cartze/core/theme";
import { useShopRiders } from "../hooks/useRiders";
import type { ShopRider } from "../services/ridersService";
import type { MoneyStackParamList } from "../../../navigation/types";

/**
 * WHO IS HOLDING THE SHOP'S CASH.
 *
 * "aik order complete hua paise abhi rider k pas hain wo kisy dega? record
 * kaise hoga?" — a cash-on-delivery order completes with the money in the
 * rider's pocket. This list puts the riders holding cash first, with how much
 * and for how many orders, and each row opens the hand-in. Until now the
 * phone had no way to see it at all; only the web panel did.
 */
export function holdingFirst(riders: ShopRider[]): ShopRider[] {
  return [...riders].sort((a, b) => (b.cash_in_hand ?? 0) - (a.cash_in_hand ?? 0) || (b.unsettled_orders ?? 0) - (a.unsettled_orders ?? 0) || a.name.localeCompare(b.name));
}

export function RidersScreen() {
  const c = useColors();
  const s = styles(c);
  const nav = useNavigation<NativeStackNavigationProp<MoneyStackParamList>>();
  const { data, isLoading, isError, error, refetch, isRefetching } = useShopRiders();
  const riders = holdingFirst(data ?? []);
  const total = riders.reduce((sum, r) => sum + (r.cash_in_hand ?? 0), 0);

  return (
    <SafeScreen edges={["top"]}>
      <ScreenHeader title="Riders & cash" onBack={() => nav.goBack()} />
      {isLoading ? (
        <View style={s.body}>
          <Skeleton height={84} borderRadius={18} />
          <Skeleton height={72} borderRadius={18} />
          <Skeleton height={72} borderRadius={18} />
        </View>
      ) : isError ? (
        <LoadFailed what="your riders" error={error} onRetry={() => void refetch()} />
      ) : (
        <FlatList
          data={riders}
          keyExtractor={(r) => r.id}
          contentContainerStyle={s.body}
          refreshControl={<RefreshControl refreshing={isRefetching} onRefresh={() => refetch()} />}
          ListHeaderComponent={
            <View style={[s.total, total > 0 ? s.totalHot : null]} testID="cash-out-there">
              <Text style={s.totalLabel}>Cash with riders</Text>
              <Text style={s.totalValue}>{money(total)}</Text>
              <Text style={s.totalHint}>
                {total > 0 ? "Tap a rider when they hand it in — it is recorded and they get a receipt." : "Every rider has handed in. Nothing is out."}
              </Text>
            </View>
          }
          ListEmptyComponent={
            <EmptyState icon={MotorcycleIcon} title="No riders yet" message="Add riders on the web panel, or turn on platform riders in Shop settings." />
          }
          renderItem={({ item: r }) => {
            const holding = (r.cash_in_hand ?? 0) > 0;
            const owedTo = !holding && (r.unsettled_orders ?? 0) > 0;
            return (
              <Touchable
                style={[s.row, holding ? s.rowHolding : owedTo ? s.rowOwed : null]}
                accessibilityRole="button"
                accessibilityLabel={`${r.name}${holding ? `, holding ${money(r.cash_in_hand)}` : ""}`}
                onPress={() => nav.navigate("RiderSettle", { id: r.id, name: r.name })}
              >
                <View style={s.who}>
                  <Text style={s.name} numberOfLines={1}>{r.name}</Text>
                  <Text style={s.meta} numberOfLines={1}>
                    {holding
                      ? `${r.unsettled_orders} cash ${r.unsettled_orders === 1 ? "order" : "orders"} not handed in`
                      : owedTo
                        ? "Delivery fees owed to them"
                        : r.is_online ? "Online · nothing to hand in" : "Nothing to hand in"}
                  </Text>
                </View>
                {holding ? <Text style={s.amount}>{money(r.cash_in_hand)}</Text> : null}
                <ChevronRightIcon size={18} color={c.textMuted} />
              </Touchable>
            );
          }}
        />
      )}
    </SafeScreen>
  );
}

const styles = (c: ThemeColors) =>
  StyleSheet.create({
    body: { padding: spacing.md, gap: spacing.sm },
    total: { padding: spacing.md, borderRadius: 18, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, marginBottom: spacing.sm },
    totalHot: { borderColor: c.warning },
    totalLabel: { ...typography.small, color: c.textSecondary },
    totalValue: { ...typography.display, fontSize: 28, color: c.text },
    totalHint: { ...typography.small, color: c.textSecondary, marginTop: 2 },
    row: {
      flexDirection: "row",
      alignItems: "center",
      gap: spacing.sm,
      padding: spacing.md,
      borderRadius: 16,
      backgroundColor: c.surface,
      borderWidth: 1,
      borderColor: c.border,
      borderLeftWidth: 5,
    },
    rowHolding: { borderLeftColor: c.warning },
    rowOwed: { borderLeftColor: c.success },
    who: { flex: 1 },
    name: { ...typography.body, color: c.text, fontWeight: "700" },
    meta: { ...typography.small, color: c.textSecondary },
    amount: { ...typography.body, color: c.text, fontWeight: "800" },
  });
