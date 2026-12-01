import { useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { adminAutoShipOrder } from "./shipping.functions";

export type AutoShipOutcome = "printed" | "bought" | "in_cart" | "needs_choice" | "skipped";
export type AutoShipToastResult = { outcome: AutoShipOutcome; message: string };

/** Status em que a etiqueta é comprada sozinha. */
export const READY_TO_SHIP = "ready_to_ship";

/**
 * Depois de marcar um pedido "Pronto para envio": compra a etiqueta sozinha (frete escolhido no checkout, saldo
 * da carteira) e mostra o resultado. Use `quiet` em lote e resuma com `summarizeAutoShip`.
 */
export function useAutoShip() {
  const autoShip = useServerFn(adminAutoShipOrder);
  const qc = useQueryClient();
  return async (orderId: string, opts?: { quiet?: boolean }): Promise<AutoShipToastResult> => {
    let result: AutoShipToastResult;
    try {
      result = await autoShip({ data: { order_id: orderId } });
    } catch (e) {
      result = { outcome: "needs_choice", message: e instanceof Error ? e.message : "Etiqueta não comprada." };
    }
    void qc.invalidateQueries({ queryKey: ["admin", "store"] });
    if (!opts?.quiet) {
      if (result.outcome === "printed" || result.outcome === "bought") toast.success(result.message);
      else if (result.outcome === "skipped") toast.info(result.message);
      else toast.warning(`${result.message} Veja em Envios.`);
    }
    return result;
  };
}

/** Resumo de uma compra automática em lote. */
export function summarizeAutoShip(results: AutoShipToastResult[]) {
  const bought = results.filter((r) => r.outcome === "printed" || r.outcome === "bought").length;
  const pending = results.filter((r) => r.outcome === "needs_choice" || r.outcome === "in_cart");
  if (bought) toast.success(`${bought} etiqueta(s) comprada(s) automaticamente.`);
  if (pending.length) toast.warning(`${pending.length} pedido(s) precisam de você em Envios: ${pending[0].message}`);
}
