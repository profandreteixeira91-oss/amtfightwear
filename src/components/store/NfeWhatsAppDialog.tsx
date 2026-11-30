import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, FileText, Loader2, Send, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { adminQuoteWhatsAppStatus } from "@/lib/store/quotes.functions";
import { downloadNFe, whatsappNFe } from "@/lib/fiscal/emission.functions";
import type { WaChat } from "@/lib/whatsapp/inbox.functions";
import {
  blobToBase64,
  chatTitle,
  WhatsAppChatPicker,
  type ChatCustomer,
} from "@/components/store/WhatsAppChatPicker";

/** Nota que vai pelo WhatsApp (precisa estar autorizada em produção). */
export type NfeToSend = {
  id: string;
  invoice_number: number;
  series?: number | null;
  total_amount: number | string;
  recipient_name?: string | null;
  access_key?: string | null;
};

const BRL = (v: number) =>
  Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function defaultMessage(inv: NfeToSend, reference?: string | null): string {
  return [
    "Olá, tudo bem? 👊",
    "",
    `Segue a Nota Fiscal Eletrônica *nº ${inv.invoice_number}* da AMT Fight Wear${reference ? ` referente a *${reference}*` : ""}.`,
    `Valor: *${BRL(Number(inv.total_amount))}*.`,
    "",
    "O DANFE (PDF) vai nesta mensagem e o XML logo em seguida.",
    "Qualquer dúvida, é só responder por aqui.",
  ].join("\n");
}

export function NfeWhatsAppDialog({
  invoice,
  customer,
  reference,
  onOpenChange,
}: {
  invoice: NfeToSend | null;
  customer: ChatCustomer;
  /** Pedido/orçamento citado na mensagem (ex.: "ORC-2026-0030"). */
  reference?: string | null;
  onOpenChange: (open: boolean) => void;
}) {
  const open = !!invoice;
  const statusFn = useServerFn(adminQuoteWhatsAppStatus);
  const downloadFn = useServerFn(downloadNFe);
  const sendFn = useServerFn(whatsappNFe);
  const wa = useQuery({
    queryKey: ["store", "quote-whatsapp-status"],
    queryFn: () => statusFn(),
    enabled: open,
    staleTime: 60_000,
  });
  const [chat, setChat] = useState<WaChat | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (invoice) setMessage(defaultMessage(invoice, reference));
  }, [invoice, reference]);

  const ready = wa.data?.configured && wa.data?.connected;

  const send = async () => {
    if (!invoice) return;
    if (!chat) {
      toast.error("Escolha a conversa do cliente");
      return;
    }
    setBusy(true);
    try {
      const file = await downloadFn({ data: { invoiceId: invoice.id } });
      const { generateDanfe } = await import("@/lib/fiscal/danfe");
      const blob = generateDanfe(file.xml).output("blob") as Blob;
      const pdf_base64 = await blobToBase64(blob);
      await sendFn({ data: { invoiceId: invoice.id, chat_id: chat.id, message, pdf_base64 } });
      toast.success(`NF-e nº ${invoice.invoice_number} enviada para ${chatTitle(chat)}`, {
        description: "DANFE (PDF) e XML enviados pelo WhatsApp da loja.",
      });
      onOpenChange(false);
    } catch (e) {
      toast.error((e as Error)?.message ?? "Não foi possível enviar");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!busy) onOpenChange(o);
      }}
    >
      <DialogContent className="max-h-[92vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="grid h-8 w-8 place-items-center rounded-full bg-[#25D366] text-white">
              <Send className="h-4 w-4" />
            </span>
            Enviar NF-e pelo WhatsApp
          </DialogTitle>
          <DialogDescription>
            O DANFE (PDF) e o XML da nota vão direto para o cliente, pelo WhatsApp da loja.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex items-center gap-3 rounded-xl border bg-muted/40 p-3">
            <FileText className="h-8 w-8 shrink-0 text-primary" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">
                {invoice?.recipient_name || customer.company || customer.name}
              </div>
              <div className="text-xs text-muted-foreground">
                NF-e nº {invoice?.invoice_number}
                {invoice?.series ? ` · série ${invoice.series}` : ""} ·{" "}
                {BRL(Number(invoice?.total_amount ?? 0))}
              </div>
            </div>
          </div>

          <WhatsAppChatPicker open={open} customer={customer} onSelect={setChat} />

          <div>
            <Label htmlFor="nfe-wa-msg" className="text-[10px] uppercase text-muted-foreground">
              Mensagem (vai junto com o DANFE)
            </Label>
            <Textarea
              id="nfe-wa-msg"
              rows={7}
              maxLength={1000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
          </div>

          {wa.isLoading ? (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Verificando o WhatsApp da loja…
            </div>
          ) : ready ? (
            <div className="flex items-center gap-2 text-xs text-emerald-700 dark:text-emerald-400">
              <CheckCircle2 className="h-3.5 w-3.5" /> WhatsApp da loja conectado
            </div>
          ) : (
            <div className="flex items-start gap-2 rounded-lg bg-amber-50 p-2.5 text-xs text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>
                {wa.data?.configured
                  ? "O WhatsApp da loja está desconectado. Reconecte em WhatsApp para enviar a nota."
                  : "O WhatsApp da loja não está configurado."}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap justify-end gap-2 border-t pt-3">
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancelar
          </Button>
          <Button
            className="bg-[#25D366] text-white hover:bg-[#1ebe5a]"
            onClick={send}
            disabled={busy || !chat || !ready}
          >
            {busy ? (
              <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
            ) : (
              <Send className="mr-1.5 h-4 w-4" />
            )}
            {busy ? "Enviando…" : "Enviar NF-e"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
