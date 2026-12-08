import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireStoreOwner } from "@/lib/auth/owner-middleware";
import { friendlyMpError } from "@/lib/store/mercadopago.functions";
import {
  quotePixAllowed,
  quotePixAmount,
  quotePixReference,
  type QuotePixKind,
} from "@/lib/store/quote-pix";

/**
 * Pix de orçamento: sinal (50%), saldo ou total, gerado na conta Mercado Pago da loja. O pagamento muda o status
 * do orçamento sozinho pelo webhook (`applyQuotePixPayment`); "Conferir pagamento" faz o mesmo sob demanda.
 */

const KIND = z.enum(["sinal", "saldo", "total"]);
const MP = "https://api.mercadopago.com";
/** Validade do Pix do orçamento. */
const PIX_HOURS = 48;

async function mpFetch<T = any>(path: string, init?: RequestInit): Promise<T> {
  const token = process.env.STORE_MERCADOPAGO_ACCESS_TOKEN;
  if (!token) throw new Error("STORE_MERCADOPAGO_ACCESS_TOKEN não configurada");
  const res = await fetch(`${MP}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let body: any = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const msg =
      body?.message || body?.cause?.[0]?.description || body?.error || `Mercado Pago ${res.status}`;
    throw new Error(friendlyMpError(String(msg)));
  }
  return body as T;
}

const onlyDigits = (s: string | null | undefined) => String(s ?? "").replace(/\D/g, "");

async function loadQuote(supabase: any, userId: string, id: string) {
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
  return data as {
    id: string;
    quote_number: string | null;
    status: string;
    total: number;
    customer_name: string | null;
    customer_email: string | null;
    customer_phone: string | null;
    customer_document: string | null;
  };
}

const KIND_LABEL: Record<QuotePixKind, string> = {
  sinal: "sinal de 50%",
  saldo: "saldo",
  total: "pagamento",
};

export const adminCreateQuotePix = createServerFn({ method: "POST" })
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
    const parts = (quote.customer_name || "Cliente").trim().split(/\s+/);
    const doc = onlyDigits(quote.customer_document);
    const ref = quote.quote_number || quote.id.slice(0, 8);
    // O Mercado Pago exige e-mail do pagador no Pix; sem o do cliente, vai um endereço do domínio da loja
    // (serve só para o comprovante do Mercado Pago).
    const email =
      quote.customer_email?.trim() ||
      `orcamento-${onlyDigits(ref) || quote.id.slice(0, 8)}@amtfightwear.com.br`;
    const payment = await mpFetch<any>("/v1/payments", {
      method: "POST",
      headers: { "X-Idempotency-Key": `${quote.id}-${data.kind}-${Date.now()}` },
      body: JSON.stringify({
        transaction_amount: amount,
        description: `Orçamento ${ref} (${KIND_LABEL[data.kind]})`,
        external_reference: quotePixReference(quote.id, data.kind),
        statement_descriptor: "AMTFIGHTWEAR",
        notification_url: "https://amtfightwear.com.br/api/public/hooks/mercadopago",
        payment_method_id: "pix",
        date_of_expiration: new Date(Date.now() + PIX_HOURS * 3600_000).toISOString(),
        payer: {
          email,
          first_name: parts[0] || "Cliente",
          last_name: parts.slice(1).join(" ") || "AMT",
          identification:
            doc.length === 11
              ? { type: "CPF", number: doc }
              : doc.length === 14
                ? { type: "CNPJ", number: doc }
                : undefined,
        },
      }),
    });
    const poi = payment?.point_of_interaction?.transaction_data ?? {};
    if (!poi.qr_code) throw new Error("O Mercado Pago não devolveu o código Pix. Tente de novo.");
    return {
      paymentId: String(payment.id ?? ""),
      kind: data.kind,
      amount,
      qr: poi.qr_code_base64 ? `data:image/png;base64,${poi.qr_code_base64}` : null,
      copy: String(poi.qr_code),
      expiresAt: (payment.date_of_expiration as string | undefined) ?? null,
      customerPhone: quote.customer_phone,
    };
  });

/** Busca no Mercado Pago os Pix deste orçamento e aplica o que estiver pago (o webhook faz o mesmo sozinho). */
export const adminCheckQuotePix = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const quote = await loadQuote(context.supabase, context.userId, data.id);
    const { applyQuotePixPayment } = await import("@/lib/store/quote-pix.server");
    const found: Array<{
      kind: QuotePixKind;
      status: string;
      amount: number;
      date: string | null;
    }> = [];
    let status = quote.status;
    for (const kind of ["sinal", "saldo", "total"] as const) {
      const ref = encodeURIComponent(quotePixReference(quote.id, kind));
      const res = await mpFetch<{ results?: any[] }>(
        `/v1/payments/search?external_reference=${ref}&sort=date_created&criteria=desc&limit=20`,
      );
      for (const p of res.results ?? []) {
        found.push({
          kind,
          status: String(p.status ?? ""),
          amount: Number(p.transaction_amount ?? 0),
          date: (p.date_approved as string | null) ?? (p.date_created as string | null) ?? null,
        });
        const applied = await applyQuotePixPayment(p);
        if (applied) status = applied.status;
      }
    }
    return { status, payments: found };
  });

/** Manda o Pix copia e cola para o WhatsApp do cliente (o código vai sozinho na 2ª mensagem, fácil de copiar). */
export const adminSendQuotePixWhatsApp = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z
      .object({
        id: z.string().uuid(),
        kind: KIND,
        amount: z.number().positive(),
        copy: z.string().trim().min(20).max(1000),
        phone: z.string().trim().min(8).max(30).optional(),
      })
      .parse(i),
  )
  .handler(async ({ data, context }) => {
    const quote = await loadQuote(context.supabase, context.userId, data.id);
    const phone = data.phone || quote.customer_phone;
    if (!phone) throw new Error("O orçamento não tem telefone do cliente.");
    const { sendWhatsAppText } = await import("@/lib/whatsapp/evolution.server");
    const name = (quote.customer_name ?? "").trim().split(/\s+/)[0];
    const value = data.amount.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
    const ref = quote.quote_number ? `do orçamento ${quote.quote_number}` : "do seu orçamento";
    const intro =
      `Olá${name ? `, ${name}` : ""}! Segue o Pix do ${KIND_LABEL[data.kind]} ${ref}: ${value}. ` +
      `Copie o código da próxima mensagem e cole no app do banco, em Pix copia e cola. ` +
      `Ele vale por ${PIX_HOURS} horas e a confirmação chega para nós automaticamente.`;
    const a = await sendWhatsAppText(phone, intro, 600);
    if (!a.ok) throw new Error(a.error);
    const b = await sendWhatsAppText(phone, data.copy, 900);
    if (!b.ok) throw new Error(b.error);
    return { ok: true };
  });
