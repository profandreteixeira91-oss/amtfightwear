import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { requireStoreOwner } from "@/lib/auth/owner-middleware";
import { isSaasOwner } from "@/lib/auth/is-saas-owner";
import { quotePixAllowed, quotePixAmount, type QuotePixKind } from "@/lib/store/quote-pix";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/**
 * Telas da loja com a AMT Pagamentos: abrir o pagamento do pedido, a página /loja/pagar, conferir o pagamento e a
 * cobrança de orçamento pelo link. Regras em `amtpag.server.ts`.
 */

const COB = z.string().regex(/^cob_[a-z0-9]{6,40}$/);
const KIND = z.enum(["sinal", "saldo", "total"]);

function friendly(e: unknown, fallback: string): Error {
  const msg = e instanceof Error ? e.message : "";
  return new Error(msg || fallback);
}

/** Abre (ou reaproveita) a cobrança do pedido e devolve o endereço da página de pagamento. */
export const startStoreOrderPayment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: unknown) =>
    z
      .object({
        order_id: z.string().uuid(),
        // Só para o pedido que ainda não tem forma (atacado): a do varejo é a do checkout, por causa do desconto.
        method: z.enum(["PIX", "CREDIT_CARD", "BOLETO"]).optional(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const srv = await import("@/lib/store/amtpag.server");
    if (!srv.amtpagConfigured())
      throw new Error("O pagamento ainda não está configurado. Fale com a loja.");
    const { data: order } = await supabaseAdmin
      .from("store_orders")
      .select(
        "id, order_number, user_id, customer_name, customer_email, customer_phone, customer_document, total, subtotal, payment_method, payment_status, status, amtpag_cobranca_id, metadata",
      )
      .eq("id", data.order_id)
      .maybeSingle();
    const row = order as {
      user_id: string | null;
      payment_method: string | null;
      amtpag_cobranca_id: string | null;
    } | null;
    if (
      !row ||
      !((row.user_id && row.user_id === context.userId) || (await isSaasOwner(context)))
    ) {
      throw new Error("Pedido não encontrado.");
    }
    if (data.method && !row.payment_method && !row.amtpag_cobranca_id) {
      await supabaseAdmin
        .from("store_orders")
        .update({ payment_method: data.method })
        .eq("id", data.order_id);
      row.payment_method = data.method;
    }
    const { readStorePaymentRules } = await import("@/lib/store/payment-rules.functions");
    try {
      const id = await srv.startOrderCharge(
        supabaseAdmin,
        order as never,
        await readStorePaymentRules(),
      );
      return { url: `/loja/pagar?c=${encodeURIComponent(id)}` };
    } catch (e) {
      console.error("[loja] abrir pagamento", (e as Error)?.message ?? e);
      throw friendly(e, "Não foi possível abrir o pagamento agora. Tente de novo em instantes.");
    }
  });

/** Token da página de pagamento (sem login: o link do orçamento vai pelo WhatsApp). */
export const getStorePayToken = createServerFn({ method: "POST" })
  .validator((i: unknown) => z.object({ c: COB }).parse(i))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const srv = await import("@/lib/store/amtpag.server");
    try {
      return await srv.checkoutTokenFor(supabaseAdmin, data.c);
    } catch (e) {
      throw friendly(e, "Não foi possível abrir este pagamento.");
    }
  });

/** Admin: confere no núcleo o pagamento do pedido e aplica o que estiver pago (o aviso faz o mesmo sozinho). */
export const adminCheckOrderPayment = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ order_id: z.string().uuid() }).parse(i))
  .handler(async ({ data }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const srv = await import("@/lib/store/amtpag.server");
    const { data: order } = await supabaseAdmin
      .from("store_orders")
      .select("amtpag_cobranca_id")
      .eq("id", data.order_id)
      .maybeSingle();
    const id = (order as { amtpag_cobranca_id: string | null } | null)?.amtpag_cobranca_id;
    if (!id) throw new Error("Este pedido não tem cobrança na AMT Pagamentos.");
    const c = await srv.getCharge(id);
    const applied = await srv.applyOrderCharge(supabaseAdmin, c);
    return { status: c.status, applied, method: c.metodo_pago, installments: c.parcelas ?? null };
  });

type QuoteForCharge = {
  id: string;
  quote_number: string | null;
  status: string;
  total: number;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  customer_document: string | null;
};

async function loadQuote(
  supabase: SupabaseClient<Database>,
  userId: string,
  id: string,
): Promise<QuoteForCharge> {
  const { data, error } = await supabase
    .from("store_quotes")
    .select(
      "id, quote_number, status, total, customer_name, customer_email, customer_phone, customer_document",
    )
    .eq("id", id)
    .eq("owner_id", userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("Orçamento não encontrado");
  return data as QuoteForCharge;
}

/** Admin: cobrança do orçamento (sinal, saldo ou total) com Pix e cartão; devolve o link para mandar ao cliente. */
export const adminCreateQuoteCharge = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid(), kind: KIND }).parse(i))
  .handler(async ({ data, context }) => {
    const quote = await loadQuote(context.supabase, context.userId, data.id);
    if (!quotePixAllowed(quote.status, data.kind)) {
      throw new Error(
        data.kind === "saldo"
          ? "O saldo só pode ser cobrado depois do sinal pago."
          : "Este orçamento já está pago ou não está mais em aberto.",
      );
    }
    const amount = quotePixAmount(Number(quote.total ?? 0), data.kind);
    if (!(amount > 0)) throw new Error("Orçamento sem valor.");
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const srv = await import("@/lib/store/amtpag.server");
    if (!srv.amtpagConfigured())
      throw new Error("A AMT Pagamentos ainda não está configurada na loja.");
    const { readStorePaymentRules } = await import("@/lib/store/payment-rules.functions");
    try {
      const id = await srv.createQuoteCharge(
        supabaseAdmin,
        quote,
        data.kind,
        amount,
        await readStorePaymentRules(),
      );
      return { kind: data.kind, amount, link: srv.payUrl(id), customerPhone: quote.customer_phone };
    } catch (e) {
      console.error("[loja] cobrança do orçamento", (e as Error)?.message ?? e);
      throw friendly(e, "Não foi possível gerar a cobrança agora.");
    }
  });

/** Admin: confere no núcleo as cobranças do orçamento e aplica o que estiver pago. */
export const adminCheckQuoteCharges = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const quote = await loadQuote(context.supabase, context.userId, data.id);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const srv = await import("@/lib/store/amtpag.server");
    const { data: rows } = await supabaseAdmin
      .from("store_quote_charges")
      .select("amtpag_cobranca_id, kind, amount, status, created_at")
      .eq("quote_id", quote.id)
      .order("created_at", { ascending: false })
      .limit(20);
    const found: Array<{
      kind: QuotePixKind;
      status: string;
      amount: number;
      date: string | null;
    }> = [];
    for (const row of (rows ?? []) as Array<{
      amtpag_cobranca_id: string;
      kind: QuotePixKind;
      amount: number;
      created_at: string;
    }>) {
      const c = await srv.getCharge(row.amtpag_cobranca_id).catch(() => null);
      if (!c) continue;
      await srv.applyQuoteCharge(supabaseAdmin, c);
      found.push({
        kind: row.kind,
        status: c.status,
        amount: Number(row.amount),
        date: c.pago_em ?? row.created_at,
      });
    }
    const { data: fresh } = await supabaseAdmin
      .from("store_quotes")
      .select("status")
      .eq("id", quote.id)
      .maybeSingle();
    return {
      status: String((fresh as { status?: string } | null)?.status ?? quote.status),
      charges: found,
    };
  });

const KIND_LABEL: Record<QuotePixKind, string> = {
  sinal: "sinal de 50%",
  saldo: "saldo",
  total: "pagamento",
};

/** Admin: manda o link de pagamento do orçamento para o WhatsApp do cliente. */
export const adminSendQuoteChargeWhatsApp = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        kind: KIND,
        amount: z.number().positive(),
        link: z.string().url().max(300),
        phone: z.string().trim().min(8).max(30).optional(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const quote = await loadQuote(context.supabase, context.userId, data.id);
    const srv = await import("@/lib/store/amtpag.server");
    if (!data.link.startsWith(`${srv.STORE_ORIGIN}/loja/pagar?c=`))
      throw new Error("Link inválido.");
    const phone = data.phone || quote.customer_phone;
    if (!phone) throw new Error("O orçamento não tem telefone do cliente.");
    const { sendWhatsAppText } = await import("@/lib/whatsapp/evolution.server");
    const name = (quote.customer_name ?? "").trim().split(/\s+/)[0];
    const value = data.amount.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    const ref = quote.quote_number ? `do orçamento ${quote.quote_number}` : "do seu orçamento";
    const text =
      `Olá${name ? `, ${name}` : ""}! Segue o link para pagar o ${KIND_LABEL[data.kind]} ${ref}: ${value}. ` +
      `Você pode pagar no Pix ou no cartão de crédito, e a confirmação chega para nós automaticamente.\n\n${data.link}`;
    const r = await sendWhatsAppText(phone, text, 600);
    if (!r.ok) throw new Error(r.error);
    return { ok: true };
  });
