/** Regras puras do Pix de orçamento (tela e servidor). O fluxo está em `quote-pix.server.ts`. */

export type QuotePixKind = "sinal" | "saldo" | "total";

const REF_RE = /^quote:([0-9a-f-]{36}):(sinal|saldo|total)$/i;

export function quotePixReference(quoteId: string, kind: QuotePixKind): string {
  return `quote:${quoteId}:${kind}`;
}

export function parseQuotePixReference(
  ref: unknown,
): { quoteId: string; kind: QuotePixKind } | null {
  const m = REF_RE.exec(String(ref ?? ""));
  return m ? { quoteId: m[1].toLowerCase(), kind: m[2].toLowerCase() as QuotePixKind } : null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Valor de cada cobrança: sinal = metade do total; saldo = o resto (os centavos ficam no saldo). */
export function quotePixAmount(total: number, kind: QuotePixKind): number {
  const half = round2(total / 2);
  if (kind === "sinal") return half;
  if (kind === "saldo") return round2(total - half);
  return round2(total);
}

/** Status em que cada cobrança pode ser gerada. */
export function quotePixAllowed(status: string, kind: QuotePixKind): boolean {
  if (kind === "saldo") return status === "paid_50";
  return status === "draft" || status === "sent" || status === "approved";
}
