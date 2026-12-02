import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ridersService } from "../services/ridersService";

export function useShopRiders() {
  return useQuery({ queryKey: ["riders"], queryFn: async () => (await ridersService.list()).data });
}

export function useRiderStatement(id: string) {
  return useQuery({ queryKey: ["rider", id, "statement"], queryFn: async () => (await ridersService.statement(id)).data });
}

export function useRiderSettlements(id: string) {
  return useQuery({ queryKey: ["rider", id, "settlements"], queryFn: async () => (await ridersService.settlements(id)).data });
}

/** Cash received (or fees paid). Re-reads the rider, the list and the orders whether or not it went through. */
export function useSettleRider(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { amount_paid?: number; note?: string }) => ridersService.settle(id, body),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["rider", id] });
      void qc.invalidateQueries({ queryKey: ["riders"] });
      void qc.invalidateQueries({ queryKey: ["orders"] });
    },
  });
}
