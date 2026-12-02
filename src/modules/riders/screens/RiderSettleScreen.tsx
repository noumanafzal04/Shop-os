import React, { useState } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import { SafeScreen } from "@cartze/core/ui/SafeScreen";
import { ScreenHeader } from "@cartze/core/ui/ScreenHeader";
import { LoadFailed } from "@cartze/core/ui/LoadFailed";
import { Skeleton } from "@cartze/core/ui/Skeleton";
import { AppButton } from "@cartze/core/ui/AppButton";
import { AppTextInput } from "@cartze/core/ui/AppTextInput";
import { toast } from "@cartze/core/ui/toast";
import { ApiError } from "@cartze/core/types/api";
import { money } from "@cartze/core/format";
import { spacing, typography, useColors, type ThemeColors } from "@cartze/core/theme";
import { useRiderSettlements, useRiderStatement, useSettleRider } from "../hooks/useRiders";
import type { MoneyStackParamList } from "../../../navigation/types";

/**
 * ONE RIDER'S HAND-IN.
 *
 *   what they hold     the cash orders delivered and not handed in
 *   whose fee          a pool rider keeps their delivery fee; the shop's own
 *                      rider hands in all of it (the fee is the shop's income)
 *   what comes in      the figure to count — or, when prepaid orders' fees
 *                      outweigh the cash, what the shop pays the rider
 *   received           one press records it, the drawer hears it, and the
 *                      rider gets a receipt on their phone. Less than owed
 *                      needs a note — the server refuses it without one.
 *   before             every earlier hand-in, with who recorded it
 */
export function RiderSettleScreen() {
  const c = useColors();
  const s = styles(c);
  const nav = useNavigation();
  const { id, name } = useRoute<RouteProp<MoneyStackParamList, "RiderSettle">>().params;
  const statement = useRiderStatement(id);
  const history = useRiderSettlements(id);
  const settle = useSettleRider(id);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");

  const st = statement.data;
  const owed = st?.to_hand_in ?? 0;
  const typed = amount.trim() === "" ? null : Number(amount);
  const short = typed !== null && owed > 0 && typed < owed;
  const nothing = (st?.orders.length ?? 0) === 0;

  async function record() {
    try {
      await settle.mutateAsync({
        ...(typed !== null && owed > 0 ? { amount_paid: typed } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      });
      toast.success(owed >= 0 ? `Recorded — ${name} gets a receipt` : `Recorded — fees paid to ${name}`);
      setAmount("");
      setNote("");
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Could not record it");
    }
  }

  return (
    <SafeScreen edges={["top"]}>
      <ScreenHeader title={name} onBack={() => nav.goBack()} />
      {statement.isLoading ? (
        <View style={s.body}>
          <Skeleton height={140} borderRadius={18} />
          <Skeleton height={200} borderRadius={18} />
        </View>
      ) : statement.isError ? (
        <LoadFailed what="this rider's cash" error={statement.error} onRetry={() => void statement.refetch()} />
      ) : (
        <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
          <View style={[s.card, owed > 0 ? s.cardHot : owed < 0 ? s.cardOwed : null]} testID="hand-in">
            <Text style={s.label}>{owed < 0 ? `You owe ${name}` : `${name} hands in`}</Text>
            <Text style={s.big}>{money(Math.abs(owed))}</Text>
            <Text style={s.hint}>
              {nothing
                ? "Nothing to hand in — every order is settled."
                : owed < 0
                  ? "Orders paid by transfer: they collected nothing, so their delivery fees are paid to them from the till."
                  : (st?.rider_earned ?? 0) > 0
                    ? `Collected ${money(st?.cash_in_hand ?? 0)}; ${money(st?.rider_earned ?? 0)} is their own delivery fees (platform rider), so ${money(owed)} comes to you.`
                    : `Collected ${money(st?.cash_in_hand ?? 0)} — delivery fees on these orders are the shop's, so all of it comes to you.`}
            </Text>
          </View>

          {!nothing && (
            <View style={s.card}>
              <Text style={s.section}>Orders</Text>
              {st!.orders.map((o) => (
                <View key={o.id} style={s.line}>
                  <Text style={s.lineText}>{o.order_number}</Text>
                  <Text style={s.lineText}>{o.payment_method === "cod" ? money(o.total) : `Fee ${money(o.delivery_fee)}`}</Text>
                </View>
              ))}

              {owed > 0 && (
                <>
                  <AppTextInput
                    label="Amount received (leave empty if all of it)"
                    placeholder={String(owed)}
                    value={amount}
                    onChangeText={setAmount}
                    keyboardType="numeric"
                  />
                  <AppTextInput
                    label={short ? "Why less? (needed)" : "Note (optional)"}
                    placeholder={short ? "e.g. change given to the customer" : "Evening count"}
                    value={note}
                    onChangeText={setNote}
                  />
                </>
              )}
              <AppButton
                title={owed < 0 ? `Paid ${money(Math.abs(owed))} to ${name}` : `Cash received${typed !== null ? ` · ${money(typed)}` : ` · ${money(owed)}`}`}
                onPress={record}
                loading={settle.isPending}
                disabled={short && note.trim() === ""}
                size="lg"
              />
            </View>
          )}

          <Text style={s.section}>Earlier hand-ins</Text>
          {(history.data ?? []).length === 0 ? (
            <Text style={s.hint}>None yet.</Text>
          ) : (
            (history.data ?? []).map((h) => (
              <View key={h.id} style={[s.card, h.short_by > 0 ? s.cardHot : null]} testID="settlement">
                <View style={s.line}>
                  <Text style={s.lineStrong}>{h.amount_paid < 0 ? `Paid ${money(Math.abs(h.amount_paid))}` : `Received ${money(h.amount_paid)}`}</Text>
                  <Text style={s.lineText}>{h.settled_at ? new Date(h.settled_at).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : ""}</Text>
                </View>
                <Text style={s.hint}>
                  {h.orders_count} {h.orders_count === 1 ? "order" : "orders"}
                  {h.recorded_by ? ` · recorded by ${h.recorded_by}` : ""}
                  {h.short_by > 0 ? ` · short ${money(h.short_by)}` : ""}
                </Text>
                {!!h.note && <Text style={s.hint}>“{h.note}”</Text>}
              </View>
            ))
          )}
        </ScrollView>
      )}
    </SafeScreen>
  );
}

const styles = (c: ThemeColors) =>
  StyleSheet.create({
    body: { padding: spacing.md, gap: spacing.md, paddingBottom: spacing.xl },
    card: { padding: spacing.md, borderRadius: 18, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, gap: spacing.sm },
    cardHot: { borderColor: c.warning },
    cardOwed: { borderColor: c.success },
    label: { ...typography.small, color: c.textSecondary },
    big: { ...typography.display, fontSize: 30, color: c.text },
    hint: { ...typography.small, color: c.textSecondary },
    section: { ...typography.body, color: c.text, fontWeight: "700" },
    line: { flexDirection: "row", justifyContent: "space-between" },
    lineText: { ...typography.small, color: c.textSecondary },
    lineStrong: { ...typography.body, color: c.text, fontWeight: "700" },
  });
