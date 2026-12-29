// Admin › Configurações › Pagamentos da loja: desconto do Pix, faixas do parcelamento sem juros, juros ao mês acima
// delas, máximo de parcelas e parcela mínima. Vale para a vitrine, o checkout, o atacado e a cobrança enviada à AMT
// Pagamentos (a conta fica só em `src/lib/store/pricing.ts`).
import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import {
  adminSaveStorePaymentRules,
  getStorePaymentRules,
} from "@/lib/store/payment-rules.functions";
import { cardInstallmentOptions, formatMoney, type StorePaymentRules } from "@/lib/store/pricing";

type Draft = {
  pix: string;
  tiers: { min: string; installments: string }[];
  max: string;
  interest: string;
  minInstallment: string;
};

const pct = (rate: number) => String(Math.round(rate * 10000) / 100).replace(".", ",");
const parseNum = (v: string) => Number(String(v).replace(/\./g, "").replace(",", "."));
const parsePct = (v: string) => Number(String(v).replace(",", ".")) / 100;

function toDraft(r: StorePaymentRules): Draft {
  return {
    pix: pct(r.pixDiscountRate),
    tiers: r.freeTiers.map((t) => ({
      min: String(t.min).replace(".", ","),
      installments: String(t.installments),
    })),
    max: String(r.maxInstallments),
    interest: pct(r.monthlyInterestRate),
    minInstallment: String(r.minInstallmentValue).replace(".", ","),
  };
}

/** Rascunho → regras, ou a mensagem do primeiro erro. */
function fromDraft(d: Draft): StorePaymentRules | string {
  const pixDiscountRate = parsePct(d.pix);
  const maxInstallments = Math.round(Number(d.max));
  const monthlyInterestRate = parsePct(d.interest);
  const minInstallmentValue = parseNum(d.minInstallment);
  if (!(pixDiscountRate >= 0 && pixDiscountRate <= 0.5)) return "Desconto do Pix entre 0% e 50%.";
  if (!(maxInstallments >= 1 && maxInstallments <= 12)) return "Máximo de parcelas entre 1 e 12.";
  if (!(monthlyInterestRate >= 0 && monthlyInterestRate <= 0.1))
    return "Juros ao mês entre 0% e 10%.";
  if (!(minInstallmentValue >= 0)) return "Parcela mínima inválida.";
  const freeTiers = [];
  for (const t of d.tiers) {
    const min = parseNum(t.min);
    const installments = Math.round(Number(t.installments));
    if (!(min >= 0)) return "Valor de faixa inválido.";
    if (!(installments >= 2 && installments <= maxInstallments)) {
      return `Parcelas da faixa entre 2 e o máximo (${maxInstallments}).`;
    }
    freeTiers.push({ min, installments });
  }
  freeTiers.sort((a, b) => a.min - b.min);
  return { pixDiscountRate, freeTiers, maxInstallments, monthlyInterestRate, minInstallmentValue };
}

const PREVIEW_TOTALS = [150, 350, 700, 1200];

export function StorePaymentRulesCard() {
  const load = useServerFn(getStorePaymentRules);
  const save = useServerFn(adminSaveStorePaymentRules);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    load()
      .then((r) => setDraft(toDraft(r)))
      .catch(() => toast.error("Não foi possível carregar as regras de pagamento"));
  }, [load]);

  const parsed = useMemo(() => (draft ? fromDraft(draft) : null), [draft]);
  const rules = parsed && typeof parsed !== "string" ? parsed : null;

  const handleSave = async () => {
    if (!rules) return toast.error(typeof parsed === "string" ? parsed : "Confira os campos");
    setSaving(true);
    try {
      const saved = await save({ data: rules });
      setDraft(toDraft(saved));
      queryClient.invalidateQueries({ queryKey: ["store", "payment-rules"] });
      toast.success("Regras de pagamento salvas");
    } catch (err) {
      toast.error("Erro ao salvar", { description: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Pagamentos da loja</CardTitle>
        <CardDescription>
          Desconto do Pix e parcelamento do cartão na vitrine, no checkout e no atacado. Os
          pagamentos são processados pela AMT Pagamentos.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {!draft ? (
          <div className="space-y-3">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="pix">Desconto no Pix (%)</Label>
                <Input
                  id="pix"
                  inputMode="decimal"
                  value={draft.pix}
                  onChange={(e) => set({ pix: e.target.value })}
                />
                <p className="text-xs text-muted-foreground">
                  Sobre os produtos do varejo, sem o frete. O atacado não tem.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="max">Máximo de parcelas no cartão</Label>
                <Input
                  id="max"
                  inputMode="numeric"
                  value={draft.max}
                  onChange={(e) => set({ max: e.target.value })}
                />
              </div>
            </div>

            <Separator />

            <div className="space-y-2">
              <Label>Parcelamento sem juros (pelo total da compra, com frete)</Label>
              {draft.tiers.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  Sem faixas: o cartão sem juros fica só à vista.
                </p>
              )}
              {draft.tiers.map((t, i) => (
                <div key={i} className="flex items-center gap-2 text-sm">
                  <span className="text-muted-foreground">A partir de R$</span>
                  <Input
                    className="w-28"
                    inputMode="decimal"
                    value={t.min}
                    onChange={(e) =>
                      set({
                        tiers: draft.tiers.map((x, j) =>
                          j === i ? { ...x, min: e.target.value } : x,
                        ),
                      })
                    }
                  />
                  <span className="text-muted-foreground">até</span>
                  <Input
                    className="w-16"
                    inputMode="numeric"
                    value={t.installments}
                    onChange={(e) =>
                      set({
                        tiers: draft.tiers.map((x, j) =>
                          j === i ? { ...x, installments: e.target.value } : x,
                        ),
                      })
                    }
                  />
                  <span className="text-muted-foreground">x sem juros</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Remover faixa"
                    onClick={() => set({ tiers: draft.tiers.filter((_, j) => j !== i) })}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
              {draft.tiers.length < 12 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-1"
                  onClick={() => set({ tiers: [...draft.tiers, { min: "", installments: "" }] })}
                >
                  <Plus className="h-4 w-4" /> Adicionar faixa
                </Button>
              )}
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="interest">Juros ao mês acima da faixa (%)</Label>
                <Input
                  id="interest"
                  inputMode="decimal"
                  value={draft.interest}
                  onChange={(e) => set({ interest: e.target.value })}
                />
                <p className="text-xs text-muted-foreground">
                  0 = sem parcelas com juros. Acima de 0, as parcelas além da faixa até o máximo
                  ficam com juros (Tabela Price), pagos pelo cliente.
                </p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="minInstallment">Parcela mínima (R$)</Label>
                <Input
                  id="minInstallment"
                  inputMode="decimal"
                  value={draft.minInstallment}
                  onChange={(e) => set({ minInstallment: e.target.value })}
                />
              </div>
            </div>

            <Separator />

            <div className="space-y-2">
              <Label>Prévia no cartão</Label>
              {typeof parsed === "string" ? (
                <p className="text-xs text-destructive">{parsed}</p>
              ) : (
                rules && (
                  <div className="overflow-x-auto rounded-md border">
                    <table className="w-full text-xs">
                      <thead className="bg-muted/50 text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 text-left font-semibold">Compra</th>
                          <th className="px-3 py-2 text-left font-semibold">Sem juros</th>
                          <th className="px-3 py-2 text-left font-semibold">Maior parcelamento</th>
                        </tr>
                      </thead>
                      <tbody>
                        {PREVIEW_TOTALS.map((total) => {
                          const opts = cardInstallmentOptions(total, rules);
                          const free = [...opts].reverse().find((o) => !o.interest)!;
                          const last = opts[opts.length - 1];
                          return (
                            <tr key={total} className="border-t">
                              <td className="px-3 py-2 font-medium">{formatMoney(total)}</td>
                              <td className="px-3 py-2">
                                {free.installments}x de {formatMoney(free.installmentValue)}
                              </td>
                              <td className="px-3 py-2">
                                {last.interest
                                  ? `${last.installments}x de ${formatMoney(last.installmentValue)} (total ${formatMoney(last.total)})`
                                  : "—"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )
              )}
              <p className="text-xs text-muted-foreground">
                Na Efí, o parcelamento do cartão precisa estar "sem juros para o cliente": os juros
                cobrados são só os definidos aqui.
              </p>
            </div>

            <div className="flex justify-end">
              <Button onClick={handleSave} disabled={saving || !rules}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                Salvar
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
