import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getStorePaymentRules } from "@/lib/store/payment-rules.functions";
import { DEFAULT_PAYMENT_RULES, type StorePaymentRules } from "@/lib/store/pricing";

/** Regras de pagamento do admin para a vitrine (enquanto carrega, valem as padrão). */
export function useStorePaymentRules(): StorePaymentRules {
  const fn = useServerFn(getStorePaymentRules);
  const { data } = useQuery({
    queryKey: ["store", "payment-rules"],
    queryFn: () => fn(),
    staleTime: 10 * 60 * 1000,
  });
  return data ?? DEFAULT_PAYMENT_RULES;
}
