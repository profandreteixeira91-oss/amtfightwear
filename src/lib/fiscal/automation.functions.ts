import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireStoreOwner } from "@/lib/auth/owner-middleware";

/**
 * Parametrização fiscal por categoria. Os padrões ficam nas próprias colunas de
 * `store_categories` (ncm, cest, cfop, origem, unidade), que a emissão já lê
 * como herança do produto (`fiscal-resolve.server.ts`). A antiga tabela
 * `fiscal_category_settings` nunca existiu no banco.
 */

export const getFiscalCategorySettings = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("store_categories" as any)
      .select("id, name, ncm, cest, cfop, origem, unidade")
      .order("name");
    if (error) throw new Error(error.message);
    return ((data as any[]) || []).map((c: any) => ({
      id: c.id,
      category_id: c.id,
      store_categories: { name: c.name },
      ncm: c.ncm,
      cest: c.cest,
      cfop_internal: c.cfop,
      cfop_interstate: c.cfop ? String(c.cfop).replace(/^5/, "6") : null,
      cst_csosn: "102",
      origem: c.origem,
      unidade: c.unidade,
    }));
  });

export const saveFiscalCategorySetting = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((data: any) =>
    z
      .object({
        category_id: z.string().uuid(),
        ncm: z.string(),
        cest: z.string().optional().nullable(),
        cfop_internal: z.string(),
        origem: z.string().optional().default("0"),
        unit_commercial: z.string().optional().default("UN"),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("store_categories" as any)
      .update({
        ncm: data.ncm,
        cest: data.cest || null,
        cfop: data.cfop_internal,
        origem: data.origem,
        unidade: data.unit_commercial,
        updated_at: new Date().toISOString(),
      })
      .eq("id", data.category_id);
    if (error) throw new Error(error.message);
    return { success: true };
  });

export const getFiscalSuggestion = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .validator((data: any) => z.object({ category_id: z.string() }).parse(data))
  .handler(async ({ data, context }) => {
    const { data: cat } = await context.supabase
      .from("store_categories" as any)
      .select("ncm, cest, cfop, origem, unidade")
      .eq("id", data.category_id)
      .maybeSingle();
    return cat;
  });
