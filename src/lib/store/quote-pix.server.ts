/**
 * Pix de orçamento (conta Mercado Pago da loja). Não há tabela própria: a cobrança leva
 * `external_reference = quote:<id>:<sinal|saldo|total>`, o webhook do Mercado Pago reconhece esse prefixo e
 * a conferência manual busca no próprio Mercado Pago. O status vem sempre da API, nunca do aviso.
 *
 * Pago: sinal → paid_50; saldo ou total → paid_100. Depois, `syncQuoteEverywhere` (produção, pedido, financeiro),
 * igual à troca de status feita à mão na tela de orçamentos.
 */

import { parseQuotePixReference, type QuotePixKind } from "./quote-pix";

const PAID_RANK: Record<string, number> = { paid_50: 1, paid_100: 2 };

/**
 * Aplica um pagamento do Mercado Pago a um orçamento. Só age se o pagamento estiver aprovado e o orçamento
 * ainda não estiver no status de destino (pode ser chamado várias vezes pelo mesmo pagamento).
 */
export async function applyQuotePixPayment(payment: {
  status?: unknown;
  external_reference?: unknown;
}): Promise<{ quoteId: string; status: string; changed: boolean } | null> {
  const ref = parseQuotePixReference(payment.external_reference);
  if (!ref) return null;
  if (String(payment.status ?? "").toLowerCase() !== "approved") return null;
  return applyQuotePaid(ref.quoteId, ref.kind);
}

/**
 * Orçamento pago (Mercado Pago antigo ou AMT Pagamentos): sinal → paid_50; saldo ou total → paid_100, e depois
 * `syncQuoteEverywhere`. Não volta status (pode ser chamado várias vezes pelo mesmo pagamento).
 */
export async function applyQuotePaid(
  quoteId: string,
  kind: QuotePixKind,
): Promise<{ quoteId: string; status: string; changed: boolean } | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: quote } = await supabaseAdmin
    .from("store_quotes")
    .select("id, status")
    .eq("id", quoteId)
    .maybeSingle();
  if (!quote) return null;
  const target = kind === "sinal" ? "paid_50" : "paid_100";
  const current = String(quote.status);
  if ((PAID_RANK[current] ?? 0) >= PAID_RANK[target])
    return { quoteId: quote.id, status: current, changed: false };
  const { data: row, error } = await supabaseAdmin
    .from("store_quotes")
    .update({ status: target })
    .eq("id", quote.id)
    .select("*")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (row) {
    const { syncQuoteEverywhere } = await import("./quote-sync.server");
    await syncQuoteEverywhere(supabaseAdmin, row as never);
  }
  return { quoteId: quote.id, status: target, changed: true };
}
