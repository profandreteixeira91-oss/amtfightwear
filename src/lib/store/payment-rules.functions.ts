import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireStoreOwner } from "@/lib/auth/owner-middleware";
import { normalizePaymentRules, type StorePaymentRules } from "@/lib/store/pricing";

/**
 * Regras de pagamento da loja (parcelamento e desconto do Pix), definidas pelo dono em Configurações › Pagamentos e
 * guardadas em `app_settings.store_payment_rules`. A leitura é pública (vitrine), feita pelo servidor só desta chave;
 * a conta de cada valor fica em `pricing.ts`.
 */

const KEY = "store_payment_rules";

export async function readStorePaymentRules(): Promise<StorePaymentRules> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin
    .from("app_settings")
    .select("value")
    .eq("key", KEY)
    .maybeSingle();
  return normalizePaymentRules(data?.value);
}

export const getStorePaymentRules = createServerFn({ method: "GET" }).handler(async () =>
  readStorePaymentRules(),
);

const RulesSchema = z.object({
  pixDiscountRate: z.number().min(0).max(0.5),
  freeTiers: z
    .array(
      z.object({
        min: z.number().min(0).max(1_000_000),
        installments: z.number().int().min(2).max(12),
      }),
    )
    .max(12),
  maxInstallments: z.number().int().min(1).max(12),
  monthlyInterestRate: z.number().min(0).max(0.1),
  minInstallmentValue: z.number().min(0).max(10_000),
});

export const adminSaveStorePaymentRules = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => RulesSchema.parse(i))
  .handler(async ({ data }) => {
    const rules = normalizePaymentRules(data);
    if (rules.freeTiers.some((t) => t.installments > rules.maxInstallments)) {
      throw new Error("Uma faixa sem juros passa do máximo de parcelas.");
    }
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("app_settings")
      .upsert({ key: KEY, value: rules, updated_at: new Date().toISOString() } as never, {
        onConflict: "key",
      });
    if (error) throw new Error(error.message);
    return rules;
  });
