/**
 * Rastreio automático dos envios do Melhor Envio.
 *
 * O webhook do Melhor Envio avisa quando a etiqueta é criada ou editada, mas não avisa de forma confiável a
 * postagem e a entrega (vêm do rastreio da transportadora). Esta sincronização roda a cada 30 minutos (Cron
 * Trigger do Worker, tarefa `shipping:sync`) e também pelo botão "Atualizar rastreio": consulta todos os envios
 * em andamento de uma vez, grava código, "Enviado" e "Entregue" e avisa o cliente no WhatsApp e no app da loja.
 */
import { z } from "zod";
import { loadShippingSettings, meRequest, shippingDb, type ShippingOrder } from "./shipping-admin.server";
import { orderPatchFromShipment, type ShipmentSnapshot } from "./shipping-flow";

/** Envios ainda a acompanhar (pagos e não entregues). */
const ACTIVE_ME_STATUSES = ["paid", "released", "generated", "posted", "received"];
const CLOSED_ORDER_STATUSES = ["cancelled", "canceled", "refunded", "delivered", "completed"];
const BATCH = 50;

const TrackingRow = z
  .object({
    status: z.string().nullish(),
    tracking: z.string().nullish(),
    melhorenvio_tracking: z.string().nullish(),
  })
  .passthrough();

/** Grava a mudança, registra no histórico e avisa o cliente (WhatsApp e notificação no app da loja). */
export async function applyShipmentUpdate(order: ShippingOrder, shipment: ShipmentSnapshot): Promise<boolean> {
  const { patch, becameShipped, becameDelivered, newTracking } = orderPatchFromShipment(order, shipment);
  const changed = Object.keys(patch).length > 0;
  const db = await shippingDb();
  const { error } = await db
    .from("store_orders")
    .update({ ...patch, melhor_envio_synced_at: new Date().toISOString() })
    .eq("id", order.id);
  if (error) throw new Error(error.message);
  if (!changed) return false;

  if (becameShipped || becameDelivered || newTracking) {
    try {
      const { logOrderEvent } = await import("./order-events.server");
      const what = becameDelivered ? "Entregue" : becameShipped ? "Postado" : "Código de rastreio";
      const code = patch.shipping_tracking ?? order.shipping_tracking;
      await logOrderEvent({
        order_id: order.id,
        event: "shipping_tracking",
        message: `${what} (Melhor Envio)${code ? ` · ${code}` : ""}`,
        metadata: { melhor_envio_status: shipment.status },
      });
    } catch (err) {
      console.error("[envio] histórico do rastreio falhou", err);
    }
    try {
      const { createOrderNotification } = await import("./notifications.server");
      if (becameShipped) await createOrderNotification(order.id, "shipped");
      if (becameDelivered) await createOrderNotification(order.id, "delivered");
    } catch (err) {
      console.error("[envio] notificação do rastreio falhou", err);
    }
    // Enviado: aviso com o código e as instruções; código que chegou depois: aviso só do código; entregue: aviso de entrega.
    const { notifyShipmentUpdate } = await import("./whatsapp.server");
    await notifyShipmentUpdate(order.id);
  }
  return true;
}

/** Consulta de uma vez os envios em andamento e atualiza os que mudaram. */
export async function syncActiveShipments(): Promise<{ checked: number; updated: number; failed: number }> {
  const db = await shippingDb();
  const { data, error } = await db
    .from("store_orders")
    .select("*")
    .is("archived_at", null)
    .in("melhor_envio_status", ACTIVE_ME_STATUSES)
    .not("status", "in", `(${CLOSED_ORDER_STATUSES.join(",")})`)
    .limit(500);
  if (error) throw new Error(error.message);
  const orders = (data ?? []).filter((o) => o.melhor_envio_order_id || o.melhor_envio_cart_id);
  if (!orders.length) return { checked: 0, updated: 0, failed: 0 };

  const settings = await loadShippingSettings();
  const byEnv = new Map<string, ShippingOrder[]>();
  for (const o of orders) {
    const env = o.melhor_envio_env || settings.env;
    byEnv.set(env, [...(byEnv.get(env) ?? []), o]);
  }

  let updated = 0;
  let failed = 0;
  for (const [env, list] of byEnv) {
    for (let i = 0; i < list.length; i += BATCH) {
      const batch = list.slice(i, i + BATCH);
      const idOf = (o: ShippingOrder) => (o.melhor_envio_order_id || o.melhor_envio_cart_id)!;
      let rows: Record<string, unknown> = {};
      try {
        rows = z.record(z.string(), z.unknown()).parse(await meRequest("/me/shipment/tracking", env, { orders: batch.map(idOf) }));
      } catch (err) {
        console.error("[envio] consulta de rastreio falhou", err);
        failed += batch.length;
        continue;
      }
      for (const order of batch) {
        const row = TrackingRow.safeParse(rows[idOf(order)]);
        if (!row.success || !row.data.status) continue;
        try {
          const tracking = row.data.tracking || row.data.melhorenvio_tracking || null;
          if (await applyShipmentUpdate(order, { status: row.data.status, tracking })) updated += 1;
        } catch (err) {
          console.error("[envio] atualização do pedido falhou", order.order_number, err);
          failed += 1;
        }
      }
    }
  }
  return { checked: orders.length, updated, failed };
}
