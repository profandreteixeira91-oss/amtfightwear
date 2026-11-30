import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireStoreOwner } from "@/lib/auth/owner-middleware";

/**
 * NF-e real pela Nuvem Fiscal. A lógica fica em `nfe-service.server.ts`;
 * aqui só a entrada das funções de servidor usadas pelo /admin/fiscal.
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

export const downloadNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) => invoiceInput.extend({ kind: z.enum(["pdf", "xml"]) }).parse(d))
  .handler(async ({ data }) => {
    const { nfeFile } = await service();
    return nfeFile(data.invoiceId, data.kind);
  });

export const cancelNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) =>
    invoiceInput
      .extend({
        justificativa: z
          .string()
          .trim()
          .min(15, "A justificativa precisa ter pelo menos 15 caracteres.")
          .max(255, "A justificativa pode ter no máximo 255 caracteres."),
      })
      .parse(d),
  )
  .handler(async ({ data }) => {
    const { cancelNfe } = await service();
    return cancelNfe(data.invoiceId, data.justificativa);
  });

export const emailNFe = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((d: unknown) => invoiceInput.parse(d))
  .handler(async ({ data }) => {
    const { emailNfe } = await service();
    return emailNfe(data.invoiceId);
  });
