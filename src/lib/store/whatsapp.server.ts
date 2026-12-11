/**
 * WhatsApp dos pedidos: nada é enviado sozinho. Pagamento, produção, envio, rastreio
 * e entrega o dono avisa por conta própria; aqui fica só o envio do código de rastreio
 * que ele dispara no painel (botão do pedido ou Rastreio no WhatsApp, em Envios),
 * pela Evolution API (src/lib/whatsapp/evolution.server.ts).
 *
 * O envio grava `whatsapp_notified.tracking:<código>` em store_orders, para o painel
 * mostrar quando o cliente recebeu aquele código.
 */
import { evolutionConfig, normalizeWhatsAppNumber, sendWhatsAppText } from "@/lib/whatsapp/evolution.server";

type OrderRow = {
  id: string;
  order_number: string;
  customer_name: string | null;
  customer_phone: string | null;
  shipping_tracking: string | null;
  melhor_envio_service_name: string | null;
  whatsapp_notified: Record<string, string> | null;
};

const firstName = (order: OrderRow) => (order.customer_name ?? "").trim().split(/\s+/)[0] || "cliente";

/** Melhor Rastreio acompanha todas as transportadoras do Melhor Envio (Correios, Jadlog, LATAM, Azul…). */
export const trackingUrl = (code: string) => `https://www.melhorrastreio.com.br/app/${encodeURIComponent(code)}`;
const trackingKey = (code: string) => `tracking:${code}`;

/** Nome da transportadora para o cliente ("Loggi Loggi Ponto" → "Loggi Ponto"). */
export function carrierLabel(service: string | null | undefined): string | null {
  const words = (service ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  if (words.length > 1 && words[0].toLowerCase() === words[1].toLowerCase()) words.shift();
  return words.join(" ");
}

/** Código e passo a passo para o cliente acompanhar a entrega. */
function trackingLines(code: string): string {
  return (
    `\n\nCódigo de rastreio: *${code}*` +
    `\n\nPara acompanhar a entrega:` +
    `\n1. Toque no link: ${trackingUrl(code)}` +
    `\n2. Ou abra o site ou o app da transportadora e informe o código acima.` +
    `\n\nAs primeiras movimentações podem levar até 1 dia útil para aparecer depois da postagem.`
  );
}

function shippedBy(order: OrderRow): string {
  const carrier = carrierLabel(order.melhor_envio_service_name);
  return carrier ? ` pela *${carrier}*` : "";
}

function buildTrackingMessage(order: OrderRow, code: string): string {
  return `Olá, ${firstName(order)}! 📦\n\nSeu pedido *${order.order_number}* está a caminho${shippedBy(order)}.${trackingLines(code)}\n\nAMT Fight Wear`;
}

async function fetchOrder(orderId: string): Promise<OrderRow | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin
    .from("store_orders")
    .select("id, order_number, customer_name, customer_phone, shipping_tracking, melhor_envio_service_name, whatsapp_notified")
    .eq("id", orderId)
    .maybeSingle();
  return (data as OrderRow | null) ?? null;
}

/** Marca os avisos como enviados, relendo o pedido para não sobrescrever outra chave. */
async function markNotified(orderId: string, ...keys: string[]) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const fresh = await fetchOrder(orderId);
  const now = new Date().toISOString();
  const merged = { ...(fresh?.whatsapp_notified ?? {}), ...Object.fromEntries(keys.map((k) => [k, now])) };
  await supabaseAdmin.from("store_orders").update({ whatsapp_notified: merged } as never).eq("id", orderId);
}

export type TrackingSendResult = { ok: true } | { ok: false; skipped?: boolean; error: string };

/**
 * Envia o código de rastreio ao cliente — só a pedido do dono, pelo painel.
 * `force` reenvia mesmo que esse código já tenha sido avisado.
 */
export async function sendWhatsAppTracking(orderId: string, opts: { force?: boolean } = {}): Promise<TrackingSendResult> {
  if (!evolutionConfig()) return { ok: false, error: "WhatsApp da loja não configurado." };
  try {
    const order = await fetchOrder(orderId);
    if (!order) return { ok: false, error: "Pedido não encontrado." };
    const code = order.shipping_tracking?.trim();
    if (!code) return { ok: false, skipped: true, error: "Pedido sem código de rastreio." };
    if (!opts.force && order.whatsapp_notified?.[trackingKey(code)]) {
      return { ok: false, skipped: true, error: "Este código já foi enviado ao cliente." };
    }
    if (!normalizeWhatsAppNumber(order.customer_phone)) {
      return { ok: false, skipped: true, error: "Cliente sem telefone válido." };
    }
    const result = await sendWhatsAppText(order.customer_phone!, buildTrackingMessage(order, code));
    if (!result.ok) {
      console.error("[whatsapp] falha no aviso de rastreio", { orderId, error: result.error });
      return { ok: false, error: result.error ?? "Falha no envio." };
    }
    await markNotified(orderId, trackingKey(code));
    return { ok: true };
  } catch (err) {
    console.error("[whatsapp] erro inesperado no rastreio", err);
    return { ok: false, error: "Erro inesperado no envio." };
  }
}

/** Já foi avisado deste código de rastreio? (para o painel) */
export function trackingNotifiedAt(notified: unknown, code: string | null | undefined): string | null {
  if (!code || !notified || typeof notified !== "object") return null;
  const v = (notified as Record<string, unknown>)[trackingKey(code.trim())];
  return typeof v === "string" ? v : null;
}
