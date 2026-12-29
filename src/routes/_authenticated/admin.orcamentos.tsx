import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  FileText, Plus, Trash2, Download, Search, Pencil, Settings2, Save, X,
  Package, Users, CheckCircle2, Clock,
} from "lucide-react";
import {
  adminListQuotes, adminSaveQuote, adminDeleteQuote,
  adminGetQuoteSettings, adminSaveQuoteSettings,
} from "@/lib/store/quotes.functions";
import { adminListStoreProducts, adminListStoreCategories } from "@/lib/store/store.functions";
import { buildQuotePdf } from "@/lib/store/quote-pdf";
import { dayISO } from "@/lib/dates";
import { adminProductionLoad } from "@/lib/store/production.functions";
import { forecastReady, type ProductionLoad } from "@/lib/store/production-forecast";
import { QuoteSizeGridDialog, detectPresetKey, type SizeLine } from "@/components/store/QuoteSizeGridDialog";
import { Skeleton } from "@/components/ui/skeleton";
import { PageShell } from "@/components/common/PageShell";
import { StatCard } from "@/components/common/StatCard";
import { EmptyState } from "@/components/common/EmptyState";
import { ErrorState } from "@/components/common/ErrorState";
import { useConfirm } from "@/components/common/ConfirmDialog";
import { QUOTE_STATUS_META } from "@/lib/store/quote-status";
import { adminCrmCustomerProfile, adminCrmSaveDeal } from "@/lib/store/crm.functions";
import { adminQuoteFromWhatsApp, type QuoteDraftFromMessage } from "@/lib/store/quote-from-message.functions";
import { QuoteMessageDialog, QuoteMessageReview } from "@/components/store/QuoteFromMessage";
import { lineToItem } from "@/lib/store/quote-from-message";
import { MessageSquareText, QrCode, Send } from "lucide-react";
import { QuoteWhatsAppDialog } from "@/components/store/QuoteWhatsAppDialog";
import { QuotePixDialog } from "@/components/store/QuotePixDialog";
import { NfeDocButtons, NFE_QUOTE_STATUS, useDocInvoices } from "@/components/store/NfeDocButtons";

export const Route = createFileRoute("/_authenticated/admin/orcamentos")({
  // Permite abrir já filtrado (ex.: card "Orçamentos sem resposta" do Início) ou já com um
  // novo orçamento do cliente do CRM (cliente) e vinculado à oportunidade (oportunidade).
  // wa (+ msgs): abre um orçamento novo lido das mensagens de uma conversa do WhatsApp da loja.
  validateSearch: (search: Record<string, unknown>): {
    status?: string; cliente?: string; oportunidade?: string; wa?: string; msgs?: string;
  } => {
    const uuid = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);
    const ids = typeof search.msgs === "string"
      ? search.msgs.split(",").filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 30).join(",")
      : "";
    return {
      status: typeof search.status === "string" && search.status in STATUS ? search.status : undefined,
      cliente: uuid(search.cliente),
      oportunidade: uuid(search.oportunidade),
      wa: uuid(search.wa),
      msgs: ids || undefined,
    };
  },
  head: () => ({
    meta: [
      { title: "Orçamentos — AMT Fight Wear" },
      { name: "description", content: "Monte orçamentos com produtos, quantidades e valores e gere um PDF assinado com a logo da AMT Fight Wear." },
      { property: "og:title", content: "Orçamentos — AMT Fight Wear" },
      { property: "og:description", content: "Módulo de orçamentos comerciais da AMT Fight Wear com emissão de PDF assinado." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: QuotesPage,
});

const BRL = (v: number) => Number(v || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const brDate = (v?: string | null) => {
  if (!v) return "—";
  const m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[3]}/${m[2]}/${m[1]}`;
  const d = new Date(v);
  return isNaN(d.getTime()) ? "—" : d.toLocaleDateString("pt-BR");
};

const STATUS = QUOTE_STATUS_META;

type Item = {
  product_id: string | null;
  name: string;
  sku?: string | null;
  description?: string | null;
  image_url?: string | null;
  quantity: number;
  unit_price: number;
  /** Item vindo da mensagem do cliente (liga ao painel de revisão; não é salvo). */
  _ref?: string;
};

/** Previsão pela fila real da oficina, para escrever um prazo que dá para cumprir. */
function ProductionForecastHint({ load, newPieces }: { load: ProductionLoad | undefined; newPieces: number }) {
  if (!load) return null;
  const f = forecastReady(load, newPieces);
  return (
    <p className="mt-1 text-[11px] leading-snug text-muted-foreground">
      <Clock className="mr-1 inline h-3 w-3" />
      Fila da produção: {load.queuePieces} peça(s)
      {f ? (
        <>
          {" "}· ritmo de {load.dailyRate.toFixed(1).replace(".", ",")}/dia útil. Com {newPieces} peça(s) deste orçamento,
          fica pronto em ~{f.businessDays} dias úteis ({f.date.toLocaleDateString("pt-BR")}), sem contar o frete.
        </>
      ) : (
        <> · sem peças finalizadas nos últimos 30 dias para medir o ritmo.</>
      )}
    </p>
  );
}

const emptyForm = () => ({
  id: null as string | null,
  quote_number: "",
  status: "draft" as const,
  customer_name: "",
  customer_company: "",
  customer_document: "",
  customer_email: "",
  customer_phone: "",
  customer_address: { zip: "", street: "", number: "", complement: "", neighborhood: "", city: "", state: "" },
  items: [] as Item[],
  discount: 0,
  shipping_cost: 0,
  valid_until: dayISO(Date.now() + 15 * 864e5),
  payment_terms: "",
  delivery_terms: "",
  notes: "",
  signer_name: "",
  signer_role: "",
  signature_image: "",
});

function QuotesPage() {
  const qc = useQueryClient();
  const listFn = useServerFn(adminListQuotes);
  const saveFn = useServerFn(adminSaveQuote);
  const delFn = useServerFn(adminDeleteQuote);
  const productsFn = useServerFn(adminListStoreProducts);
  const categoriesFn = useServerFn(adminListStoreCategories);
  const getSettingsFn = useServerFn(adminGetQuoteSettings);
  const saveSettingsFn = useServerFn(adminSaveQuoteSettings);

  const [editorOpen, setEditorOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [toDelete, setToDelete] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ url: string; filename: string; row?: any } | null>(null);
  const [waQuote, setWaQuote] = useState<any | null>(null);
  const [pixQuote, setPixQuote] = useState<any | null>(null);
  const [q, setQ] = useState("");
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const initialStatus = search.status;
  const [statusFilter, setStatusFilter] = useState(initialStatus ?? "all");
  const [form, setForm] = useState(emptyForm());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sizeTarget, setSizeTarget] = useState<{ index: number; presetKey: string | null } | null>(null);
  // Estado do formulário ao abrir o editor: fechar com alterações pede confirmação.
  const [formSnapshot, setFormSnapshot] = useState("");
  const [confirmDiscard, confirmDiscardDialog] = useConfirm();

  const quotes = useQuery({ queryKey: ["store", "quotes"], queryFn: () => listFn() });
  const products = useQuery({ queryKey: ["store", "products-min"], queryFn: () => productsFn() });
  const settings = useQuery({ queryKey: ["store", "quote-settings"], queryFn: () => getSettingsFn() });
  const categories = useQuery({ queryKey: ["store", "categories-min"], queryFn: () => categoriesFn() });
  const loadFn = useServerFn(adminProductionLoad);
  const productionLoad = useQuery({
    queryKey: ["store", "production-load"],
    queryFn: () => loadFn(),
    enabled: editorOpen,
    staleTime: 5 * 60_000,
  });

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase();
    return (quotes.data ?? []).filter((r: any) => {
      if (statusFilter !== "all" && r.status !== statusFilter) return false;
      if (!term) return true;
      return [r.quote_number, r.customer_name, r.customer_company, r.customer_email]
        .filter(Boolean).some((v: string) => String(v).toLowerCase().includes(term));
    });
  }, [quotes.data, q, statusFilter]);

  // NF-e só para orçamento aprovado ou pago (emite pelo pedido gerado dele).
  const nfeQuoteIds = useMemo(
    () => rows.filter((r: any) => NFE_QUOTE_STATUS.includes(r.status)).map((r: any) => r.id as string),
    [rows],
  );
  const nfeDocs = useDocInvoices([], nfeQuoteIds);

  const kpis = useMemo(() => {
    const all = quotes.data ?? [];
    return {
      total: all.length,
      approved: all.filter((r: any) => r.status === "approved").length,
      open: all.filter((r: any) => r.status === "draft" || r.status === "sent").length,
      paid: all
        .filter((r: any) => r.status === "paid_50" || r.status === "paid_100")
        .reduce((a: number, r: any) => a + Number(r.total || 0) * (r.status === "paid_50" ? 0.5 : 1), 0),
      value: all.filter((r: any) => r.status === "approved" || r.status === "paid_50" || r.status === "paid_100").reduce((a: number, r: any) => a + Number(r.total || 0), 0),
    };
  }, [quotes.data]);

  const subtotal = form.items.reduce((a, it) => a + it.quantity * it.unit_price, 0);
  const total = Math.max(0, subtotal - Number(form.discount || 0) + Number(form.shipping_cost || 0));

  const openNew = (customer?: Partial<ReturnType<typeof emptyForm>>) => {
    const s: any = settings.data ?? {};
    const next = {
      ...emptyForm(),
      ...customer,
      payment_terms: s.payment_terms || "",
      delivery_terms: s.delivery_terms || "",
      signer_name: s.signer_name || "",
      signer_role: s.signer_role || "",
      signature_image: s.signature_image || "",
    };
    setForm(next);
    setFormSnapshot(JSON.stringify(next));
    setMsgDraft(null);
    setEditorOpen(true);
  };

  // Orçamento lido de uma mensagem (WhatsApp da loja ou texto colado): abre o editor já com os itens e o painel
  // de revisão (o que foi entendido, avisos e troca de modelo).
  const [msgDraft, setMsgDraft] = useState<QuoteDraftFromMessage | null>(null);
  const [msgDialogOpen, setMsgDialogOpen] = useState(false);
  const fromWhatsAppFn = useServerFn(adminQuoteFromWhatsApp);
  const openFromDraft = (draft: QuoteDraftFromMessage) => {
    const c = draft.customer;
    openNew({
      ...(c
        ? {
            customer_name: c.name,
            customer_company: c.company,
            customer_email: c.email,
            customer_phone: c.phone,
            customer_document: c.document,
            customer_address: { ...emptyForm().customer_address, city: c.city, state: c.state },
          }
        : {}),
      items: draft.lines.map(lineToItem),
    });
    setMsgDraft(draft);
  };
  useEffect(() => {
    if (!search.wa || settings.isLoading) return;
    const chatId = search.wa;
    const messageIds = search.msgs ? search.msgs.split(",") : undefined;
    void navigate({ search: { status: search.status }, replace: true });
    const t = toast.loading("Lendo as mensagens do cliente…");
    fromWhatsAppFn({ data: { chatId, messageIds } })
      .then((draft) => {
        toast.dismiss(t);
        if (!draft.lines.length) toast.info("Não encontrei produtos nas mensagens: complete o orçamento à mão.");
        openFromDraft(draft);
      })
      .catch((e: Error) => {
        toast.dismiss(t);
        toast.error(e.message);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.wa, settings.isLoading]);

  // Vindo do CRM (?cliente=…&oportunidade=…): abre um orçamento novo com os dados do cliente.
  // Ao salvar, o orçamento fica vinculado à oportunidade.
  const profileFn = useServerFn(adminCrmCustomerProfile);
  const saveDealFn = useServerFn(adminCrmSaveDeal);
  const linkDeal = useRef<string | null>(null);
  useEffect(() => {
    if (!search.cliente || settings.isLoading) return;
    const id = search.cliente;
    linkDeal.current = search.oportunidade ?? null;
    void navigate({ search: { status: search.status }, replace: true });
    profileFn({ data: { id } })
      .then(({ customer: c }) =>
        openNew({
          customer_name: c.full_name ?? "",
          customer_company: c.company ?? "",
          customer_email: c.email ?? "",
          customer_phone: c.phone ?? "",
          customer_document: c.document ?? "",
          customer_address: { ...emptyForm().customer_address, city: c.city ?? "", state: c.state ?? "" },
        }),
      )
      .catch((e: Error) => toast.error(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search.cliente, settings.isLoading]);

  const openEdit = (r: any) => {
    const next = {
      id: r.id,
      quote_number: r.quote_number ?? "",
      status: r.status ?? "draft",
      customer_name: r.customer_name ?? "",
      customer_company: r.customer_company ?? "",
      customer_document: r.customer_document ?? "",
      customer_email: r.customer_email ?? "",
      customer_phone: r.customer_phone ?? "",
      customer_address: { zip: "", street: "", number: "", complement: "", neighborhood: "", city: "", state: "", ...(r.customer_address ?? {}) },
      items: (r.items ?? []).map((it: any) => ({ ...it, quantity: Number(it.quantity), unit_price: Number(it.unit_price) })),
      discount: Number(r.discount ?? 0),
      shipping_cost: Number(r.shipping_cost ?? 0),
      valid_until: r.valid_until ?? "",
      payment_terms: r.payment_terms ?? "",
      delivery_terms: r.delivery_terms ?? "",
      notes: r.notes ?? "",
      signer_name: r.signer_name ?? "",
      signer_role: r.signer_role ?? "",
      signature_image: r.signature_image ?? "",
    };
    setForm(next);
    setFormSnapshot(JSON.stringify(next));
    setMsgDraft(null);
    setEditorOpen(true);
  };

  const requestCloseEditor = async () => {
    if (busy) return;
    if (JSON.stringify(form) !== formSnapshot) {
      const ok = await confirmDiscard({
        title: "Descartar as alterações do orçamento?",
        description: "Você fez alterações que ainda não foram salvas.",
        confirmLabel: "Descartar",
      });
      if (!ok) return;
    }
    setEditorOpen(false);
  };

  const addProduct = (id: string) => {
    const p: any = (products.data ?? []).find((x: any) => x.id === id);
    if (!p) return;
    const newItem: Item = {
      product_id: p.id, name: p.name, sku: p.slug ?? null, description: "",
      image_url: p.image_url ?? null, quantity: 1, unit_price: Number(p.price ?? 0),
    };
    const presetKey = detectPresetKey(String(p.name ?? ""));
    if (presetKey) {
      setForm((f) => ({ ...f, items: [...f.items, newItem] }));
      setSizeTarget({ index: form.items.length, presetKey });
      setPickerOpen(false);
      return;
    }
    setForm((f) => {
      const idx = f.items.findIndex((i) => i.product_id === id);
      if (idx >= 0) {
        const items = [...f.items];
        items[idx] = { ...items[idx], quantity: items[idx].quantity + 1 };
        return { ...f, items };
      }
      return { ...f, items: [...f.items, newItem] };
    });
  };

  // Item livre novo: a janela rola até ele e o cursor já vai para o nome (sem voltar ao topo para adicionar outro).
  const itemNameRefs = useRef<Array<HTMLInputElement | null>>([]);
  const [focusItem, setFocusItem] = useState<number | null>(null);
  useEffect(() => {
    if (focusItem === null) return;
    const el = itemNameRefs.current[focusItem];
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.focus({ preventScroll: true });
    setFocusItem(null);
  }, [focusItem, form.items.length]);

  const addBlank = () => {
    setFocusItem(form.items.length);
    setForm((f) => ({ ...f, items: [...f.items, { product_id: null, name: "", quantity: 1, unit_price: 0, description: "" }] }));
  };

  /** Enter em qualquer campo do último item adiciona o próximo item livre. */
  const enterAddsItem = (i: number) => (e: { key: string; shiftKey: boolean; preventDefault: () => void }) => {
    if (e.key !== "Enter" || e.shiftKey || i !== form.items.length - 1) return;
    e.preventDefault();
    addBlank();
  };

  const updItem = (i: number, patch: Partial<Item>) =>
    setForm((f) => ({ ...f, items: f.items.map((it, ix) => (ix === i ? { ...it, ...patch } : it)) }));

  const rmItem = (i: number) => setForm((f) => ({ ...f, items: f.items.filter((_, ix) => ix !== i) }));

  const applySizes = (index: number, lines: SizeLine[]) =>
    setForm((f) => {
      const base = f.items[index];
      if (!base) return f;
      const expanded: Item[] = lines.map((l) => ({
        ...base, name: `${base.name.trim() || "Item"} — Tam. ${l.size}`, quantity: l.quantity, unit_price: l.unit_price,
      }));
      return { ...f, items: [...f.items.slice(0, index), ...expanded, ...f.items.slice(index + 1)] };
    });

  const openSizesFor = (i: number) => {
    const it = form.items[i];
    if (!it) return;
    setSizeTarget({ index: i, presetKey: detectPresetKey(it.name) });
  };

  const save = async () => {
    if (!form.customer_name.trim()) { toast.error("Informe o nome do cliente"); return; }
    if (!form.items.length) { toast.error("Adicione ao menos um produto"); return; }
    if (form.items.some((i) => !i.name.trim())) { toast.error("Todos os itens precisam de descrição"); return; }
    setBusy(true);
    try {
      const saved: any = await saveFn({ data: { ...form, valid_until: form.valid_until || null } as any });
      toast.success("Orçamento salvo");
      if (linkDeal.current && saved?.id) {
        const dealId = linkDeal.current;
        linkDeal.current = null;
        await saveDealFn({
          data: { id: dealId, quote_id: saved.id, stage: saved.status === "sent" ? "orcamento_enviado" : "orcamento_preparacao" },
        })
          .then(() => toast.success("Orçamento vinculado à oportunidade"))
          .catch((e: Error) => toast.error(e.message));
      }
      qc.invalidateQueries({ queryKey: ["store", "quotes"] });
      setEditorOpen(false);
      return saved;
    } catch (e: any) {
      toast.error(e?.message ?? "Erro ao salvar");
    } finally {
      setBusy(false);
    }
  };

  /** PDF do orçamento (mesmo arquivo da pré-visualização e do envio pelo WhatsApp). */
  const makePdf = async (r: any) => {
    const s: any = settings.data ?? {};
    return buildQuotePdf({
        quote_number: r.quote_number,
        created_at: r.created_at,
        valid_until: r.valid_until,
        customer_name: r.customer_name,
        customer_company: r.customer_company,
        customer_document: r.customer_document,
        customer_email: r.customer_email,
        customer_phone: r.customer_phone,
        customer_address: r.customer_address,
        items: (r.items ?? []).map((it: any) => ({
          name: it.name, sku: it.sku, description: it.description,
          quantity: Number(it.quantity), unit_price: Number(it.unit_price),
        })),
        discount: Number(r.discount ?? 0),
        shipping_cost: Number(r.shipping_cost ?? 0),
        subtotal: Number(r.subtotal ?? 0),
        total: Number(r.total ?? 0),
        payment_terms: r.payment_terms,
        delivery_terms: r.delivery_terms,
        notes: r.notes,
        signer_name: r.signer_name || s.signer_name,
        signer_role: r.signer_role || s.signer_role,
        signature_image: r.signature_image || s.signature_image,
        company: s,
      });
  };

  const generatePdf = async (r: any) => {
    try {
      const { url, filename } = await makePdf(r);
      setPreview((prev) => {
        if (prev?.url) URL.revokeObjectURL(prev.url);
        return { url, filename, row: r };
      });
    } catch (e: any) {
      toast.error(e?.message ?? "Erro ao gerar PDF");
    }
  };

  const closePreview = () => {
    setPreview((prev) => {
      if (prev?.url) URL.revokeObjectURL(prev.url);
      return null;
    });
  };

  const downloadPreview = () => {
    if (!preview) return;
    const a = document.createElement("a");
    a.href = preview.url;
    a.download = preview.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast.success("PDF baixado");
  };


  const saveAndPdf = async () => {
    const saved = await save();
    if (saved) await generatePdf(saved);
  };

  const doDelete = async () => {
    if (!toDelete) return;
    setBusy(true);
    try {
      await delFn({ data: { id: toDelete.id } });
      toast.success("Orçamento removido");
      setToDelete(null);
      qc.invalidateQueries({ queryKey: ["store", "quotes"] });
    } catch (e: any) {
      toast.error(e?.message ?? "Erro ao remover");
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageShell
        eyebrow="AMT Fight Wear"
        title="Orçamentos"
        description="Selecione produtos, ajuste quantidades e valores e emita um PDF assinado para enviar ao cliente."
        actions={
          <>
            <Button variant="outline" onClick={() => setSettingsOpen(true)}>
              <Settings2 className="mr-1.5 h-4 w-4" /> Dados do emissor
            </Button>
            <Button variant="outline" onClick={() => setMsgDialogOpen(true)} title="Cole o pedido do cliente e o orçamento sai pronto para revisar">
              <MessageSquareText className="mr-1.5 h-4 w-4" /> Da mensagem
            </Button>
            <Button onClick={() => openNew()}>
              <Plus className="mr-1.5 h-4 w-4" /> Novo orçamento
            </Button>
          </>
        }
      >
        {/* KPIs */}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <StatCard index={0} icon={FileText} label="Orçamentos" value={kpis.total} loading={quotes.isLoading} />
          <StatCard index={1} icon={Clock} label="Em aberto" value={kpis.open} loading={quotes.isLoading} hint="rascunhos e enviados" />
          <StatCard index={2} icon={CheckCircle2} label="Aprovados" value={kpis.approved} loading={quotes.isLoading} />
          <StatCard index={3} icon={Users} label="Recebido" value={BRL(kpis.paid)} loading={quotes.isLoading} />
        </div>

        {/* Filtros */}
        <div className="flex flex-col gap-2 rounded-lg border bg-card p-3 shadow-sm sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/80" />
            <Input className="h-9 pl-8" placeholder="Buscar por número, cliente ou empresa..." value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="h-9 sm:w-[170px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Todos os status</SelectItem>
              {Object.entries(STATUS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>

        {/* Lista */}
        {quotes.error ? (
          <ErrorState message={(quotes.error as Error).message} onRetry={() => quotes.refetch()} />
        ) : quotes.isLoading ? (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2].map((i) => <Skeleton key={i} className="h-40 rounded-xl" />)}
          </div>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={FileText}
            title={(quotes.data ?? []).length === 0 ? "Nenhum orçamento por aqui" : "Nenhum orçamento neste filtro"}
            description={
              (quotes.data ?? []).length === 0
                ? "Crie o primeiro orçamento e gere o PDF assinado em segundos."
                : "Ajuste a busca ou o filtro de status."
            }
            action={
              (quotes.data ?? []).length === 0 ? (
                <Button onClick={() => openNew()}>
                  <Plus className="mr-1.5 h-4 w-4" /> Novo orçamento
                </Button>
              ) : (
                <Button variant="outline" size="sm" onClick={() => { setQ(""); setStatusFilter("all"); }}>
                  Limpar filtros
                </Button>
              )
            }
          />
        ) : (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {rows.map((r: any) => (
              <Card key={r.id} className="group overflow-hidden border-border transition hover:shadow-md">
                <CardHeader className="pb-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <CardTitle className="truncate text-base">{r.customer_name}</CardTitle>
                      <p className="mt-0.5 truncate text-xs text-muted-foreground">
                        {r.quote_number}{r.customer_company ? ` · ${r.customer_company}` : ""}
                      </p>
                    </div>
                    <Badge className={`shrink-0 border-0 ${STATUS[r.status]?.cls ?? ""}`}>{STATUS[r.status]?.label ?? r.status}</Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex items-end justify-between">
                    <div>
                      <div className="text-[10px] uppercase tracking-wider text-muted-foreground/80">Total</div>
                      <div className="text-xl font-black tabular-nums">{BRL(Number(r.total))}</div>
                    </div>
                    <div className="text-right text-xs text-muted-foreground">
                      <div>{(r.items ?? []).length} item(ns)</div>
                      <div>Validade {brDate(r.valid_until)}</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <Button size="sm" className="h-8 rounded-full bg-foreground hover:bg-foreground/90" onClick={() => generatePdf(r)}>
                      <Download className="mr-1 h-3.5 w-3.5" /> PDF
                    </Button>
                    <Button
                      size="sm"
                      className="h-8 rounded-full bg-[#25D366] text-white hover:bg-[#1ebe5a]"
                      onClick={() => setWaQuote(r)}
                      aria-label={`Enviar ${r.quote_number} pelo WhatsApp`}
                    >
                      <Send className="mr-1 h-3.5 w-3.5" /> WhatsApp
                    </Button>
                    {["draft", "sent", "approved", "paid_50"].includes(r.status) && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-8 rounded-full"
                        onClick={() => setPixQuote(r)}
                        aria-label={`Cobrar ${r.quote_number} (Pix ou cartão)`}
                      >
                        <QrCode className="mr-1 h-3.5 w-3.5" /> {r.status === "paid_50" ? "Cobrar saldo" : "Cobrar"}
                      </Button>
                    )}
                    {NFE_QUOTE_STATUS.includes(r.status) && (
                      <NfeDocButtons
                        size="card"
                        entry={nfeDocs.data?.[`quote:${r.id}`]}
                        loading={nfeDocs.isLoading}
                        customer={{ name: r.customer_name, company: r.customer_company, phone: r.customer_phone }}
                        reference={r.quote_number}
                      />
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-8 w-8 rounded-full p-0"
                      onClick={() => openEdit(r)}
                      title="Editar"
                      aria-label={`Editar ${r.quote_number}`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </Button>
                    <Button size="sm" variant="ghost" className="ml-auto h-8 w-8 rounded-full p-0 text-primary hover:text-primary" onClick={() => setToDelete(r)} title="Remover" aria-label={`Remover ${r.quote_number}`}>
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </PageShell>

      <QuoteMessageDialog open={msgDialogOpen} onOpenChange={setMsgDialogOpen} onDraft={openFromDraft} />

      {/* Editor */}
      <Dialog open={editorOpen} onOpenChange={(o) => { if (o) setEditorOpen(true); else void requestCloseEditor(); }}>
        <DialogContent
          className="max-h-[92vh] max-w-4xl overflow-y-auto"
          // Clique fora (fundo escuro, avisos na tela) nunca fecha o orçamento.
          onInteractOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>{form.id ? `Editar ${form.quote_number}` : "Novo orçamento"}</DialogTitle>
            <DialogDescription>Preencha os dados do cliente, escolha os produtos e ajuste valores.</DialogDescription>
          </DialogHeader>

          <div className="space-y-6">
            {/* Cliente */}
            <section className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Dados do cliente</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Nome *" value={form.customer_name} onChange={(v) => setForm({ ...form, customer_name: v })} />
                <Field label="Empresa" value={form.customer_company} onChange={(v) => setForm({ ...form, customer_company: v })} />
                <Field
                  label="CPF / CNPJ"
                  value={form.customer_document}
                  onChange={async (v) => {
                    const clean = v.replace(/\D/g, "");
                    setForm({ ...form, customer_document: v });
                    if (clean.length === 14) {
                      try {
                        const res = await fetch(`https://publica.cnpj.ws/cnpj/${clean}`);
                        if (res.ok) {
                          const data = await res.json();
                          setForm((f) => ({
                            ...f,
                            customer_company: data.razao_social || f.customer_company,
                            customer_address: {
                              ...f.customer_address,
                              zip: data.estabelecimento.cep || f.customer_address.zip,
                              street: data.estabelecimento.logradouro || f.customer_address.street,
                              number: data.estabelecimento.numero || f.customer_address.number,
                              complement: data.estabelecimento.complemento || f.customer_address.complement,
                              neighborhood: data.estabelecimento.bairro || f.customer_address.neighborhood,
                              city: data.estabelecimento.cidade.nome || f.customer_address.city,
                              state: data.estabelecimento.estado.sigla || f.customer_address.state,
                            },
                          }));
                          toast.success("Dados da empresa importados");
                        }
                      } catch (e) {
                        console.error("CNPJ error", e);
                      }
                    }
                  }}
                />
                <Field label="Telefone" value={form.customer_phone} onChange={(v) => setForm({ ...form, customer_phone: v })} />
                <Field label="E-mail" value={form.customer_email} onChange={(v) => setForm({ ...form, customer_email: v })} />
                <Field
                  label="CEP"
                  value={form.customer_address.zip}
                  onChange={async (v) => {
                    const clean = v.replace(/\D/g, "");
                    setForm({ ...form, customer_address: { ...form.customer_address, zip: v } });
                    if (clean.length === 8) {
                      try {
                        const res = await fetch(`https://viacep.com.br/ws/${clean}/json/`);
                        const data = await res.json();
                        if (!data.erro) {
                          setForm((f) => ({
                            ...f,
                            customer_address: {
                              ...f.customer_address,
                              street: data.logradouro || f.customer_address.street,
                              neighborhood: data.bairro || f.customer_address.neighborhood,
                              city: data.localidade || f.customer_address.city,
                              state: data.uf || f.customer_address.state,
                            },
                          }));
                          toast.success("Endereço preenchido");
                        }
                      } catch (e) {
                        console.error("CEP error", e);
                      }
                    }
                  }}
                />
                <Field label="Endereço" value={form.customer_address.street} onChange={(v) => setForm({ ...form, customer_address: { ...form.customer_address, street: v } })} />
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Número" value={form.customer_address.number} onChange={(v) => setForm({ ...form, customer_address: { ...form.customer_address, number: v } })} />
                  <Field label="Bairro" value={form.customer_address.neighborhood} onChange={(v) => setForm({ ...form, customer_address: { ...form.customer_address, neighborhood: v } })} />
                </div>
                <Field label="Cidade" value={form.customer_address.city} onChange={(v) => setForm({ ...form, customer_address: { ...form.customer_address, city: v } })} />
                <Field label="UF" value={form.customer_address.state} onChange={(v) => setForm({ ...form, customer_address: { ...form.customer_address, state: v } })} />
              </div>
            </section>

            {msgDraft ? (
              <QuoteMessageReview
                draft={msgDraft}
                items={form.items}
                onReplace={(ref, item) =>
                  setForm((f) => ({ ...f, items: f.items.map((it) => (it._ref === ref ? { ...it, ...item } : it)) }))
                }
                onClose={() => setMsgDraft(null)}
              />
            ) : null}

            {/* Itens */}
            <section className="space-y-3">
              {/* Fica fixa no topo da janela enquanto a lista de produtos rola. */}
              <div className="sticky -top-6 z-10 -mx-6 flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-6 py-2 shadow-sm">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                  Produtos{form.items.length ? ` · ${form.items.length} ${form.items.length === 1 ? "item" : "itens"}` : ""}
                </h3>
                <div className="flex gap-2">
                  <Button type="button" size="sm" className="h-9" onClick={() => setPickerOpen(true)}>
                    <Package className="mr-1 h-3.5 w-3.5" /> Adicionar do catálogo
                  </Button>
                  <Button type="button" variant="outline" size="sm" className="h-9" onClick={addBlank}>
                    <Plus className="mr-1 h-3.5 w-3.5" /> Item livre
                  </Button>
                </div>
              </div>


              {form.items.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
                  <Package className="mx-auto mb-2 h-6 w-6 text-muted-foreground/50" />
                  Nenhum produto adicionado
                  <div className="mt-3 flex flex-wrap justify-center gap-2">
                    <Button type="button" size="sm" className="h-8" onClick={() => setPickerOpen(true)}>
                      <Package className="mr-1 h-3.5 w-3.5" /> Do catálogo
                    </Button>
                    <Button type="button" variant="outline" size="sm" className="h-8" onClick={addBlank}>
                      <Plus className="mr-1 h-3.5 w-3.5" /> Item livre
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  {form.items.map((it, i) => (
                    <div key={i} className="rounded-xl border border-border bg-card p-3">
                      <div className="grid gap-2 sm:grid-cols-[1fr_90px_120px_110px_36px] sm:items-end">
                        <div>
                          <Label className="text-[10px] uppercase text-muted-foreground">Produto</Label>
                          <Input
                            ref={(el) => { itemNameRefs.current[i] = el; }}
                            className="h-9"
                            value={it.name}
                            onChange={(e) => updItem(i, { name: e.target.value })}
                            onKeyDown={enterAddsItem(i)}
                            placeholder="Nome do item"
                          />
                        </div>
                        <div>
                          <Label className="text-[10px] uppercase text-muted-foreground">Qtd</Label>
                          <Input className="h-9" type="number" min={1} value={it.quantity} onKeyDown={enterAddsItem(i)}
                            onChange={(e) => updItem(i, { quantity: Math.max(0.01, Number(e.target.value) || 0) })} />
                        </div>
                        <div>
                          <Label className="text-[10px] uppercase text-muted-foreground">Valor unit.</Label>
                          <div className="relative">
                            <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted-foreground/80">R$</span>
                            <Input
                              className="h-9 pl-8"
                              type="text"
                              inputMode="decimal"
                              value={it.unit_price ? Number(it.unit_price).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ""}
                              onKeyDown={enterAddsItem(i)}
                              onChange={(e) => {
                                const val = e.target.value.replace(/\D/g, "");
                                const num = val ? Number(val) / 100 : 0;
                                updItem(i, { unit_price: num });
                              }}
                            />
                          </div>
                        </div>
                        <div className="text-right">
                          <Label className="text-[10px] uppercase text-muted-foreground">Total</Label>
                          <div className="flex h-9 items-center justify-end text-sm font-bold tabular-nums">
                            {BRL(it.quantity * it.unit_price)}
                          </div>
                        </div>
                        <Button type="button" variant="ghost" size="sm" className="h-9 w-9 p-0 text-primary" onClick={() => rmItem(i)}>
                          <X className="h-4 w-4" />
                        </Button>
                      </div>
                      {!/— Tam\. /.test(it.name) && (
                        <Button type="button" variant="outline" size="sm" className="mt-2 h-8 text-xs" onClick={() => openSizesFor(i)}>
                          Grade de tamanhos
                        </Button>
                      )}
                      <Input className="mt-2 h-8 text-xs" placeholder="Detalhes / personalização (opcional)"
                        value={it.description ?? ""} onKeyDown={enterAddsItem(i)} onChange={(e) => updItem(i, { description: e.target.value })} />
                    </div>
                  ))}
                  {/* Adicionar logo abaixo do último item, sem precisar voltar ao topo. */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button type="button" variant="outline" size="sm" className="h-9 border-dashed" onClick={addBlank}>
                      <Plus className="mr-1 h-3.5 w-3.5" /> Item livre
                    </Button>
                    <Button type="button" variant="ghost" size="sm" className="h-9" onClick={() => setPickerOpen(true)}>
                      <Package className="mr-1 h-3.5 w-3.5" /> Adicionar do catálogo
                    </Button>
                    <span className="text-[11px] text-muted-foreground">Dica: Enter em um campo do último item adiciona outro.</span>
                  </div>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-3">
                <div>
                  <Label className="text-[10px] uppercase text-muted-foreground">Desconto (R$)</Label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted-foreground/80">R$</span>
                    <Input
                      className="h-9 pl-8"
                      type="text"
                      inputMode="decimal"
                      value={form.discount ? Number(form.discount).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ""}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, "");
                        const num = val ? Number(val) / 100 : 0;
                        setForm({ ...form, discount: num });
                      }}
                    />
                  </div>
                </div>
                <div>
                  <Label className="text-[10px] uppercase text-muted-foreground">Frete (R$)</Label>
                  <div className="relative">
                    <span className="absolute left-2.5 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted-foreground/80">R$</span>
                    <Input
                      className="h-9 pl-8"
                      type="text"
                      inputMode="decimal"
                      value={form.shipping_cost ? Number(form.shipping_cost).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : ""}
                      onChange={(e) => {
                        const val = e.target.value.replace(/\D/g, "");
                        const num = val ? Number(val) / 100 : 0;
                        setForm({ ...form, shipping_cost: num });
                      }}
                    />
                  </div>
                </div>
                <div className="rounded-xl bg-foreground p-3 text-white">
                  <div className="text-[10px] uppercase tracking-wider text-white/60">Total do orçamento</div>
                  <div className="text-xl font-black tabular-nums">{BRL(total)}</div>
                  <div className="text-[10px] text-white/50">Subtotal {BRL(subtotal)}</div>
                </div>
              </div>
            </section>

            {/* Condições */}
            <section className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Condições e assinatura</h3>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-[10px] uppercase text-muted-foreground">Validade</Label>
                  <Input className="h-9" type="date" value={form.valid_until ?? ""} onChange={(e) => setForm({ ...form, valid_until: e.target.value })} />
                </div>
                <div>
                  <Label className="text-[10px] uppercase text-muted-foreground">Status</Label>
                  <Select value={form.status} onValueChange={(v: any) => setForm({ ...form, status: v })}>
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {Object.entries(STATUS).map(([k, v]) => <SelectItem key={k} value={k}>{v.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </div>
                <Field label="Assinado por" value={form.signer_name} onChange={(v) => setForm({ ...form, signer_name: v })} />
                <Field label="Cargo" value={form.signer_role} onChange={(v) => setForm({ ...form, signer_role: v })} />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label className="text-[10px] uppercase text-muted-foreground">Condições de pagamento</Label>
                  <Textarea rows={3} value={form.payment_terms} onChange={(e) => setForm({ ...form, payment_terms: e.target.value })} />
                </div>
                <div>
                  <Label className="text-[10px] uppercase text-muted-foreground">Prazo de entrega</Label>
                  <Textarea rows={3} value={form.delivery_terms} onChange={(e) => setForm({ ...form, delivery_terms: e.target.value })} />
                  <ProductionForecastHint
                    load={productionLoad.data}
                    // Orçamento já pago já está na fila: não soma as peças de novo.
                    newPieces={
                      (form.status as string) === "paid_50" || (form.status as string) === "paid_100"
                        ? 0
                        : form.items.reduce((a, it) => a + Number(it.quantity || 0), 0)
                    }
                  />
                </div>
              </div>
              <div>
                <Label className="text-[10px] uppercase text-muted-foreground">Observações</Label>
                <Textarea rows={3} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
              </div>
            </section>

            <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t bg-card pt-3">
              <Button variant="ghost" onClick={() => void requestCloseEditor()} disabled={busy}>Cancelar</Button>
              <Button variant="outline" onClick={save} disabled={busy}>
                <Save className="mr-1.5 h-4 w-4" /> Salvar
              </Button>
              <Button className="bg-primary hover:bg-primary/90" onClick={saveAndPdf} disabled={busy}>
                <Download className="mr-1.5 h-4 w-4" /> Salvar e gerar PDF
              </Button>
            </div>
          </div>

          {/* Diálogos filhos ficam DENTRO do editor: assim, clicar neles não conta como clique
              fora do orçamento (o Radix fechava o orçamento ao fechar a grade de tamanhos). */}
          <CatalogPicker
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            products={products.data ?? []}
            categories={categories.data ?? []}
            selectedIds={form.items.map((i) => i.product_id).filter(Boolean) as string[]}
            onAdd={addProduct}
          />

          <QuoteSizeGridDialog
            open={sizeTarget !== null}
            onOpenChange={(v) => { if (!v) setSizeTarget(null); }}
            productName={sizeTarget ? form.items[sizeTarget.index]?.name ?? "" : ""}
            defaultPrice={sizeTarget ? form.items[sizeTarget.index]?.unit_price ?? 0 : 0}
            initialPresetKey={sizeTarget?.presetKey ?? null}
            onConfirm={(lines) => { if (sizeTarget) applySizes(sizeTarget.index, lines); }}
          />
          {confirmDiscardDialog}
        </DialogContent>
      </Dialog>



      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        initial={settings.data ?? {}}
        onSave={async (v) => {
          await saveSettingsFn({ data: v as any });
          toast.success("Dados do emissor salvos");
          qc.invalidateQueries({ queryKey: ["store", "quote-settings"] });
          setSettingsOpen(false);
        }}
      />

      <AlertDialog open={!!toDelete} onOpenChange={(v) => !v && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remover orçamento?</AlertDialogTitle>
            <AlertDialogDescription>
              O orçamento <strong>{toDelete?.quote_number}</strong> será excluído permanentemente.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancelar</AlertDialogCancel>
            <AlertDialogAction disabled={busy} onClick={(e) => { e.preventDefault(); doDelete(); }} className="bg-primary hover:bg-primary/90">
              Remover
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={!!preview} onOpenChange={(o) => { if (!o) closePreview(); }}>
        <DialogContent className="max-w-5xl p-0">
          <DialogHeader className="border-b px-5 py-3">
            <DialogTitle className="text-base">Visualizar orçamento</DialogTitle>
            <DialogDescription className="truncate text-xs">{preview?.filename}</DialogDescription>
          </DialogHeader>
          <div className="h-[70vh] w-full bg-muted">
            {preview ? (
              <iframe src={preview.url} title="Pré-visualização do orçamento" className="h-full w-full" />
            ) : null}
          </div>
          <div className="flex justify-end gap-2 border-t px-5 py-3">
            <Button variant="ghost" onClick={closePreview}>Fechar</Button>
            {preview?.row?.id ? (
              <Button
                className="bg-[#25D366] text-white hover:bg-[#1ebe5a]"
                onClick={() => { const row = preview.row; closePreview(); setWaQuote(row); }}
              >
                <Send className="mr-1.5 h-4 w-4" /> Enviar pelo WhatsApp
              </Button>
            ) : null}
            <Button className="bg-primary hover:bg-primary/90" onClick={downloadPreview}>
              <Download className="mr-1.5 h-4 w-4" /> Baixar PDF
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <QuoteWhatsAppDialog
        quote={waQuote}
        onOpenChange={(o) => { if (!o) setWaQuote(null); }}
        makePdf={makePdf}
        onSent={() => qc.invalidateQueries({ queryKey: ["store", "quotes"] })}
      />
      <QuotePixDialog
        quote={pixQuote}
        onOpenChange={(o) => { if (!o) setPixQuote(null); }}
        onChanged={() => {
          setPixQuote(null);
          qc.invalidateQueries({ queryKey: ["store", "quotes"] });
        }}
      />
    </>
  );
}

function Field({ label, value, onChange }: { label: string; value?: string | null; onChange: (v: string) => void }) {
  return (
    <div>
      <Label className="text-[10px] uppercase text-muted-foreground">{label}</Label>
      <Input className="h-9" value={value ?? ""} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}


function SettingsDialog({
  open, onOpenChange, initial, onSave,
}: { open: boolean; onOpenChange: (v: boolean) => void; initial: Record<string, any>; onSave: (v: Record<string, string>) => Promise<void> }) {
  const [v, setV] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const val = (k: string) => v[k] ?? initial[k] ?? "";
  const set = (k: string, x: string) => setV((s) => ({ ...s, [k]: x }));

  const upload = (file: File) => {
    const fr = new FileReader();
    fr.onload = () => set("signature_image", String(fr.result));
    fr.readAsDataURL(file);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Dados do emissor</DialogTitle>
          <DialogDescription>Informações e assinatura que aparecem em todos os PDFs de orçamento.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Razão / Nome" value={val("company_name") || "AMT Fight Wear"} onChange={(x) => set("company_name", x)} />
          <Field label="CNPJ" value={val("cnpj")} onChange={(x) => set("cnpj", x)} />
          <Field label="Endereço" value={val("address")} onChange={(x) => set("address", x)} />
          <Field label="Telefone" value={val("phone")} onChange={(x) => set("phone", x)} />
          <Field label="E-mail" value={val("email")} onChange={(x) => set("email", x)} />
          <Field label="Site" value={val("site")} onChange={(x) => set("site", x)} />
          <Field label="Responsável (assinatura)" value={val("signer_name")} onChange={(x) => set("signer_name", x)} />
          <Field label="Cargo" value={val("signer_role")} onChange={(x) => set("signer_role", x)} />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label className="text-[10px] uppercase text-muted-foreground">Condições de pagamento padrão</Label>
            <Textarea rows={3} value={val("payment_terms")} onChange={(e) => set("payment_terms", e.target.value)} />
          </div>
          <div>
            <Label className="text-[10px] uppercase text-muted-foreground">Prazo de entrega padrão</Label>
            <Textarea rows={3} value={val("delivery_terms")} onChange={(e) => set("delivery_terms", e.target.value)} />
          </div>
        </div>
        <div>
          <Label className="text-[10px] uppercase text-muted-foreground">Imagem da assinatura (PNG com fundo transparente)</Label>
          <div className="mt-1 flex items-center gap-3">
            <Input type="file" accept="image/png,image/jpeg" className="h-9"
              onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
            {val("signature_image") ? (
              <img src={val("signature_image")} alt="Assinatura" className="h-12 rounded border bg-card object-contain px-2" />
            ) : null}
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancelar</Button>
          <Button
            className="bg-primary hover:bg-primary/90"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onSave({
                  company_name: val("company_name") || "AMT Fight Wear",
                  cnpj: val("cnpj"), address: val("address"), phone: val("phone"),
                  email: val("email"), site: val("site"),
                  signer_name: val("signer_name"), signer_role: val("signer_role"),
                  signature_image: val("signature_image"),
                  payment_terms: val("payment_terms"), delivery_terms: val("delivery_terms"),
                });
              } catch (e: any) {
                toast.error(e?.message ?? "Erro ao salvar");
              } finally {
                setBusy(false);
              }
            }}
          >
            Salvar
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------- Seletor de catálogo -------------------------- */

const ALL_CAT = "__all__";

function CatalogPicker({
  open, onOpenChange, products, categories, selectedIds, onAdd,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  products: any[];
  categories: any[];
  selectedIds: string[];
  onAdd: (id: string) => void;
}) {
  const [term, setTerm] = useState("");
  const [catId, setCatId] = useState<string>(ALL_CAT);
  const [subId, setSubId] = useState<string>(ALL_CAT);

  const parents = useMemo(() => categories.filter((c) => !c.parent_id), [categories]);
  const subs = useMemo(
    () => categories.filter((c) => c.parent_id && (catId === ALL_CAT || c.parent_id === catId)),
    [categories, catId],
  );
  const catName = (id: string | null) => categories.find((c) => c.id === id)?.name ?? "Sem categoria";

  const filtered = useMemo(() => {
    const t = term.trim().toLowerCase();
    const subIds = new Set(categories.filter((c) => c.parent_id === catId).map((c) => c.id));
    return products.filter((p) => {
      if (subId !== ALL_CAT) {
        if (p.category_id !== subId) return false;
      } else if (catId !== ALL_CAT) {
        if (p.category_id !== catId && !subIds.has(p.category_id)) return false;
      }
      if (!t) return true;
      return [p.name, p.slug].filter(Boolean).some((v: string) => String(v).toLowerCase().includes(t));
    });
  }, [products, categories, term, catId, subId]);

  const grouped = useMemo(() => {
    const map = new Map<string, any[]>();
    filtered.forEach((p) => {
      const key = catName(p.category_id);
      const arr = map.get(key) ?? [];
      arr.push(p);
      map.set(key, arr);
    });
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0], "pt-BR"));
  }, [filtered, categories]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-hidden">
        <DialogHeader>
          <DialogTitle>Adicionar produtos do catálogo</DialogTitle>
          <DialogDescription>Filtre por categoria e subcategoria, busque pelo nome e adicione os itens.</DialogDescription>
        </DialogHeader>

        <div className="grid gap-2 sm:grid-cols-3">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/80" />
            <Input className="h-9 pl-9" placeholder="Buscar produto..." value={term} onChange={(e) => setTerm(e.target.value)} />
          </div>
          <Select
            value={catId}
            onValueChange={(v) => {
              setCatId(v);
              setSubId(ALL_CAT);
            }}
          >
            <SelectTrigger className="h-9"><SelectValue placeholder="Categoria" /></SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value={ALL_CAT}>Todas as categorias</SelectItem>
              {parents.map((c) => (
                <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={subId} onValueChange={setSubId} disabled={subs.length === 0}>
            <SelectTrigger className="h-9"><SelectValue placeholder="Subcategoria" /></SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value={ALL_CAT}>Todas as subcategorias</SelectItem>
              {subs.map((c) => (
                <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="max-h-[52vh] space-y-4 overflow-y-auto pr-1">
          {grouped.length === 0 ? (
            <div className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
              <Package className="mx-auto mb-2 h-6 w-6 text-muted-foreground/50" />
              Nenhum produto encontrado com esses filtros
            </div>
          ) : (
            grouped.map(([group, list]) => (
              <div key={group} className="space-y-2">
                <div className="flex items-center gap-2">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{group}</h4>
                  <Badge variant="outline" className="text-[10px]">{list.length}</Badge>
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  {list.map((p) => {
                    const added = selectedIds.includes(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => onAdd(p.id)}
                        className={`flex min-w-0 items-center gap-3 rounded-xl border p-2 text-left transition hover:border-primary/50 hover:bg-primary/5 ${
                          added ? "border-emerald-300 bg-emerald-50" : "border-border bg-card"
                        }`}
                      >
                        {p.image_url ? (
                          <img src={p.image_url} alt={p.name} className="h-10 w-10 shrink-0 rounded-lg object-cover" loading="lazy" />
                        ) : (
                          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-muted">
                            <Package className="h-4 w-4 text-muted-foreground/80" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold">{p.name}</p>
                          <p className="truncate text-xs text-muted-foreground">{BRL(Number(p.price ?? 0))}</p>
                        </div>
                        {added ? (
                          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                        ) : (
                          <Plus className="h-4 w-4 shrink-0 text-muted-foreground/80" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="flex justify-end pt-2">
          <Button onClick={() => onOpenChange(false)}>Concluir</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
