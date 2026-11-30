import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { FileText, Loader2, Receipt, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { downloadNFe, getDocInvoices } from "@/lib/fiscal/emission.functions";
import { NfeWhatsAppDialog, type NfeToSend } from "@/components/store/NfeWhatsAppDialog";
import type { ChatCustomer } from "@/components/store/WhatsAppChatPicker";
import { cn } from "@/lib/utils";

/** Orçamento que pode ter NF-e: aprovado ou pago ("accepted" é o nome antigo de aprovado). */
export const NFE_QUOTE_STATUS = ["approved", "accepted", "paid_50", "paid_100"];

type DocInvoices = Awaited<ReturnType<typeof getDocInvoices>>;
export type DocInvoiceEntry = DocInvoices[string];

/** Situação fiscal dos pedidos/orçamentos visíveis na tela (uma consulta para a lista toda). */
export function useDocInvoices(orderIds: string[], quoteIds: string[]) {
  const fn = useServerFn(getDocInvoices);
  const key = [...orderIds].sort().join(",") + "|" + [...quoteIds].sort().join(",");
  return useQuery({
    queryKey: ["fiscal-doc-invoices", key],
    queryFn: () => fn({ data: { orderIds, quoteIds } }),
    enabled: orderIds.length + quoteIds.length > 0,
    staleTime: 30_000,
  });
}

/**
 * Botões de NF-e de um pedido/orçamento:
 *  - sem nota de produção autorizada: "Emitir NF-e" (abre o módulo fiscal, que valida,
 *    pede confirmação em produção e transmite);
 *  - com nota autorizada: baixar o DANFE e enviar DANFE + XML pelo WhatsApp.
 */
export function NfeDocButtons({
  entry,
  loading,
  customer,
  reference,
  size = "row",
}: {
  entry: DocInvoiceEntry | undefined;
  loading?: boolean;
  customer: ChatCustomer;
  reference?: string | null;
  size?: "row" | "card";
}) {
  const downloadFn = useServerFn(downloadNFe);
  const [busy, setBusy] = useState(false);
  const [toSend, setToSend] = useState<NfeToSend | null>(null);
  const card = size === "card";
  const btn = cn("h-8 gap-1 text-xs", card ? "rounded-full px-3" : "px-2");

  if (loading) {
    return (
      <Button size="sm" variant="outline" className={btn} disabled>
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> NF-e
      </Button>
    );
  }
  if (!entry) return null;

  const inv = entry.invoice;
  const authorized = inv?.status === "authorized" && inv.environment === "producao";
  const processing =
    inv?.environment === "producao" && (inv.status === "pending" || inv.status === "error");

  if (authorized && inv) {
    const danfe = async () => {
      setBusy(true);
      try {
        const file = await downloadFn({ data: { invoiceId: inv.id } });
        const { generateDanfe } = await import("@/lib/fiscal/danfe");
        generateDanfe(file.xml).save(`DANFE-${inv.invoice_number}-${inv.access_key}.pdf`);
      } catch (e) {
        toast.error((e as Error)?.message ?? "Não foi possível gerar o DANFE");
      } finally {
        setBusy(false);
      }
    };
    return (
      <>
        <Button
          size="sm"
          variant="outline"
          className={btn}
          onClick={danfe}
          disabled={busy}
          title={`Baixar o DANFE da NF-e nº ${inv.invoice_number}`}
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" />
          ) : (
            <FileText className="h-3.5 w-3.5" />
          )}
          NF-e {inv.invoice_number}
        </Button>
        <Button
          size="sm"
          className={cn(btn, "bg-[#25D366] text-white hover:bg-[#1ebe5a]")}
          onClick={() => setToSend(inv)}
          title="Enviar DANFE e XML pelo WhatsApp"
          aria-label={`Enviar NF-e nº ${inv.invoice_number} pelo WhatsApp`}
        >
          <Send className="h-3.5 w-3.5" /> {card ? "NF-e no WhatsApp" : "NF-e"}
        </Button>
        <NfeWhatsAppDialog
          invoice={toSend}
          customer={customer}
          reference={reference}
          onOpenChange={(o) => {
            if (!o) setToSend(null);
          }}
        />
      </>
    );
  }

  return (
    <Button size="sm" variant="outline" className={btn} asChild>
      <Link
        to="/admin/fiscal"
        search={{ orderId: entry.emit.id, type: entry.emit.type }}
        title={
          processing
            ? `NF-e nº ${inv?.invoice_number} em processamento: abra o módulo fiscal`
            : "Emitir a NF-e no módulo fiscal"
        }
      >
        <Receipt className="h-3.5 w-3.5" />
        {processing ? "NF-e processando" : "Emitir NF-e"}
      </Link>
    </Button>
  );
}
