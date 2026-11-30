import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireStoreOwner } from "@/lib/auth/owner-middleware";

/**
 * NF-e direto na SEFAZ. A lógica fica em `nfe-service.server.ts`; aqui só a
 * entrada das funções de servidor usadas pelo /admin/fiscal.
 */

const docInput = z.object({
  orderId: z.string().uuid(),
  type: z.enum(["order", "quote"]).default("order"),
});
const invoiceInput = z.object({ invoiceId: z.string().uuid() });

const service = () => import("./nfe-service.server");

/** Monta e valida a nota sem transmitir nem reservar número. */
export const previewNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) => docInput.parse(d))
  .handler(async ({ data }) => {
    const { prepareNfe } = await service();
    const db = (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
    const { problems, built, environment } = await prepareNfe(db, data.type, data.orderId);
    return { ok: problems.length === 0, problems, totals: built.totals, environment };
  });

export const emitNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) => docInput.parse(d))
  .handler(async ({ data, context }) => {
    const { emitNfe } = await service();
    const r = await emitNfe(data.type, data.orderId, context.userId);
    return { success: r.status === "authorized", status: r.status, invoice: r.invoice };
  });

export const refreshNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) => invoiceInput.parse(d))
  .handler(async ({ data }) => {
    const { refreshNfe } = await service();
    return refreshNfe(data.invoiceId);
  });

/** XML legal (nfeProc) da nota; o DANFE é gerado a partir dele no navegador. */
export const downloadNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) => invoiceInput.parse(d))
  .handler(async ({ data }) => {
    const { nfeXmlFile } = await service();
    return nfeXmlFile(data.invoiceId);
  });

const text = (min: number, max: number, label: string) =>
  z
    .string()
    .trim()
    .min(min, `${label} precisa ter pelo menos ${min} caracteres.`)
    .max(max, `${label} pode ter no máximo ${max} caracteres.`);

export const cancelNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) =>
    invoiceInput.extend({ justificativa: text(15, 255, "A justificativa") }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { cancelNfe } = await service();
    return cancelNfe(data.invoiceId, data.justificativa, context.userId);
  });

export const correctNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) =>
    invoiceInput.extend({ correcao: text(15, 1000, "A correção") }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { correctNfe } = await service();
    return correctNfe(data.invoiceId, data.correcao, context.userId);
  });

export const inutilizeNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) =>
    z
      .object({
        nIni: z.coerce.number().int().min(1),
        nFin: z.coerce.number().int().min(1),
        justificativa: text(15, 255, "A justificativa"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { inutilizeNumbers } = await service();
    return inutilizeNumbers(data.nIni, data.nFin, data.justificativa, context.userId);
  });

/** Situação fiscal de pedidos/orçamentos listados (telas de Pedidos e Orçamentos). */
export const getDocInvoices = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) =>
    z
      .object({
        orderIds: z.array(z.string().uuid()).max(300).default([]),
        quoteIds: z.array(z.string().uuid()).max(300).default([]),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const { docInvoices } = await service();
    return docInvoices(data.orderIds, data.quoteIds);
  });

/** Envia DANFE (PDF gerado na tela) + XML da NF-e pelo WhatsApp da loja. */
export const whatsappNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) =>
    z
      .object({
        invoiceId: z.string().uuid(),
        chat_id: z.string().uuid("Escolha a conversa do cliente"),
        message: z.string().trim().max(1000).default(""),
        pdf_base64: z.string().min(100).max(15_000_000),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const { whatsappNfe } = await service();
    return whatsappNfe(data.invoiceId, data.chat_id, data.message, data.pdf_base64);
  });

export const emailNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) => invoiceInput.parse(d))
  .handler(async ({ data }) => {
    const { emailNfe } = await service();
    return emailNfe(data.invoiceId);
  });
