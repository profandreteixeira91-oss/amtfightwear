import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Copy, CreditCard, Loader2, RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { adminCheckQuotePix } from "@/lib/store/quote-pix.functions";
import {
  adminCheckQuoteCharges,
  adminCreateQuoteCharge,
  adminSendQuoteChargeWhatsApp,
} from "@/lib/store/amtpag.functions";
import { quotePixAllowed, quotePixAmount, type QuotePixKind } from "@/lib/store/quote-pix";

type QuoteLite = {
  id: string;
  quote_number: string | null;
  status: string;
  total: number | string;
  customer_name: string | null;
  customer_phone: string | null;
};

const BRL = (n: number) => n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const KIND_TEXT: Record<QuotePixKind, string> = {
  sinal: "Sinal de 50%",
  saldo: "Saldo (50% restante)",
  total: "Valor total",
};

/**
 * Cobrança do orçamento pela AMT Pagamentos: um link com Pix e cartão (parcelas das regras da loja) para mandar ao
 * cliente. Pago, o status muda sozinho para "Pago 50%" ou "Pago 100%" e o pedido entra na produção. Os Pix antigos do
 * Mercado Pago ainda em aberto continuam valendo e entram no "Conferir pagamento".
 */
export function QuotePixDialog({
  quote,
  onOpenChange,
  onChanged,
}: {
  quote: QuoteLite | null;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const createFn = useServerFn(adminCreateQuoteCharge);
  const checkFn = useServerFn(adminCheckQuoteCharges);
  const checkLegacyFn = useServerFn(adminCheckQuotePix);
  const sendFn = useServerFn(adminSendQuoteChargeWhatsApp);
  const [charge, setCharge] = useState<Awaited<ReturnType<typeof createFn>> | null>(null);

  useEffect(() => setCharge(null), [quote?.id]);

  const create = useMutation({
    mutationFn: (kind: QuotePixKind) => createFn({ data: { id: quote!.id, kind } }),
    onSuccess: setCharge,
    onError: (e: Error) => toast.error(e.message),
  });
  const check = useMutation({
    mutationFn: async () => {
      const r = await checkFn({ data: { id: quote!.id } });
      // Pix antigo do Mercado Pago (gerado antes da AMT Pagamentos): best effort.
      const legacy = await checkLegacyFn({ data: { id: quote!.id } }).catch(() => null);
      const legacyPaid = (legacy?.payments ?? []).some((p) => p.status === "approved");
      return { status: legacy?.status ?? r.status, charges: r.charges, legacyPaid };
    },
    onSuccess: (r) => {
      const paid = r.charges.some((c) => c.status === "paga") || r.legacyPaid;
      if (r.status !== quote?.status) {
        toast.success(
          r.status === "paid_100"
            ? "Pago 100%: orçamento atualizado."
            : "Sinal pago: orçamento atualizado.",
        );
        onChanged();
      } else if (paid) toast.success("Pagamento já registrado no orçamento.");
      else
        toast.message(
          r.charges.length
            ? "Cobrança gerada, ainda não paga."
            : "Nenhuma cobrança deste orçamento ainda.",
        );
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const send = useMutation({
    mutationFn: () =>
      sendFn({
        data: { id: quote!.id, kind: charge!.kind, amount: charge!.amount, link: charge!.link },
      }),
    onSuccess: () => toast.success("Link enviado no WhatsApp do cliente"),
    onError: (e: Error) => toast.error(e.message),
  });

  const total = Number(quote?.total ?? 0);
  const kinds = (["sinal", "saldo", "total"] as const).filter(
    (k) => quote && quotePixAllowed(quote.status, k),
  );

  return (
    <Dialog open={!!quote} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Cobrar o orçamento</DialogTitle>
          <DialogDescription>
            {quote?.quote_number} · {quote?.customer_name}. O cliente paga no Pix ou no cartão pelo
            link. Quando paga, o orçamento muda para "Pago 50%" ou "Pago 100%" sozinho e entra na
            produção.
          </DialogDescription>
        </DialogHeader>

        {!charge ? (
          <div className="space-y-2">
            {kinds.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Este orçamento já está pago ou não está mais em aberto.
              </p>
            ) : (
              kinds.map((k) => (
                <Button
                  key={k}
                  variant="outline"
                  className="w-full justify-between"
                  disabled={create.isPending}
                  onClick={() => create.mutate(k)}
                >
                  <span className="flex items-center gap-2">
                    <CreditCard className="h-4 w-4" /> {KIND_TEXT[k]}
                  </span>
                  <span className="font-semibold tabular-nums">
                    {BRL(quotePixAmount(total, k))}
                  </span>
                </Button>
              ))
            )}
            {create.isPending ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" /> Gerando a cobrança na AMT Pagamentos…
              </p>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="text-center">
              <div className="text-xs uppercase text-muted-foreground">
                {KIND_TEXT[charge.kind]}
              </div>
              <div className="text-2xl font-black tabular-nums">{BRL(charge.amount)}</div>
              <div className="text-xs text-muted-foreground">
                Pix ou cartão de crédito · vence em 2 dias
              </div>
            </div>
            <div className="break-all rounded border bg-muted/40 p-2 font-mono text-[11px] leading-snug">
              {charge.link}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Button
                variant="outline"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(charge.link)
                    .then(() => toast.success("Link copiado"))
                }
              >
                <Copy className="mr-1.5 h-4 w-4" /> Copiar link
              </Button>
              <Button
                className="bg-[#25D366] text-white hover:bg-[#1ebe5a]"
                disabled={send.isPending || !charge.customerPhone}
                title={charge.customerPhone ? undefined : "O orçamento não tem telefone do cliente"}
                onClick={() => send.mutate()}
              >
                {send.isPending ? (
                  <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
                ) : (
                  <Send className="mr-1.5 h-4 w-4" />
                )}
                Enviar pelo WhatsApp
              </Button>
            </div>
          </div>
        )}

        <Button
          variant="ghost"
          size="sm"
          className="mt-1"
          disabled={check.isPending}
          onClick={() => check.mutate()}
        >
          {check.isPending ? (
            <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
          ) : (
            <RefreshCw className="mr-1.5 h-4 w-4" />
          )}
          Conferir pagamento
        </Button>
      </DialogContent>
    </Dialog>
  );
}
