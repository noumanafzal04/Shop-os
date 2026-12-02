import { apiGet, apiPost } from "@cartze/core/api/client";
import type { ApiEnvelope } from "@cartze/core/types/api";

/**
 * THE SHOP'S RIDERS AND THE CASH THEY CARRY.
 *
 * A cash-on-delivery order completes with the money still in the rider's
 * pocket. These are the calls that answer "who is holding how much", hand
 * it in (settle), and show every hand-in afterwards — the same endpoints the
 * web panel's Riders page uses.
 */
export interface ShopRider {
  id: string;
  name: string;
  phone: string | null;
  is_active: boolean;
  has_app?: boolean;
  is_online?: boolean;
  /** Delivered orders not yet settled — cash ones, and prepaid pool ones (fee owed to the rider). */
  unsettled_orders: number;
  /** Cash collected at doors and not yet handed in. */
  cash_in_hand: number;
}

export interface RiderStatement {
  rider: ShopRider;
  orders: Array<{ id: string; order_number: string; total: string; delivery_fee: string; payment_method: string; rider_self_claimed: boolean; delivered_at: string }>;
  cash_in_hand: number;
  /** The fees that are the rider's own (a pool rider keeps them). */
  rider_earned: number;
  /** What comes to the till. Negative: the shop owes the rider (prepaid orders). */
  to_hand_in: number;
}

export interface Settlement {
  id: string;
  settled_at: string | null;
  orders_count: number;
  cash_collected: number;
  rider_fees: number;
  expected: number;
  amount_paid: number;
  short_by: number;
  note: string | null;
  recorded_by: string | null;
}

export const ridersService = {
  list: (): Promise<ApiEnvelope<ShopRider[]>> => apiGet<ShopRider[]>("/riders"),
  statement: (id: string): Promise<ApiEnvelope<RiderStatement>> => apiGet<RiderStatement>(`/riders/${id}/statement`),
  settlements: (id: string): Promise<ApiEnvelope<Settlement[]>> => apiGet<Settlement[]>(`/riders/${id}/settlements`),
  settle: (id: string, body: { amount_paid?: number; note?: string }) => apiPost<Settlement>(`/riders/${id}/settle`, body),
};
