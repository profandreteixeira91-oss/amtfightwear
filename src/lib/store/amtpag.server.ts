// Pagamentos da loja AMT Fight Wear pela AMT Pagamentos (núcleo próprio na Efí, repositório amt-pagamentos; contrato
// em docs/contrato.md de lá). Só no servidor.
//
// Pedido e orçamento viram cobranças avulsas no núcleo: Pix, cartão (parcelas e juros das regras do admin,
// `cardInstallmentOptions`) e boleto. O cliente paga em /loja/pagar?c=<cobrança> (checkout da AMT Pagamentos com o
// tema da loja; o token é gerado a cada visita, então o link do orçamento não expira). A loja nunca marca nada como
// pago por conta própria: quem muda o pedido ou o orçamento é o aviso assinado do núcleo (/api/public/loja/amtpag) ou
// a conferência no núcleo ("Conferir pagamento"). Pedidos antigos do Mercado Pago seguem pelo webhook do Mercado Pago.

import {
  amtPagamentos,
  amtPagamentosConfigurado,
  avisoValido,
  ErroAmtPagamentos,
  type AvisoAmtPag,
  type CheckoutAmtPag,
  type CobrancaAmtPag,
  type MetodoAmtPag,
} from "@/lib/amt-pagamentos.server";
import {
  cardInstallmentOptions,
  pixDiscountFor,
  type StorePaymentRules,
} from "@/lib/store/pricing";
import type { QuotePixKind } from "@/lib/store/quote-pix";

export { ErroAmtPagamentos };

type Admin = typeof import("@/integrations/supabase/client.server").supabaseAdmin;

/** Endereço público da loja (página de pagamento e retorno do checkout). */
export const STORE_ORIGIN = "https://amtfightwear.com.br";

export function amtpagConfigured(): boolean {
  return amtPagamentosConfigurado();
}

const onlyDigits = (s: string | null | undefined) => String(s ?? "").replace(/\D/g, "");
const toCents = (reais: number) => Math.round(reais * 100);
const toReais = (centavos: number) => Math.round(centavos) / 100;

function todayBR(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Forma escolhida no checkout da loja → forma no núcleo. */
export function coreMethodFor(storeMethod: string | null | undefined): MetodoAmtPag {
  if (storeMethod === "CREDIT_CARD") return "cartao";
  if (storeMethod === "BOLETO") return "boleto";
  return "pix";
}

/** Forma paga no núcleo → forma gravada no pedido (as mesmas da tela de pedidos). */
function storeMethodFor(m: string | null | undefined): string | null {
  if (m === "cartao") return "CREDIT_CARD";
  if (m === "boleto") return "BOLETO";
  if (m === "pix" || m === "pix_automatico") return "PIX";
  return null;
}

/** Opções do cartão para o núcleo (centavos), pelas regras do admin. */
function parcelamento(total: number, rules: StorePaymentRules) {
  return cardInstallmentOptions(total, rules).map((o) => ({
    parcelas: o.installments,
    total_centavos: toCents(o.total),
  }));
}

function cliente(p: {
  ref: string;
  name?: string | null;
  email?: string | null;
  document?: string | null;
  phone?: string | null;
}) {
  const doc = onlyDigits(p.document);
  const phone = onlyDigits(p.phone);
  const name = (p.name ?? "").trim();
  const email = (p.email ?? "").trim();
  return {
    ref_externa: p.ref.slice(0, 100),
    ...(name.length >= 2 ? { nome: name.slice(0, 120) } : {}),
    ...(doc.length === 11 || doc.length === 14 ? { documento: doc } : {}),
    ...(/^\S+@\S+\.\S+$/.test(email) ? { email: email.slice(0, 160) } : {}),
    ...(phone.length >= 10 && phone.length <= 13 ? { telefone: phone } : {}),
  };
}

/**
 * Cria a cobrança no núcleo com o ref dado; se o ref já foi usado por uma cobrança cancelada ou de outro valor,
 * tenta o próximo sufixo (o núcleo devolve a mesma cobrança quando o ref e o valor são os mesmos).
 */
async function createCharge(ref: string, body: Record<string, unknown>): Promise<CobrancaAmtPag> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const r = await amtPagamentos<{ cobranca: CobrancaAmtPag }>("POST", "/v1/cobrancas", {
        ...body,
        ref_externa: attempt ? `${ref}:${attempt + 1}` : ref,
      });
      if (r.cobranca.status === "cancelada") continue;
      return r.cobranca;
    } catch (e) {
      if (!(e instanceof ErroAmtPagamentos && e.codigo === "ref_externa_em_uso")) throw e;
    }
  }
  throw new Error("Não foi possível abrir a cobrança. Tente de novo em instantes.");
}

export async function getCharge(id: string): Promise<CobrancaAmtPag> {
  const r = await amtPagamentos<{ cobranca: CobrancaAmtPag }>("GET", `/v1/cobrancas/${id}`);
  return r.cobranca;
}

export async function cancelCharge(id: string): Promise<void> {
  try {
    await amtPagamentos("POST", `/v1/cobrancas/${id}/cancelar`);
  } catch (e) {
    if (e instanceof ErroAmtPagamentos && (e.status === 404 || e.status === 409)) return;
    throw e;
  }
}

const open = (status: string | null | undefined) => status === "pendente" || status === "vencida";

// ---------------------------------------------------------------- pedido

type OrderRow = {
  id: string;
  order_number: string | null;
  user_id: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  customer_document: string | null;
  total: number | string;
  subtotal?: number | string | null;
  payment_method: string | null;
  payment_status: string | null;
  status: string | null;
  amtpag_cobranca_id: string | null;
  metadata?: unknown;
};

function metaOf(order: { metadata?: unknown }): Record<string, unknown> {
  return order.metadata && typeof order.metadata === "object"
    ? (order.metadata as Record<string, unknown>)
    : {};
}

/**
 * Desconto do Pix já tirado do total do pedido (varejo no Pix). Gravado no pedido desde 29/12/2026
 * (`metadata.pix_discount`); nos anteriores, a regra atual sobre o subtotal.
 */
export function orderPixDiscount(
  order: Pick<OrderRow, "payment_method" | "metadata" | "subtotal">,
  rules: StorePaymentRules,
): number {
  const meta = metaOf(order);
  if (meta.wholesale === true || coreMethodFor(order.payment_method) !== "pix") return 0;
  const saved = Number(meta.pix_discount);
  if (Number.isFinite(saved) && saved >= 0 && meta.pix_discount !== undefined) return saved;
  return pixDiscountFor(Number(order.subtotal ?? 0), rules);
}

/**
 * Formas aceitas na cobrança do pedido, a escolhida primeiro. No varejo o total do Pix já tem o desconto: o pedido no
 * Pix aceita Pix e cartão (o cartão pelo preço sem o desconto, no parcelamento; ver `startOrderCharge`), sem boleto
 * (pagaria com o desconto); o de cartão ou boleto não aceita Pix (pagaria sem o desconto). O atacado não tem desconto
 * do Pix: aceita as três.
 */
export function orderMethods(order: Pick<OrderRow, "payment_method" | "metadata">): MetodoAmtPag[] {
  const meta = metaOf(order);
  const chosen = coreMethodFor(order.payment_method);
  if (meta.wholesale !== true && chosen === "pix") return ["pix", "cartao"];
  const all: MetodoAmtPag[] =
    meta.wholesale === true ? ["pix", "cartao", "boleto"] : ["cartao", "boleto"];
  return [chosen, ...all.filter((m) => m !== chosen)].filter((m) => all.includes(m));
}

/**
 * Cobrança do pedido no núcleo, nas formas de `orderMethods` (o total já tem o desconto do Pix). Reaproveita a
 * que está em aberto. Devolve o id da cobrança.
 */
export async function startOrderCharge(
  admin: Admin,
  order: OrderRow,
  rules: StorePaymentRules,
): Promise<string> {
  if (order.payment_status === "paid") throw new Error("Este pedido já está pago.");
  if (order.status === "cancelled") throw new Error("Este pedido foi cancelado.");
  if (order.amtpag_cobranca_id) {
    const atual = await getCharge(order.amtpag_cobranca_id).catch(() => null);
    if (atual && open(atual.status)) return atual.id;
    if (atual?.status === "paga") throw new Error("Este pedido já está pago.");
  }
  const total = Number(order.total);
  if (!(total > 0)) throw new Error("Pedido sem valor.");
  const metodos = orderMethods(order);
  const today = todayBR();
  const c = await createCharge(`pedido:${order.id}`, {
    cliente: cliente({
      ref: `loja:${order.user_id ?? onlyDigits(order.customer_document) ?? order.id}`,
      name: order.customer_name,
      email: order.customer_email,
      document: order.customer_document,
      phone: order.customer_phone,
    }),
    descricao: `Pedido ${order.order_number ?? order.id.slice(0, 8)} — AMT Fight Wear`.slice(
      0,
      140,
    ),
    valor_centavos: toCents(total),
    vencimento: addDays(today, metodos.includes("boleto") ? 3 : 1),
    metodos,
    // No pedido do Pix, o cartão sai pelo preço sem o desconto do Pix (o total parcelado pode passar do valor).
    ...(metodos.includes("cartao")
      ? { parcelamento: parcelamento(total + orderPixDiscount(order, rules), rules) }
      : {}),
    retorno_url: `${STORE_ORIGIN}/loja/pedido/${order.id}?pagamento=ok`,
    metadados: { tipo: "pedido", order_id: order.id },
  });
  const { error } = await admin
    .from("store_orders")
    .update({
      amtpag_cobranca_id: c.id,
      payment_provider: "amtpag",
      payment_reference: c.id,
    } as never)
    .eq("id", order.id);
  if (error) throw new Error(error.message);
  return c.id;
}

/**
 * Antes de cancelar o pedido: confere a cobrança no núcleo. Já paga (o aviso pode não ter chegado), aplica e devolve
 * "paid" para o cancelamento parar; em aberto, cancela no núcleo para ninguém pagar um pedido cancelado.
 */
export async function closeOrderChargeForCancel(
  admin: Admin,
  cobrancaId: string,
): Promise<"paid" | "closed"> {
  const c = await getCharge(cobrancaId).catch(() => null);
  if (c?.status === "paga") {
    await applyOrderCharge(admin, c);
    return "paid";
  }
  if (!c || open(c.status)) await cancelCharge(cobrancaId);
  return "closed";
}

/** Aplica o estado da cobrança ao pedido (aviso do núcleo ou conferência). Só a cobrança gravada no pedido vale. */
export async function applyOrderCharge(
  admin: Admin,
  c: CobrancaAmtPag,
): Promise<"paid" | "refunded" | null> {
  const orderId = typeof c.metadados?.order_id === "string" ? c.metadados.order_id : null;
  if (!orderId) return null;
  const { data: order } = await admin
    .from("store_orders")
    .select(
      "id, status, payment_status, amtpag_cobranca_id, payment_method, total, discount, metadata",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (!order || order.amtpag_cobranca_id !== c.id) return null;

  if (c.status === "paga") {
    if (order.payment_status === "paid") return null;
    const patch: Record<string, unknown> = {
      payment_status: "paid",
      payment_method: storeMethodFor(c.metodo_pago) ?? undefined,
      installments: c.metodo_pago === "cartao" ? (c.parcelas ?? 1) : null,
      payment_raw: c,
      updated_at: new Date().toISOString(),
    };
    // Pedido do Pix pago no cartão: vale o preço sem o desconto do Pix (o que foi cobrado, sem os juros).
    const pixOff = Number(metaOf(order).pix_discount ?? 0);
    if (
      coreMethodFor(order.payment_method) === "pix" &&
      c.metodo_pago &&
      c.metodo_pago !== "pix" &&
      pixOff > 0
    ) {
      patch.total = Math.round((Number(order.total) + pixOff) * 100) / 100;
      patch.discount = Math.max(0, Math.round((Number(order.discount ?? 0) - pixOff) * 100) / 100);
      patch.metadata = { ...metaOf(order), pix_discount: 0, pix_discount_removido: pixOff };
    }
    // Não volta o andamento de um pedido que já passou de "aguardando pagamento".
    if (
      ["pending_payment", "pending", "failed", "cancelled"].includes(String(order.status ?? ""))
    ) {
      patch.status = "paid";
    }
    const { error } = await admin
      .from("store_orders")
      .update(patch as never)
      .eq("id", order.id);
    if (error) throw new Error(error.message);
    const { createOrderNotification } = await import("@/lib/store/notifications.server");
    await createOrderNotification(order.id, "paid");
    return "paid";
  }
  if (c.status === "estornada" && order.payment_status !== "refunded") {
    await admin
      .from("store_orders")
      .update({
        payment_status: "refunded",
        payment_raw: c,
        updated_at: new Date().toISOString(),
      } as never)
      .eq("id", order.id);
    return "refunded";
  }
  return null;
}

// ---------------------------------------------------------------- orçamento

type QuoteRow = {
  id: string;
  quote_number: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  customer_document: string | null;
};

const KIND_LABEL: Record<QuotePixKind, string> = {
  sinal: "sinal de 50%",
  saldo: "saldo",
  total: "pagamento",
};

/**
 * Cobrança de orçamento (sinal, saldo ou total) no núcleo, com Pix e cartão parcelado pelas regras do admin.
 * Reaproveita a que está em aberto no mesmo valor. Devolve o id da cobrança.
 */
export async function createQuoteCharge(
  admin: Admin,
  quote: QuoteRow,
  kind: QuotePixKind,
  amount: number,
  rules: StorePaymentRules,
): Promise<string> {
  const { data: rows } = await admin
    .from("store_quote_charges")
    .select("amtpag_cobranca_id, amount, status")
    .eq("quote_id", quote.id)
    .eq("kind", kind)
    .in("status", ["pendente", "vencida"])
    .order("created_at", { ascending: false });
  for (const row of (rows ?? []) as Array<{
    amtpag_cobranca_id: string;
    amount: number | string;
  }>) {
    if (toCents(Number(row.amount)) === toCents(amount)) {
      const atual = await getCharge(row.amtpag_cobranca_id).catch(() => null);
      if (atual && open(atual.status)) return atual.id;
    } else {
      // Valor mudou (orçamento editado): a cobrança antiga sai do ar.
      await cancelCharge(row.amtpag_cobranca_id).catch(() => undefined);
      await admin
        .from("store_quote_charges")
        .update({ status: "cancelada", updated_at: new Date().toISOString() } as never)
        .eq("amtpag_cobranca_id", row.amtpag_cobranca_id);
    }
  }
  const ref = quote.quote_number || quote.id.slice(0, 8);
  const today = todayBR();
  const c = await createCharge(`orcamento:${quote.id}:${kind}:${toCents(amount)}`, {
    cliente: cliente({
      ref: `orcamento:${quote.id}`,
      name: quote.customer_name,
      email: quote.customer_email,
      document: quote.customer_document,
      phone: quote.customer_phone,
    }),
    descricao: `Orçamento ${ref} (${KIND_LABEL[kind]}) — AMT Fight Wear`.slice(0, 140),
    valor_centavos: toCents(amount),
    vencimento: addDays(today, 2),
    metodos: ["pix", "cartao"],
    parcelamento: parcelamento(amount, rules),
    metadados: { tipo: "orcamento", quote_id: quote.id, parte: kind },
  });
  const { error } = await admin.from("store_quote_charges").upsert(
    {
      quote_id: quote.id,
      kind,
      amtpag_cobranca_id: c.id,
      amount: toReais(c.valor_centavos),
      status: c.status,
      updated_at: new Date().toISOString(),
    } as never,
    { onConflict: "amtpag_cobranca_id" },
  );
  if (error) throw new Error(error.message);
  return c.id;
}

/** Aplica o estado da cobrança ao orçamento (aviso ou conferência). */
export async function applyQuoteCharge(admin: Admin, c: CobrancaAmtPag): Promise<"paid" | null> {
  const { data: row } = await admin
    .from("store_quote_charges")
    .select("quote_id, kind, status")
    .eq("amtpag_cobranca_id", c.id)
    .maybeSingle();
  if (!row) return null;
  await admin
    .from("store_quote_charges")
    .update({
      status: c.status,
      method: c.metodo_pago,
      paid_amount: c.valor_pago_centavos === null ? null : toReais(c.valor_pago_centavos),
      installments: c.metodo_pago === "cartao" ? (c.parcelas ?? 1) : null,
      paid_at: c.pago_em,
      updated_at: new Date().toISOString(),
    } as never)
    .eq("amtpag_cobranca_id", c.id);
  if (c.status !== "paga" || row.status === "paga") return null;
  const { applyQuotePaid } = await import("@/lib/store/quote-pix.server");
  await applyQuotePaid(row.quote_id, row.kind as QuotePixKind);
  return "paid";
}

// ---------------------------------------------------------------- link e aviso

/** Endereço de pagamento de uma cobrança da loja (vale enquanto ela estiver em aberto). */
export function payUrl(cobrancaId: string): string {
  return `${STORE_ORIGIN}/loja/pagar?c=${encodeURIComponent(cobrancaId)}`;
}

/**
 * Token novo para a página de pagamento. Só para cobrança da loja em aberto (pedido ou orçamento gravado aqui).
 * Devolve também para onde levar a pessoa quando terminar.
 */
export async function checkoutTokenFor(
  admin: Admin,
  cobrancaId: string,
): Promise<{ token: string; orderId: string | null }> {
  const [{ data: order }, { data: quote }] = await Promise.all([
    admin.from("store_orders").select("id").eq("amtpag_cobranca_id", cobrancaId).maybeSingle(),
    admin
      .from("store_quote_charges")
      .select("id")
      .eq("amtpag_cobranca_id", cobrancaId)
      .maybeSingle(),
  ]);
  if (!order && !quote) throw new Error("Link de pagamento não encontrado.");
  const c = await getCharge(cobrancaId);
  if (c.status === "paga") throw new Error("Este pagamento já foi feito. Obrigado!");
  if (!open(c.status))
    throw new Error("Este link de pagamento não está mais ativo. Peça um novo à loja.");
  const r = await amtPagamentos<{ checkout: CheckoutAmtPag }>(
    "POST",
    `/v1/cobrancas/${cobrancaId}/checkout`,
  );
  return { token: r.checkout.token, orderId: order?.id ?? null };
}

/** Aviso assinado do núcleo: muda o pedido ou o orçamento da cobrança. */
export async function processStoreAmtpagNotice(
  data: string | null,
  signature: string | null,
  body: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!(await avisoValido(data, signature, body))) return { status: 401, body: { ok: false } };
  let aviso: AvisoAmtPag;
  try {
    aviso = JSON.parse(body) as AvisoAmtPag;
  } catch {
    return { status: 400, body: { ok: false } };
  }
  const c = aviso.cobranca;
  if (aviso.tipo === "cobranca.pagamento_extra") {
    // Pagaram de novo uma cobrança já paga ou cancelada: a AMT devolve pela central da AMT Pagamentos.
    console.error("[loja] pagamento a mais no núcleo", c?.id);
  }
  if (!c) return { status: 200, body: { ok: true, ignored: true } };
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const tipo = c.metadados?.tipo;
    if (tipo === "pedido") await applyOrderCharge(supabaseAdmin, c);
    else if (tipo === "orcamento") await applyQuoteCharge(supabaseAdmin, c);
    else return { status: 200, body: { ok: true, ignored: true } };
    return { status: 200, body: { ok: true } };
  } catch (e) {
    console.error("[loja] aviso do núcleo", aviso.id, e instanceof Error ? e.message : e);
    return { status: 500, body: { ok: false } };
  }
}
