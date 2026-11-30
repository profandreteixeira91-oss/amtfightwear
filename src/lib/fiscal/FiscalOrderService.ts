import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireStoreOwner } from "@/lib/auth/owner-middleware";
export type BillingOrigin = "store_order" | "quote";

export interface BillingOrder {
  id: string;
  number: string;
  /** Origem da venda (loja ou orçamento). */
  type: BillingOrigin;
  /** Documento pelo qual a NF-e é emitida: orçamento aprovado/pago vira pedido. */
  doc_type: "order" | "quote";
  customer_name: string;
  customer_document: string;
  city: string;
  state: string;
  date: string;
  total: number;
  item_count: number;
  payment_method: string | null;
  payment_status: string;
  production_status?: string;
  fiscal_status:
    | "pending"
    | "validating"
    | "ready"
    | "emitting"
    | "authorized"
    | "cancelled"
    | "error"
    | "rejected";
  responsible?: string;
  sales_channel: string;
}

export const listBillingOrders = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async ({ context }) => {
    const sb = context.supabase;
    // Notas fiscais são da loja inteira (RLS por owner_id esconderia as de outro dono).
    const admin = (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;

    const [ordersRes, quotesRes, fiscalRes] = await Promise.all([
      sb
        .from("store_orders")
        .select(
          "id, order_number, customer_name, customer_document, shipping_address, created_at, total, payment_method, payment_status, status, metadata",
        )
        .order("created_at", { ascending: false })
        .limit(100),
      // Orçamento faturável = aprovado/pago ("accepted" é o nome antigo de aprovado).
      // Normalmente já virou pedido; aqui só entram os que ainda não têm pedido.
      sb
        .from("store_quotes")
        .select(
          "id, quote_number, customer_name, customer_document, customer_address, created_at, total, status",
        )
        .in("status", ["paid_100", "paid_50", "approved", "accepted"])
        .order("created_at", { ascending: false })
        .limit(100),
      admin
        .from("fiscal_invoices")
        .select("order_id, quote_id, status, created_at")
        .order("created_at", { ascending: true }),
    ]);

    // Situação fiscal de cada pedido/orçamento: a nota autorizada vence; senão, a tentativa mais recente.
    const fiscalMap = new Map<string, string>();
    ((fiscalRes.data as any[]) ?? []).forEach((inv: any) => {
      const key = inv.order_id ?? inv.quote_id;
      if (!key) return;
      if (fiscalMap.get(key) === "authorized" && inv.status !== "cancelled") return;
      fiscalMap.set(key, inv.status);
    });

    const billingOrders: BillingOrder[] = [];

    const quotesWithOrder = new Set<string>();

    // Pedidos (da loja e os gerados de orçamento aprovado/pago)
    (ordersRes.data ?? []).forEach((o: any) => {
      const addr = o.shipping_address as any;
      const quoteId = (o.metadata as any)?.quote_id as string | undefined;
      if (quoteId) quotesWithOrder.add(quoteId);
      billingOrders.push({
        id: o.id,
        number:
          quoteId && (o.metadata as any)?.quote_number
            ? `${o.order_number} · ${(o.metadata as any).quote_number}`
            : String(o.order_number),
        type: quoteId ? "quote" : "store_order",
        doc_type: "order",
        customer_name: o.customer_name,
        customer_document: o.customer_document ?? "",
        city: addr?.city ?? "",
        state: addr?.state ?? "",
        date: o.created_at,
        // Venda de orçamento: valor cheio (o total do pedido é o valor já pago).
        total: Number((o.metadata as any)?.quote_total ?? o.total),
        item_count: 0,
        payment_method: o.payment_method,
        payment_status: o.payment_status,
        production_status: o.status,
        fiscal_status:
          ((fiscalMap.get(o.id) ?? (quoteId ? fiscalMap.get(quoteId) : undefined)) as any) ??
          "pending",
        sales_channel: quoteId
          ? "Venda Consultiva"
          : (o.metadata as any)?.wholesale
            ? "Atacado"
            : "Loja Online",
      });
    });

    // Map quotes
    (quotesRes.data ?? []).forEach((q: any) => {
      if (quotesWithOrder.has(q.id)) return;
      const addr = q.customer_address as any;
      billingOrders.push({
        id: q.id,
        number: String(q.quote_number),
        type: "quote",
        doc_type: "quote",
        customer_name: q.customer_name,
        customer_document: q.customer_document ?? "",
        city: addr?.city ?? "",
        state: addr?.state ?? "",
        date: q.date || q.created_at,
        total: q.total,
        item_count: 0,
        payment_method: "Orçamento",
        payment_status: q.status,
        fiscal_status: (fiscalMap.get(q.id) as any) ?? "pending",
        sales_channel: "Venda Consultiva",
      });
    });

    return billingOrders.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  });
