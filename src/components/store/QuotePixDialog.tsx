import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { Copy, Loader2, QrCode, RefreshCw, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  adminCheckQuotePix,
  adminCreateQuotePix,
  adminSendQuotePixWhatsApp,
} from "@/lib/store/quote-pix.functions";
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

/** Cobrança Pix do orçamento (Mercado Pago da loja). Pago, o status muda sozinho e o pedido entra na produção. */
export function QuotePixDialog({
  quote,
  onOpenChange,
  onChanged,
}: {
  quote: QuoteLite | null;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
}) {
  const createFn = useServerFn(adminCreateQuotePix);
  const checkFn = useServerFn(adminCheckQuotePix);
  const sendFn = useServerFn(adminSendQuotePixWhatsApp);
  const [pix, setPix] = useState<Awaited<ReturnType<typeof createFn>> | null>(null);

  useEffect(() => setPix(null), [quote?.id]);

  const create = useMutation({
    mutationFn: (kind: QuotePixKind) => createFn({ data: { id: quote!.id, kind } }),
    onSuccess: setPix,
    onError: (e: Error) => toast.error(e.message),
  });
  const check = useMutation({
    mutationFn: () => checkFn({ data: { id: quote!.id } }),
    onSuccess: (r) => {
      const paid = r.payments.filter((p) => p.status === "approved");
      if (r.status !== quote?.status) {
        toast.success(
          r.status === "paid_100"
            ? "Pago 100%: orçamento atualizado."
            : "Sinal pago: orçamento atualizado.",
        );
        onChanged();
      } else if (paid.length) toast.success("Pagamento já registrado no orçamento.");
      else
        toast.message(
          r.payments.length
            ? "Pix gerado, ainda não pago."
            : "Nenhum Pix deste orçamento no Mercado Pago.",
        );
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const send = useMutation({
    mutationFn: () =>
      sendFn({ data: { id: quote!.id, kind: pix!.kind, amount: pix!.amount, copy: pix!.copy } }),
    onSuccess: () => toast.success("Pix enviado no WhatsApp do cliente"),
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
          <DialogTitle>Cobrar por Pix</DialogTitle>
          <DialogDescription>
            {quote?.quote_number} · {quote?.customer_name}. Quando o cliente paga, o orçamento muda
            para "Pago 50%" ou "Pago 100%" sozinho e entra na produção.
          </DialogDescription>
        </DialogHeader>

        {!pix ? (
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
                    <QrCode className="h-4 w-4" /> {KIND_TEXT[k]}
                  </span>
                  <span className="font-semibold tabular-nums">
                    {BRL(quotePixAmount(total, k))}
                  </span>
                </Button>
              ))
            )}
            {create.isPending ? (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" /> Gerando o Pix no Mercado Pago…
              </p>
            ) : null}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="text-center">
              <div className="text-xs uppercase text-muted-foreground">{KIND_TEXT[pix.kind]}</div>
              <div className="text-2xl font-black tabular-nums">{BRL(pix.amount)}</div>
              {pix.expiresAt ? (
                <div className="text-xs text-muted-foreground">
                  Vale até{" "}
                  {new Date(pix.expiresAt).toLocaleString("pt-BR", {
                    dateStyle: "short",
                    timeStyle: "short",
                  })}
                </div>
              ) : null}
            </div>
            {pix.qr ? <img src={pix.qr} alt="QR Code Pix" className="mx-auto h-48 w-48" /> : null}
            <div className="break-all rounded border bg-muted/40 p-2 font-mono text-[11px] leading-snug">
              {pix.copy}
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Button
                variant="outline"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(pix.copy)
                    .then(() => toast.success("Código copiado"))
                }
              >
                <Copy className="mr-1.5 h-4 w-4" /> Copiar código
              </Button>
              <Button
                className="bg-[#25D366] text-white hover:bg-[#1ebe5a]"
                disabled={send.isPending || !pix.customerPhone}
                title={pix.customerPhone ? undefined : "O orçamento não tem telefone do cliente"}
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
