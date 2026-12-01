export const PAID_SHIPPING_STATUSES = ["paid", "released", "generated", "posted", "delivered"];

export function isShippingPaid(status: string | null | undefined): boolean {
  return PAID_SHIPPING_STATUSES.includes(status || "");
}

export function assertCheckoutPaid(orders: Array<{ id: string; status: string }>, ids: string[]): void {
  if (!ids.every((id) => orders.some((o) => o.id === id && isShippingPaid(o.status)))) {
    throw new Error("O Melhor Envio ainda não confirmou o pagamento. Atualize o envio antes de tentar novamente.");
  }
}

export function labelUrl(value: unknown): string {
  if (typeof value !== "object" || value === null || !("url" in value) || typeof value.url !== "string") {
    throw new Error("A etiqueta ainda está sendo preparada pelo Melhor Envio. Aguarde e tente imprimir novamente.");
  }
  const url = new URL(value.url);
  if (url.protocol !== "https:" || !(url.hostname === "melhorenvio.com.br" || url.hostname.endsWith(".melhorenvio.com.br"))) {
    throw new Error("O Melhor Envio retornou um endereço de impressão inválido.");
  }
  return url.href;
}

/** Etapas do Melhor Envio em português. */
export const SHIPPING_STATUS_LABEL: Record<string, string> = {
  in_cart: "No carrinho",
  pending: "No carrinho",
  paid: "Pago",
  released: "Liberado",
  generated: "Etiqueta pronta",
  received: "Recebido",
  posted: "Postado",
  delivered: "Entregue",
  canceled: "Cancelado",
  expired: "Expirado",
  undelivered: "Não entregue",
};

export const shippingStatusLabel = (status: string | null | undefined) =>
  status ? (SHIPPING_STATUS_LABEL[status] ?? status) : "Não contratado";


/** Etapas da fila de envios (/admin/envios), na ordem em que o pedido passa por elas. */
export const SHIPPING_STAGES = ["contract", "cart", "print", "post", "transit"] as const;
export type ShippingStage = (typeof SHIPPING_STAGES)[number];

export const SHIPPING_STAGE_LABEL: Record<ShippingStage, string> = {
  contract: "Contratar frete",
  cart: "No carrinho",
  print: "Imprimir etiqueta",
  post: "Aguardando postagem",
  transit: "Em trânsito",
};

const OPEN_ORDER_STATUSES = ["paid", "preparing", "processing", "ready_to_ship"];

/** Em que etapa do envio o pedido está (null: fora da fila, como entregue, cancelado ou ainda sem pagamento). */
export function shippingStage(order: {
  status: string | null;
  melhor_envio_status: string | null;
  melhor_envio_cart_id: string | null;
  melhor_envio_order_id: string | null;
  melhor_envio_label_url: string | null;
  shipping_tracking: string | null;
}): ShippingStage | null {
  const me = order.melhor_envio_status || "";
  if (me === "delivered" || order.status === "delivered") return null;
  if (me === "posted" || order.status === "shipped") return "transit";
  if (isShippingPaid(me)) return order.melhor_envio_label_url ? "post" : "print";
  if (!OPEN_ORDER_STATUSES.includes(order.status || "")) return null;
  if (order.melhor_envio_cart_id) return "cart";
  if (order.melhor_envio_order_id || order.shipping_tracking?.trim()) return null;
  return "contract";
}


/* ------------------------ Rastreio: envio → pedido ------------------------ */

/** Status do pedido que ainda podem virar "Enviado". */
const SHIPPABLE_ORDER_STATUSES = ["paid", "preparing", "processing", "ready_to_ship"];
/** Status do Melhor Envio que significam que a transportadora já recebeu o pacote. */
const POSTED_STATUSES = ["posted", "received"];
const FINAL_ORDER_STATUSES = ["cancelled", "canceled", "refunded", "delivered", "completed"];

export type ShipmentSnapshot = { status: string; tracking: string | null };

/**
 * O que muda no pedido com a situação do envio no Melhor Envio. Mesma regra para o webhook, o botão "Atualizar
 * rastreio" e a sincronização a cada 30 min.
 */
export function orderPatchFromShipment(
  order: { status: string | null; melhor_envio_status: string | null; shipping_tracking: string | null },
  shipment: ShipmentSnapshot,
): {
  patch: { melhor_envio_status?: string; shipping_tracking?: string; status?: string };
  becameShipped: boolean;
  becameDelivered: boolean;
  newTracking: boolean;
} {
  const patch: { melhor_envio_status?: string; shipping_tracking?: string; status?: string } = {};
  if (shipment.status && shipment.status !== order.melhor_envio_status) patch.melhor_envio_status = shipment.status;
  const tracking = shipment.tracking?.trim() || null;
  const newTracking = !!tracking && tracking !== (order.shipping_tracking ?? "").trim();
  if (newTracking) patch.shipping_tracking = tracking!;
  const status = order.status ?? "";
  const becameShipped = POSTED_STATUSES.includes(shipment.status) && SHIPPABLE_ORDER_STATUSES.includes(status);
  const becameDelivered = shipment.status === "delivered" && !FINAL_ORDER_STATUSES.includes(status);
  if (becameShipped) patch.status = "shipped";
  if (becameDelivered) patch.status = "delivered";
  return { patch, becameShipped, becameDelivered, newTracking };
}
