import { createServerFn } from "@tanstack/react-start";

import { requireStoreOwner } from "@/lib/auth/owner-middleware";

/** Orçamento faturável: aprovado ou pago ("accepted" é o nome antigo de aprovado). */
const BILLABLE_QUOTE_STATUS = ["paid_100", "paid_50", "approved", "accepted"];

/**
 * Vendas prontas para NF-e, uma vez cada: pedidos pagos da loja e pedidos gerados
 * de orçamento aprovado/pago. Orçamento faturável que ainda não virou pedido
 * aparece como orçamento.
 */
export const getOrdersForFiscal = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async ({ context }) => {
    const s = context.supabase;

    const [ordersRes, quotesRes] = await Promise.all([
      s
        .from("store_orders")
        .select(
          "id, total, status, payment_status, created_at, order_number, customer_name, metadata",
        )
        .not("status", "in", "(cancelled,canceled,refunded)")
        .order("created_at", { ascending: false })
        .limit(200),
      s
        .from("store_quotes")
        .select("id, total, status, created_at, quote_number, customer_name, customer_company")
        .in("status", BILLABLE_QUOTE_STATUS)
        .order("created_at", { ascending: false })
        .limit(100),
    ]);
    if (ordersRes.error) console.error("Orders error:", ordersRes.error);
    if (quotesRes.error) console.error("Quotes error:", quotesRes.error);

    const quotesWithOrder = new Set<string>();
    const formattedOrders = ((ordersRes.data as any[]) || [])
      .filter((o) => {
        const quoteId = o.metadata?.quote_id as string | undefined;
        if (quoteId) quotesWithOrder.add(quoteId);
        return !!quoteId || o.payment_status === "paid";
      })
      .slice(0, 50)
      .map((o) => {
        const quoteNumber = o.metadata?.quote_id ? o.metadata?.quote_number : null;
        return {
          id: o.id,
          type: "order" as const,
          origin: quoteNumber ? ("quote" as const) : ("order" as const),
          number: quoteNumber
            ? `${o.order_number} · ${quoteNumber}`
            : o.order_number || o.id.slice(0, 8),
          customer: o.customer_name || "Consumidor",
          // Venda de orçamento: valor cheio (o total do pedido é o valor já pago).
          total: Number(o.metadata?.quote_total ?? o.total),
          date: o.created_at,
        };
      });

    const formattedQuotes = ((quotesRes.data as any[]) || [])
      .filter((q) => !quotesWithOrder.has(q.id))
      .map((q) => ({
        id: q.id,
        type: "quote" as const,
        origin: "quote" as const,
        number: q.quote_number || `ORC-${q.id.slice(0, 6)}`,
        customer: q.customer_company || q.customer_name || "Consumidor",
        total: Number(q.total),
        date: q.created_at,
      }));

    return [...formattedOrders, ...formattedQuotes].sort(
      (a, b) => new Date(b.date).getTime() - new Date(a.date).getTime(),
    );
  });
