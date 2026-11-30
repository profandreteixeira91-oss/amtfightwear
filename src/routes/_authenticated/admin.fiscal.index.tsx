import { createFileRoute, Link } from "@tanstack/react-router";
import { 
  FileText, 
  Send, 
  History, 
  AlertCircle, 
  Settings, 
  ShieldCheck, 
  BarChart3, 
  XCircle,
  Plus,
  Loader2,
  Download,
  Search,
  CheckCircle2,
  Package,
  TrendingUp,
  ArrowRight,
  RefreshCw,
  Mail,
  Ban,
  Copy,
  MoreHorizontal
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { getFiscalStatus, getFiscalInvoices, saveFiscalConfig, fetchCompanyByCnpj, checkFiscalSetup } from "@/lib/fiscal/fiscal.functions";
import { getProductsWithFiscal, updateProductFiscal } from "@/lib/fiscal/products.functions";
import { getFiscalCategorySettings, saveFiscalCategorySetting } from "@/lib/fiscal/automation.functions";
import { emitNFe, previewNFe, refreshNFe, downloadNFe, cancelNFe, correctNFe, inutilizeNFe, emailNFe } from "@/lib/fiscal/emission.functions";
import { CRT_LABEL } from "@/lib/fiscal/nfe-payload";
import { reconcileFakeInvoices } from "@/lib/fiscal/reconciliation.functions";
import { getOrdersForFiscal } from "@/lib/fiscal/orders.functions";
import { NfeWhatsAppDialog } from "@/components/store/NfeWhatsAppDialog";
import { 
  Dialog, 
  DialogContent, 
  DialogHeader, 
  DialogTitle, 
  DialogDescription, 
  DialogFooter 
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { format } from "date-fns";
import { ptBR } from "date-fns/locale";
import { toast } from "sonner";
import { useRef, useState, useMemo, useEffect } from "react";
import { PageShell } from "@/components/common/PageShell";
import { useConfirm } from "@/components/common/ConfirmDialog";

export const Route = createFileRoute("/_authenticated/admin/fiscal/")({
  validateSearch: (search: Record<string, unknown>) => {
    return {
      orderId: search.orderId as string | undefined,
      type: search.type as "order" | "quote" | undefined,
    };
  },
  head: () => ({
    meta: [
      { title: "Módulo Fiscal — Central AMT" },
      { name: "description", content: "Gestão de notas fiscais, certificados e conformidade tributária." }
    ]
  }),
  component: FiscalDashboard,
});

function FiscalDashboard() {
  const { orderId, type } = Route.useSearch();
  const queryClient = useQueryClient();
  const [confirm, confirmDialog] = useConfirm();
  const fetchStatus = useServerFn(getFiscalStatus);
  const fetchInvoices = useServerFn(getFiscalInvoices);
  const inutilizeFn = useServerFn(inutilizeNFe);
  const fetchProducts = useServerFn(getProductsWithFiscal);
  const updateProdFiscal = useServerFn(updateProductFiscal);
  const saveConfigFn = useServerFn(saveFiscalConfig);
  const findCnpjFn = useServerFn(fetchCompanyByCnpj);
  const emitNFeFn = useServerFn(emitNFe);
  const previewNFeFn = useServerFn(previewNFe);
  const checkSetupFn = useServerFn(checkFiscalSetup);
  const [setupCheck, setSetupCheck] = useState<{ ok: boolean; steps: { label: string; ok: boolean; detail: string }[] } | null>(null);
  const [checkingSetup, setCheckingSetup] = useState(false);
  const fetchOrdersFn = useServerFn(getOrdersForFiscal);
  const runReconciliation = useServerFn(reconcileFakeInvoices);
  const fetchCategorySettings = useServerFn(getFiscalCategorySettings);
  const saveCatSetting = useServerFn(saveFiscalCategorySetting);
  
  const [fiscalConfig, setFiscalConfig] = useState<any>(null);
  const [isSearchingCnpj, setIsSearchingCnpj] = useState(false);
  const [isEmitting, setIsEmitting] = useState(false);
  const [emissionStep, setEmissionStep] = useState<string>("");
  const [showSuccessModal, setShowSuccessModal] = useState(false);
  const [lastInvoice, setLastInvoice] = useState<any>(null);
  const [showOrderSelection, setShowOrderSelection] = useState(false);

  const [productSearch, setProductSearch] = useState("");
  const [activeTab, setActiveTab] = useState("overview");

  const { data: status, isLoading: statusLoading } = useQuery({
    queryKey: ['fiscal-status'],
    queryFn: () => fetchStatus(),
  });

  useEffect(() => {
    if (orderId && type) {
      handleEmitNFe(orderId, type);
    }
  }, [orderId, type]);

  useEffect(() => {
    if (status?.config && !fiscalConfig) {
      const config = status.config;
      setFiscalConfig({
        razao_social: config.razao_social,
        nome_fantasia: config.nome_fantasia,
        cnpj: config.cnpj,
        inscricao_estadual: config.inscricao_estadual,
        regime_tributario: config.regime_tributario,
        environment: config.environment,
        address: {
          street: config.address_street,
          number: config.address_number,
          neighborhood: config.address_neighborhood,
          city: config.address_city_name,
          state: config.address_state,
          zip: config.address_zip,
          city_code: config.address_city_code,
        }
      });
    }
  }, [status, fiscalConfig]);
  

  const { data: invoices, isLoading: invoicesLoading } = useQuery({
    queryKey: ['fiscal-invoices'],
    queryFn: () => fetchInvoices(),
  });

  const { data: products, isLoading: productsLoading, error: productsError } = useQuery({
    queryKey: ['fiscal-products'],
    queryFn: () => fetchProducts(),
    retry: 1,
  });


  const { data: pendingOrders, isLoading: ordersLoading } = useQuery({
    queryKey: ['fiscal-orders'],
    queryFn: () => fetchOrdersFn(),
    enabled: showOrderSelection,
  });

  const { data: categorySettings, isLoading: catSettingsLoading } = useQuery({
    queryKey: ['fiscal-category-settings'],
    queryFn: () => fetchCategorySettings(),
  });

  const filteredProducts = useMemo(() => {
    if (!products) return [];
    return products.filter((p: any) => 
      p.name.toLowerCase().includes(productSearch.toLowerCase())
    );
  }, [products, productSearch]);

  const updateProductMutation = useMutation({
    mutationFn: async ({ id, field, value }: { id: string, field: string, value: any }) => {
      return updateProdFiscal({ data: { id, [field]: value } });
    },
    onSuccess: () => {
      toast.success("Dados fiscais atualizados!");
      queryClient.invalidateQueries({ queryKey: ['fiscal-products'] });
    },
    onError: (err) => {
      toast.error("Erro ao atualizar: " + err.message);
    }
  });

  const handleProductFiscalUpdate = (id: string, field: string, value: string) => {
    updateProductMutation.mutate({ id, field, value });
  };



  const handleEmitNFe = async (orderId: string, type: 'order' | 'quote' = 'order') => {
    setIsEmitting(true);
    setShowOrderSelection(false);
    try {
      // 1) Pré-validação: nada é reservado nem transmitido se faltar dado.
      setEmissionStep("Validando dados da nota...");
      const check = await previewNFeFn({ data: { orderId, type } });
      if (!check.ok) {
        toast.error("Corrija antes de emitir", {
          description: check.problems.slice(0, 6).join(" • ") + (check.problems.length > 6 ? ` (+${check.problems.length - 6})` : ""),
          duration: 15000,
        });
        return;
      }
      if (check.environment === "producao") {
        const ok = await confirm({
          title: "Emitir NF-e em PRODUÇÃO?",
          description: `A nota terá valor fiscal real (R$ ${check.totals.vNF.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}). Depois de autorizada, só pode ser cancelada em até 24 horas.`,
          confirmLabel: "Emitir",
        });
        if (!ok) return;
      }

      // 2) Transmissão: a função nfe-sefaz assina e envia à SEFAZ.
      setEmissionStep("Transmitindo à SEFAZ...");
      const result = await emitNFeFn({ data: { orderId, type } });
      queryClient.invalidateQueries({ queryKey: ['fiscal-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['fiscal-status'] });
      queryClient.invalidateQueries({ queryKey: ['fiscal-billing-orders'] });
      window.history.replaceState({}, '', window.location.pathname);

      if (result.status === "authorized") {
        setLastInvoice(result.invoice);
        setShowSuccessModal(true);
        toast.success(`NF-e nº ${result.invoice.invoice_number} autorizada!`);
      } else if (result.status === "pending") {
        toast.info(`NF-e nº ${result.invoice.invoice_number} enviada. A SEFAZ ainda está processando: use "Atualizar" no histórico.`);
        setActiveTab("invoices");
      } else {
        toast.error(`NF-e nº ${result.invoice.invoice_number} ${INVOICE_STATUS_LABEL[result.status] ?? result.status}`, {
          description: result.invoice.error_message ?? undefined,
          duration: 15000,
        });
        setActiveTab("invoices");
      }
    } catch (err: any) {
      toast.error("Erro na emissão", { description: err.message, duration: 15000 });
    } finally {
      setIsEmitting(false);
      setEmissionStep("");
    }
  };

  return (
    <PageShell
      eyebrow="AMT Fiscal & Legal"
      title="Fiscal e certificado"
      description="Emissão de NF-e e NFS-e integrada aos pedidos e orçamentos do ecossistema AMT."
      actions={
        <>
          <Button
            variant="ghost"
            className="gap-2 text-amber-700 hover:bg-amber-50 hover:text-amber-800"
            onClick={async () => {
              const ok = await confirm({
                title: "Auditar notas do simulador?",
                description:
                  "Notas geradas pelo simulador anterior, sem transmissão real à Sefaz, serão marcadas como 'erro'.",
                confirmLabel: "Auditar",
              });
              if (!ok) return;
              toast.promise(runReconciliation(), {
                loading: "Auditando base de dados...",
                success: (res: any) => `${res.count} notas fictícias foram invalidadas.`,
                error: "Erro na auditoria.",
              });
            }}
          >
            <AlertCircle className="h-4 w-4" />
            Auditar
          </Button>
          <Button variant="outline" className="gap-2" onClick={() => setActiveTab("config")}>
            <Settings className="h-4 w-4" />
            Emitente
          </Button>
          <Button variant="outline" className="gap-2" asChild>
            <Link to="/admin/fiscal/pedidos" search={{ orderId: undefined, type: undefined }}>
              <Package className="h-4 w-4" />
              Central de Faturamento
            </Link>
          </Button>
          <Button onClick={() => setShowOrderSelection(true)} disabled={isEmitting} className="gap-2">
            {isEmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                {emissionStep || "Processando..."}
              </>
            ) : (
              <>
                <Plus className="h-4 w-4" />
                Emitir NF-e
              </>
            )}
          </Button>
        </>
      }
    >
        {confirmDialog}

        {/* KPIs */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <KpiCard
            tone="emerald"
            icon={Send}
            hint="Autorizadas (Mês)"
            value={statusLoading ? "—" : (status?.total_issued_month || 0).toString()}
            label="Notas autorizadas no período"
          />
          <KpiCard
            tone="amber"
            icon={AlertCircle}
            hint="Atenção Necessária"
            value={statusLoading ? "—" : (status?.pending_notes || 0).toString()}
            label="Notas pendentes ou rejeitadas"
          />
          <KpiCard
            tone="slate"
            icon={BarChart3}
            hint="Ambiente Sefaz"
            value={statusLoading ? "—" : (status?.environment === 'producao' ? 'Produção' : 'Homologação')}
            label={status?.environment === 'producao' ? 'Transações com valor real' : 'Ambiente de testes'}
          />
          <KpiCard
            tone={status?.certificate_valid ? "emerald" : "red"}
            icon={ShieldCheck}
            hint="Certificado A1"
            value={statusLoading ? "—" : (status?.certificate_valid ? 'Válido' : 'Inativo')}
            label={status?.expires_at 
              ? `Expira em ${status.days_remaining} dias` 
              : 'Envie o certificado A1 da empresa'}
          />
        </div>

        {/* Conteúdo Principal */}
        <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full space-y-10">
          <TabsList className="flex h-16 w-full items-center justify-start gap-2 overflow-x-auto rounded-[1.5rem] border border-border/60 bg-card/50 p-2 backdrop-blur-md sm:w-fit sm:justify-center">
            <TabsTrigger 
              value="overview" 
              className="h-12 rounded-2xl px-6 text-sm font-bold transition-all data-[state=active]:bg-card data-[state=active]:text-primary data-[state=active]:shadow-sm"
            >
              Visão Geral
            </TabsTrigger>
            <TabsTrigger 
              value="invoices"
              className="h-12 rounded-2xl px-6 text-sm font-bold transition-all data-[state=active]:bg-card data-[state=active]:text-primary data-[state=active]:shadow-sm"
            >
              Histórico de Notas
            </TabsTrigger>
            <TabsTrigger 
              value="certificate"
              className="h-12 rounded-2xl px-6 text-sm font-bold transition-all data-[state=active]:bg-card data-[state=active]:text-primary data-[state=active]:shadow-sm"
            >
              Certificado A1
            </TabsTrigger>
            <TabsTrigger 
              value="config"
              className="h-12 rounded-2xl px-6 text-sm font-bold transition-all data-[state=active]:bg-card data-[state=active]:text-primary data-[state=active]:shadow-sm"
            >
              Emitente
            </TabsTrigger>
              <TabsTrigger 
                value="products"
                className="h-12 rounded-2xl px-6 text-sm font-bold transition-all data-[state=active]:bg-card data-[state=active]:text-primary data-[state=active]:shadow-sm"
              >
                Produtos
              </TabsTrigger>
              <TabsTrigger 
                value="automation"
                className="h-12 rounded-2xl px-6 text-sm font-bold transition-all data-[state=active]:bg-card data-[state=active]:text-primary data-[state=active]:shadow-sm"
              >
                Parametrização
              </TabsTrigger>
            </TabsList>

          <TabsContent value="overview" className="space-y-4">
            <div className="grid gap-6 lg:grid-cols-7">
              <Card className="order-2 lg:col-span-4 lg:order-1 admin-card">
                <CardHeader>
                  <CardTitle>Últimas Emissões</CardTitle>
                  <CardDescription>Lista das notas mais recentes processadas pela SEFAZ.</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    {invoicesLoading ? (
                      <div className="flex justify-center p-8"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>
                    ) : invoices?.length === 0 ? (
                      <div className="p-8 text-center text-muted-foreground italic">Nenhuma nota emitida ainda.</div>
                    ) : (
                      invoices?.map((inv: any) => (
                        <div key={inv.id} className="group flex flex-col gap-3 border-b pb-4 last:border-0 last:pb-0 sm:flex-row sm:items-center sm:justify-between">
                          <div className="flex items-center gap-4">
                            <div className={`rounded-xl p-2.5 transition-colors ${
                              inv.status === 'authorized' ? 'bg-emerald-500/10 text-emerald-600' : 
                              inv.status === 'rejected' ? 'bg-primary/10 text-primary' : 
                              inv.status === 'error' ? 'bg-amber-500/10 text-amber-600' :
                              'bg-muted text-muted-foreground'
                            }`}>
                              <FileText className="h-5 w-5" />
                            </div>
                            <div>
                              <div className="flex items-center gap-2">
                                <span className="font-bold text-foreground">NF-e #{inv.invoice_number}</span>
                                {inv.environment === 'homologacao' && (
                                  <Badge variant="outline" className="bg-amber-50 text-amber-700 border-amber-200 text-[10px]">
                                    Homologação
                                  </Badge>
                                )}
                              </div>
                              <div className="flex flex-col gap-1">
                                <p className="text-xs text-muted-foreground line-clamp-1">{inv.recipient_name} • R$ {Number(inv.total_amount).toLocaleString('pt-BR')}</p>
                                {inv.access_key && (
                                  <p className="font-mono text-[10px] text-muted-foreground/80">
                                    Chave: {inv.access_key}
                                  </p>
                                )}
                                {inv.status === 'pending' && (
                                  <p className="text-[10px] font-medium text-blue-600 bg-blue-50/50 p-1 rounded mt-1 border border-blue-100">
                                    Aguardando retorno da SEFAZ. Use "Atualizar" no histórico.
                                  </p>
                                )}
                                {inv.error_message && (
                                  <p className="text-[10px] text-primary italic">
                                    Erro: {inv.error_message}
                                  </p>
                                )}
                              </div>
                            </div>
                          </div>
                          <div className="flex flex-row items-center justify-between gap-4 sm:flex-col sm:items-end sm:gap-1.5">
                            <Badge variant="outline" className={`capitalize ${
                              inv.status === 'authorized' ? 'bg-emerald-500/10 text-emerald-700 border-emerald-200/50' : 
                              inv.status === 'rejected' ? 'bg-primary/10 text-primary border-primary/30/50' : 
                              inv.status === 'error' ? 'bg-amber-500/10 text-amber-700 border-amber-200/50' :
                              ''
                            } px-2 py-0`}>
                              {INVOICE_STATUS_LABEL[inv.status] ?? inv.status}
                            </Badge>
                            <span className="text-[10px] font-medium text-muted-foreground">
                              {format(new Date(inv.issue_date), "dd/MM 'às' HH:mm", { locale: ptBR })}
                            </span>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </CardContent>
              </Card>

              <Card className="order-1 lg:col-span-3 lg:order-2 admin-card">
                <CardHeader>
                  <CardTitle>Dados do Emitente</CardTitle>
                  <CardDescription>Informações atuais da empresa configurada.</CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="space-y-4">
                    <div className="flex gap-4 rounded-lg p-3 transition-colors hover:bg-muted/50">
                      <div className="mt-0.5 shrink-0 rounded-xl bg-primary/10 p-2.5 text-primary">
                        <ShieldCheck className="h-5 w-5" />
                      </div>
                      <div className="space-y-1">
                        <p className="text-sm font-semibold leading-none text-foreground">{status?.issuer_name}</p>
                        <p className="text-xs leading-relaxed text-muted-foreground">Razão Social cadastrada no sistema.</p>
                      </div>
                    </div>
                    {status?.certificate_valid && (
                      <div className="flex gap-4 rounded-lg p-3 transition-colors hover:bg-muted/50">
                        <div className="mt-0.5 shrink-0 rounded-xl bg-blue-500/10 p-2.5 text-blue-600">
                          <History className="h-5 w-5" />
                        </div>
                        <div className="space-y-1">
                          <p className="text-sm font-semibold leading-none text-foreground">Vencimento Certificado</p>
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            Válido até {status.expires_at ? format(new Date(status.expires_at), "dd/MM/yyyy") : '---'}
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          <TabsContent value="invoices">
             <Card className="admin-card">
               <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                 <div>
                   <CardTitle>Histórico de Notas</CardTitle>
                   <CardDescription>Gerenciamento completo das notas fiscais.</CardDescription>
                 </div>
                 <div className="flex flex-wrap gap-2">
                    <Button 
                     onClick={() => setShowOrderSelection(true)}
                     disabled={isEmitting}
                     className="gap-2 bg-primary hover:bg-primary/90"
                    >
                      {isEmitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                      {isEmitting ? "Emitindo..." : "Nova NF-e"}
                    </Button>
                    <Button
                      variant="outline"
                      className="gap-2"
                      onClick={async () => {
                        const faixa = window.prompt("Números a inutilizar (ex.: 5 ou 5-7). Use só para números pulados que nunca serão emitidos:", "");
                        if (!faixa) return;
                        const [a, b] = faixa.split("-").map((s) => Number(s.trim()));
                        if (!a) return toast.error("Faixa inválida.");
                        const justificativa = window.prompt("Justificativa (mínimo 15 caracteres):", "Numeracao nao utilizada por falha no sistema");
                        if (!justificativa) return;
                        const ok = await confirm({
                          title: `Inutilizar ${b && b !== a ? `os números ${a} a ${b}` : `o número ${a}`}?`,
                          description: "A inutilização é registrada na SEFAZ e não pode ser desfeita.",
                          confirmLabel: "Inutilizar",
                        });
                        if (!ok) return;
                        toast.promise(inutilizeFn({ data: { nIni: a, nFin: b || a, justificativa } }), {
                          loading: "Enviando à SEFAZ...",
                          success: (r: any) => `Inutilização registrada: ${r.cStat} - ${r.xMotivo}`,
                          error: (e: any) => e.message,
                        });
                      }}
                    >
                      <Ban className="h-4 w-4" /> Inutilizar números
                    </Button>
                 </div>
               </CardHeader>
               <CardContent>
                 <div className="overflow-x-auto rounded-md border">
                    <table className="w-full min-w-[760px] text-sm">
                      <thead>
                        <tr className="border-b bg-muted/50 text-left font-medium">
                          <th className="p-4">Número</th>
                          <th className="p-4">Destinatário</th>
                          <th className="p-4 text-right">Valor</th>
                          <th className="p-4">Data</th>
                          <th className="p-4">Status</th>
                          <th className="p-4 text-right">Ações</th>
                        </tr>
                      </thead>
                      <tbody>
                        {invoices?.length === 0 ? (
                          <tr><td colSpan={6} className="p-8 text-center text-muted-foreground">Nenhuma nota encontrada.</td></tr>
                        ) : (
                          invoices?.map((inv: any) => (
                            <tr key={inv.id} className="border-b align-top transition-colors hover:bg-muted/30">
                              <td className="whitespace-nowrap p-4">
                                <span className="font-medium">Nº {inv.invoice_number}</span>
                                {inv.series != null && (
                                  <p className="text-[11px] text-muted-foreground">Série {inv.series}</p>
                                )}
                              </td>
                              <td className="max-w-[260px] p-4">
                                <p className="line-clamp-2 break-words" title={inv.recipient_name}>{inv.recipient_name}</p>
                              </td>
                              <td className="whitespace-nowrap p-4 text-right tabular-nums">
                                {Number(inv.total_amount).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })}
                              </td>
                              <td className="whitespace-nowrap p-4 text-muted-foreground">{format(new Date(inv.issue_date), "dd/MM/yyyy HH:mm")}</td>
                              <td className="max-w-[240px] p-4">
                                <Badge variant="outline" className={inv.status === 'authorized' ? 'text-emerald-600' : ''}>
                                  {INVOICE_STATUS_LABEL[inv.status] ?? inv.status}
                                </Badge>
                                {inv.environment === 'homologacao' && (
                                  <p className="mt-1 text-[10px] text-amber-700">Homologação</p>
                                )}
                                {inv.error_message && inv.status !== 'authorized' && (
                                  <p className="mt-1 break-words text-[10px] text-primary">{inv.error_message}</p>
                                )}
                              </td>
                              <td className="whitespace-nowrap p-4 text-right">
                                <div className="flex items-center justify-end gap-1">
                                  <InvoiceActions inv={inv} confirm={confirm} />
                                </div>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                 </div>
               </CardContent>
             </Card>
          </TabsContent>

          <TabsContent value="certificate">
             <Card className="admin-card">
               <CardHeader>
                 <CardTitle>Certificado A1</CardTitle>
                 <CardDescription>
                   O certificado fica guardado só no serviço fiscal (função nfe-sefaz, no Supabase), que assina e envia as notas à SEFAZ. Ele não passa pelo navegador nem fica no banco.
                 </CardDescription>
               </CardHeader>
               <CardContent className="space-y-4">
                 {statusLoading ? (
                   <div className="flex justify-center p-8"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>
                 ) : status?.certificate ? (
                   <div className={cn("rounded-xl border p-5", status.certificate_valid ? "border-emerald-200 bg-emerald-50/40" : "border-amber-200 bg-amber-50/40")}>
                     <div className="flex items-start gap-3">
                       {status.certificate_valid ? <CheckCircle2 className="mt-0.5 h-6 w-6 text-emerald-600" /> : <AlertCircle className="mt-0.5 h-6 w-6 text-amber-600" />}
                       <div className="space-y-1 text-sm">
                         <p className="font-semibold">{status.certificate.subject}</p>
                         <p className="text-muted-foreground">Emissor: {status.certificate.issuer}</p>
                         <p className="text-muted-foreground">
                           Válido até {format(new Date(status.certificate.validTo), "dd/MM/yyyy")} ({status.days_remaining} dias)
                         </p>
                         {status.certificate_error && <p className="font-medium text-amber-700">{status.certificate_error}</p>}
                       </div>
                     </div>
                   </div>
                 ) : (
                   <div className="rounded-xl border border-dashed p-5 text-sm">
                     <p className="font-semibold">Certificado não instalado.</p>
                     {status?.certificate_error && <p className="mt-1 text-primary">{status.certificate_error}</p>}
                     {!status?.provider_configured && (
                       <p className="mt-1 text-muted-foreground">O servidor da loja ainda não tem o segredo NFE_RELAY_SECRET.</p>
                     )}
                   </div>
                 )}
                 <div className="rounded-xl bg-muted/40 p-4 text-xs leading-relaxed text-muted-foreground">
                   <p className="font-semibold text-foreground">Instalar ou renovar (todo ano, antes do vencimento)</p>
                   <ol className="mt-1 list-decimal space-y-1 pl-4">
                     <li>No computador, com o arquivo .pfx: <code className="rounded bg-background px-1">node scripts/nfe-certificado.mjs caminho/certificado.pfx</code></li>
                     <li>O script pede a senha, confere o CNPJ e a validade e grava o certificado nos segredos da função nfe-sefaz.</li>
                     <li>Volte aqui e use <b>Emitente › Testar configuração</b>.</li>
                   </ol>
                 </div>
               </CardContent>
             </Card>
          </TabsContent>

          <TabsContent value="config">
            <Card className="admin-card">
              <CardHeader>
                <CardTitle>Configurações Fiscais</CardTitle>
                <CardDescription>
                  {status?.config 
                    ? "Informações do emitente salvas no sistema." 
                    : "Defina os parâmetros do emitente para emissão de notas."}
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form 
                  onSubmit={(e) => {
                    e.preventDefault();
                    const formData = new FormData(e.currentTarget);
                    const data = {
                      razao_social: formData.get("razao_social") as string,
                      nome_fantasia: (formData.get("nome_fantasia") as string) || null,
                      cnpj: formData.get("cnpj") as string,
                      inscricao_estadual: formData.get("inscricao_estadual") as string,
                      regime_tributario: Number(formData.get("regime_tributario")),
                      environment: formData.get("environment") as 'homologacao' | 'producao',
                      address: {
                        street: formData.get("address_street") as string,
                        number: formData.get("address_number") as string,
                        neighborhood: formData.get("address_neighborhood") as string,
                        city: formData.get("address_city_name") as string,
                        state: formData.get("address_state") as string,
                        zip: formData.get("address_zip") as string,
                        city_code: formData.get("address_city_code") as string,
                      }
                    };
                    
                    toast.promise(saveConfigFn({ data }), {
                      loading: 'Salvando configurações...',
                      success: (res: any) => {
                        queryClient.invalidateQueries({ queryKey: ['fiscal-status'] });
                        return res?.provider ? `Configurações salvas. ${res.provider}` : 'Configurações salvas!';
                      },
                      error: (err) => `Erro: ${err.message}`
                    });
                  }}
                  className="grid gap-6 md:grid-cols-2"
                >
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <label className="text-sm font-medium">CNPJ</label>
                      <div className="flex gap-2">
                        <Input 
                          name="cnpj" 
                          placeholder="00.000.000/0000-00" 
                          required 
                          value={fiscalConfig?.cnpj || ""}
                          onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, cnpj: e.target.value }))}
                          onBlur={async (e) => {
                            const cnpj = e.target.value.replace(/\D/g, "");
                            if (cnpj.length === 14 && !status?.config) {
                              setIsSearchingCnpj(true);
                              try {
                                const result = await findCnpjFn({ data: { cnpj } });
                                setFiscalConfig(result);
                                toast.success("Dados da empresa carregados!");
                              } catch (err: any) {
                                toast.error(err.message);
                              } finally {
                                setIsSearchingCnpj(false);
                              }
                            }
                          }}
                        />
                        {isSearchingCnpj && <Loader2 className="h-4 w-4 animate-spin self-center" />}
                      </div>
                      <p className="text-[10px] text-muted-foreground">Digite o CNPJ para preencher automaticamente.</p>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Razão Social</label>
                      <Input 
                        name="razao_social" 
                        value={fiscalConfig?.razao_social || ""} 
                        onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, razao_social: e.target.value }))}
                        required 
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Inscrição Estadual</label>
                      <Input 
                        name="inscricao_estadual" 
                        value={fiscalConfig?.inscricao_estadual || ""} 
                        onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, inscricao_estadual: e.target.value }))}
                        required 
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Nome fantasia</label>
                      <Input
                        name="nome_fantasia"
                        value={fiscalConfig?.nome_fantasia || ""}
                        onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, nome_fantasia: e.target.value }))}
                        placeholder="AMT Fight Wear"
                      />
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Regime tributário (CRT)</label>
                      <select
                        name="regime_tributario"
                        required
                        className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                        value={String(fiscalConfig?.regime_tributario || "")}
                        onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, regime_tributario: Number(e.target.value) }))}
                      >
                        <option value="" disabled>Selecione…</option>
                        {[4, 1, 2, 3].map((v) => (
                          <option key={v} value={v}>{v} — {CRT_LABEL[v]}</option>
                        ))}
                      </select>
                      <p className="text-[10px] text-muted-foreground">Confirme com o contador. Regime Normal (3) ainda não emite.</p>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium">Ambiente SEFAZ</label>
                      <select 
                        name="environment" 
                        className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" 
                        value={fiscalConfig?.environment || status?.environment || "homologacao"}
                        onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, environment: e.target.value }))}
                      >
                        <option value="homologacao">Homologação (Testes)</option>
                        <option value="producao">Produção</option>
                      </select>
                    </div>
                  </div>
                  
                  <div className="space-y-4">
                    <div className="grid grid-cols-4 gap-2">
                      <div className="col-span-3 space-y-2">
                        <label className="text-sm font-medium">Endereço</label>
                        <Input 
                          name="address_street" 
                          placeholder="Rua / Av" 
                          value={fiscalConfig?.address?.street || ""} 
                          onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, address: { ...prev?.address, street: e.target.value } }))}
                          required 
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-medium">Nº</label>
                        <Input 
                          name="address_number" 
                          value={fiscalConfig?.address?.number || ""} 
                          onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, address: { ...prev?.address, number: e.target.value } }))}
                          required 
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-2">
                        <label className="text-sm font-medium">Cidade</label>
                        <Input 
                          name="address_city_name" 
                          value={fiscalConfig?.address?.city || ""} 
                          onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, address: { ...prev?.address, city: e.target.value } }))}
                          required 
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-medium">Código IBGE Cidade</label>
                        <Input 
                          name="address_city_code" 
                          placeholder="Ex: 3550308" 
                          value={fiscalConfig?.address?.city_code || ""} 
                          onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, address: { ...prev?.address, city_code: e.target.value } }))}
                          required 
                        />
                      </div>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      <div className="col-span-2 space-y-2">
                        <label className="text-sm font-medium">Bairro</label>
                        <Input 
                          name="address_neighborhood" 
                          value={fiscalConfig?.address?.neighborhood || ""} 
                          onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, address: { ...prev?.address, neighborhood: e.target.value } }))}
                          required 
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-sm font-medium">UF</label>
                        <Input 
                          name="address_state" 
                          maxLength={2} 
                          placeholder="SP" 
                          value={fiscalConfig?.address?.state || ""} 
                          onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, address: { ...prev?.address, state: e.target.value } }))}
                          required 
                        />
                      </div>
                    </div>
                    <div className="space-y-2">
                      <label className="text-sm font-medium">CEP</label>
                      <Input 
                        name="address_zip" 
                        placeholder="00000-000" 
                        value={fiscalConfig?.address?.zip || ""} 
                        onChange={(e) => setFiscalConfig((prev: any) => ({ ...prev, address: { ...prev?.address, zip: e.target.value } }))}
                        required 
                      />
                    </div>
                  </div>
                  
                  <div className="md:col-span-2 flex flex-wrap justify-end gap-3 pt-4 border-t">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={checkingSetup}
                      onClick={async () => {
                        setCheckingSetup(true);
                        try {
                          setSetupCheck(await checkSetupFn());
                        } catch (err: any) {
                          toast.error(err.message);
                        } finally {
                          setCheckingSetup(false);
                        }
                      }}
                    >
                      {checkingSetup ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-2 h-4 w-4" />}
                      Testar configuração
                    </Button>
                    <Button type="submit" className="bg-primary hover:bg-primary/90">
                      Salvar Configurações
                    </Button>
                  </div>
                  {setupCheck && (
                    <div className="md:col-span-2 space-y-2 rounded-xl border p-4">
                      <p className={cn("text-sm font-semibold", setupCheck.ok ? "text-emerald-700" : "text-amber-700")}>
                        {setupCheck.ok ? "Tudo pronto para emitir." : "Falta configurar:"}
                      </p>
                      {setupCheck.steps.map((s) => (
                        <div key={s.label} className="flex items-start gap-2 text-sm">
                          {s.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" /> : <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-primary" />}
                          <div>
                            <span className="font-medium">{s.label}</span>
                            <span className="text-muted-foreground"> — {s.detail}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </form>
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="products">
            <Card className="admin-card">
              <CardHeader className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle>Dados Fiscais dos Produtos</CardTitle>
                  <CardDescription>Configure NCM, CEST e impostos para faturamento.</CardDescription>
                </div>
                <div className="relative w-full sm:w-72">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input 
                    placeholder="Buscar produto..." 
                    className="pl-10"
                    value={productSearch}
                    onChange={(e) => setProductSearch(e.target.value)}
                  />
                </div>
              </CardHeader>
              <CardContent>
                {productsLoading ? (
                  <div className="flex justify-center p-12"><Loader2 className="h-8 w-8 animate-spin text-primary" /></div>
                ) : productsError ? (
                  <div className="p-12 text-center text-sm text-primary">
                    Erro ao carregar produtos: {(productsError as Error).message}
                  </div>
                ) : (

                  <div className="overflow-x-auto rounded-xl border border-border">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b bg-muted/40 text-left font-semibold text-foreground">
                          <th className="p-4">Produto</th>
                          <th className="p-4">NCM</th>
                          <th className="p-4">CEST</th>
                          <th className="p-4">CFOP Interno</th>
                          <th className="p-4">CFOP Interestadual</th>
                          <th className="p-4 text-right">Ações</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {filteredProducts?.length === 0 ? (
                          <tr><td colSpan={5} className="p-12 text-center text-muted-foreground italic">Nenhum produto encontrado.</td></tr>
                        ) : (
                          filteredProducts?.map((p: any) => (
                            <tr key={p.id} className="group transition-colors hover:bg-muted/30">
                              <td className="p-4">
                                <div className="flex items-center gap-3">
                                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                                    <Package className="h-5 w-5" />
                                  </div>
                                  <div>
                                    <p className="font-medium text-foreground">{p.name}</p>
                                    <p className="text-xs text-muted-foreground">R$ {Number(p.price).toLocaleString('pt-BR')}</p>
                                    {p.store_categories?.ncm && !p.ncm && (
                                      <Badge variant="outline" className="mt-1 text-[9px] bg-blue-50 text-blue-600 border-blue-100">
                                        Sincronizado da Categoria
                                      </Badge>
                                    )}
                                  </div>
                                </div>
                              </td>
                              <td className="p-4">
                                <Input 
                                  defaultValue={p.ncm || ""} 
                                  placeholder={p.store_categories?.ncm || "0000.00.00"}
                                  className={cn("h-8 w-28 text-xs", !p.ncm && p.store_categories?.ncm && "border-blue-200 bg-blue-50/30")}
                                  onBlur={(e) => handleProductFiscalUpdate(p.id, 'ncm', e.target.value)}
                                />
                              </td>
                              <td className="p-4">
                                <Input 
                                  defaultValue={p.cest || ""} 
                                  placeholder={p.store_categories?.cest || "00.000.00"}
                                  className={cn("h-8 w-28 text-xs", !p.cest && p.store_categories?.cest && "border-blue-200 bg-blue-50/30")}
                                  onBlur={(e) => handleProductFiscalUpdate(p.id, 'cest', e.target.value)}
                                />
                              </td>
                              <td className="p-4">
                                <Input 
                                  defaultValue={p.cfop_internal || ""} 
                                  placeholder={p.effective_cfop_internal || "5101"}
                                  className="h-8 w-20 text-xs"
                                  onBlur={(e) => handleProductFiscalUpdate(p.id, 'cfop_internal', e.target.value)}
                                />
                              </td>
                              <td className="p-4">
                                <Input 
                                  defaultValue={p.cfop_interstate || ""} 
                                  placeholder={p.effective_cfop_interstate || "6101"}
                                  className="h-8 w-20 text-xs"
                                  onBlur={(e) => handleProductFiscalUpdate(p.id, 'cfop_interstate', e.target.value)}
                                />
                              </td>

                              <td className="p-4 text-right">
                                <Button variant="ghost" size="sm" className="h-8 w-8 p-0">
                                  <CheckCircle2 className="h-4 w-4 text-emerald-500 opacity-0 group-hover:opacity-100 transition-opacity" />
                                </Button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="automation">
            <Card className="admin-card">
              <CardHeader>
                <CardTitle>Parametrização Fiscal por Categoria</CardTitle>
                <CardDescription>Defina os padrões que serão sugeridos automaticamente no cadastro de produtos.</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-muted/40 text-left font-semibold text-foreground">
                        <th className="p-4">Categoria</th>
                        <th className="p-4">NCM Padrão</th>
                        <th className="p-4">CFOP Interno</th>
                        <th className="p-4">CFOP Interst.</th>
                        <th className="p-4">CST/CSOSN</th>
                        <th className="p-4 text-right">Ações</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {!categorySettings || categorySettings.length === 0 ? (
                        <tr><td colSpan={6} className="p-8 text-center text-muted-foreground italic">Nenhuma parametrização cadastrada. Utilize o Módulo de Catálogo para propagar dados.</td></tr>
                      ) : (
                        categorySettings.map((set: any) => (
                          <tr key={set.id} className="hover:bg-muted/30">
                            <td className="p-4 font-medium">{set.store_categories?.name}</td>
                            <td className="p-4">{set.ncm}</td>
                            <td className="p-4">{set.cfop_internal}</td>
                            <td className="p-4">{set.cfop_interstate}</td>
                            <td className="p-4">{set.cst_csosn || "—"}</td>
                            <td className="p-4 text-right">
                              <Button variant="ghost" size="sm" onClick={() => setActiveTab("products")}>Ver Produtos</Button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          </TabsContent>

        </Tabs>

        {/* Modal de Sucesso da Emissão */}
        <Dialog open={showSuccessModal} onOpenChange={setShowSuccessModal}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-600">
                <CheckCircle2 className="h-6 w-6" />
              </div>
              <DialogTitle className="text-center text-xl font-bold">NF-e Autorizada!</DialogTitle>
              <DialogDescription className="text-center">
                {lastInvoice?.environment === "homologacao"
                  ? "Autorizada pela SEFAZ em homologação (sem valor fiscal)."
                  : "A nota fiscal foi autorizada pela SEFAZ."}
              </DialogDescription>
            </DialogHeader>
            
            <div className="space-y-4 py-4">
              <div className="rounded-lg bg-muted/40 p-4 space-y-3 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Número / Série:</span>
                  <span className="font-bold text-foreground">{lastInvoice?.invoice_number} / {lastInvoice?.series}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Protocolo:</span>
                  <span className="font-mono text-foreground/80">{lastInvoice?.protocol}</span>
                </div>
                <div className="space-y-1">
                  <span className="text-muted-foreground">Chave de Acesso:</span>
                  <p className="font-mono text-[10px] break-all bg-card p-2 border rounded">{lastInvoice?.access_key}</p>
                </div>
              </div>

              {lastInvoice && (
                <div className="flex flex-wrap justify-center gap-2">
                  <InvoiceActions inv={lastInvoice} confirm={confirm} />
                </div>
              )}
            </div>
            
            <DialogFooter className="sm:justify-center">
              <Button onClick={() => {
                setShowSuccessModal(false);
                setActiveTab("invoices");
              }} className="w-full bg-foreground">
                Ir para Notas Emitidas
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Modal de Seleção de Pedido */}
        <Dialog open={showOrderSelection} onOpenChange={setShowOrderSelection}>
          <DialogContent className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>Selecionar Pedido para Emissão</DialogTitle>
              <DialogDescription>
                Selecione um pedido finalizado para gerar a nota fiscal eletrônica.
              </DialogDescription>
            </DialogHeader>
            
            <ScrollArea className="h-[400px] pr-4">
              <div className="space-y-3 py-2">
                {ordersLoading ? (
                  <div className="flex justify-center p-8"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>
                ) : !pendingOrders || pendingOrders.length === 0 ? (
                  <div className="p-8 text-center text-muted-foreground italic">Nenhum pedido recente encontrado.</div>
                ) : (
                  pendingOrders.map((order: any) => (
                    <div 
                      key={order.id} 
                      className="flex items-center justify-between p-4 border rounded-xl hover:bg-muted/40 transition-colors cursor-pointer group"
                      onClick={() => handleEmitNFe(order.id, order.type as any)}
                    >
                      <div className="flex-1">
                        <div className="flex items-center gap-2">
                          <p className="font-bold text-foreground">{order.number}</p>
                          <Badge variant="outline" className="text-[10px] h-4 px-1.5 uppercase font-medium">
                            {(order.origin ?? order.type) === 'quote' ? 'Orçamento' : 'Pedido'}
                          </Badge>
                        </div>
                        <p className="text-xs text-muted-foreground">{order.customer} • {new Date(order.date).toLocaleDateString('pt-BR')}</p>
                      </div>
                      <div className="text-right flex items-center gap-3">
                        <p className="font-semibold text-foreground">R$ {order.total.toLocaleString('pt-BR', { minimumFractionDigits: 2 })}</p>
                        <ArrowRight className="h-4 w-4 text-muted-foreground/50 group-hover:text-primary transition-colors" />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </ScrollArea>
          </DialogContent>
        </Dialog>
    </PageShell>
  );
}

const INVOICE_STATUS_LABEL: Record<string, string> = {
  draft: "Rascunho",
  pending: "Processando",
  authorized: "Autorizada",
  rejected: "Rejeitada",
  denied: "Denegada",
  cancelled: "Cancelada",
  error: "Erro",
};

function saveText(filename: string, content: string, mime: string) {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** Ações reais de uma nota: consultar SEFAZ, DANFE, XML, e-mail, carta de correção e cancelamento. */
function InvoiceActions({ inv, confirm }: { inv: any; confirm: (o: any) => Promise<boolean> }) {
  const queryClient = useQueryClient();
  const refreshFn = useServerFn(refreshNFe);
  const downloadFn = useServerFn(downloadNFe);
  const cancelFn = useServerFn(cancelNFe);
  const correctFn = useServerFn(correctNFe);
  const emailFn = useServerFn(emailNFe);
  const [busy, setBusy] = useState<string | null>(null);
  const [whatsapp, setWhatsapp] = useState(false);
  const transmitted = inv.provider === "sefaz" && !!inv.access_key;
  const done = () => {
    queryClient.invalidateQueries({ queryKey: ["fiscal-invoices"] });
    queryClient.invalidateQueries({ queryKey: ["fiscal-status"] });
    queryClient.invalidateQueries({ queryKey: ["fiscal-billing-orders"] });
  };
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err: any) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  };
  if (!transmitted) return null;
  const icon = (key: string, I: any) =>
    busy === key ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <I className="mr-1.5 h-4 w-4" />;
  // O menu fecha antes de abrir prompt/diálogo (evita foco preso na página).
  const later = (fn: () => void) => () => {
    setTimeout(fn, 0);
  };

  const refresh = () =>
    run("refresh", async () => {
      const r: any = await refreshFn({ data: { invoiceId: inv.id } });
      toast.success(`NF-e nº ${r.invoice_number}: ${INVOICE_STATUS_LABEL[r.status] ?? r.status}`);
      done();
    });
  const email = () =>
    run("email", async () => {
      const r: any = await emailFn({ data: { invoiceId: inv.id } });
      toast.success(`XML da NF-e enviado para ${r.to}.`);
    });
  const correct = () => {
    const correcao = window.prompt(
      "Carta de correção (15 a 1000 caracteres). Não pode alterar valores, impostos, quantidades, emitente, destinatário nem datas:",
      "",
    );
    if (!correcao) return;
    run("cce", async () => {
      await correctFn({ data: { invoiceId: inv.id, correcao } });
      toast.success(`Carta de correção registrada na NF-e nº ${inv.invoice_number}.`);
      done();
    });
  };
  const cancel = async () => {
    const ok = await confirm({
      title: `Cancelar a NF-e nº ${inv.invoice_number}?`,
      description: "O cancelamento é enviado à SEFAZ e não pode ser desfeito. Só é aceito em até 24 horas da autorização.",
      confirmLabel: "Continuar",
    });
    if (!ok) return;
    const justificativa = window.prompt("Justificativa do cancelamento (mínimo 15 caracteres):", "");
    if (!justificativa) return;
    run("cancel", async () => {
      await cancelFn({ data: { invoiceId: inv.id, justificativa } });
      toast.success(`NF-e nº ${inv.invoice_number} cancelada.`);
      done();
    });
  };
  const copyKey = () => {
    navigator.clipboard.writeText(inv.access_key);
    toast.success("Chave de acesso copiada!");
  };

  const processing = inv.status === "pending" || inv.status === "error";
  const hasFiles = inv.status === "authorized" || inv.status === "cancelled";
  const authorized = inv.status === "authorized";

  // Visíveis só as ações principais; o resto fica no menu "⋯" (a linha não estoura a tabela).
  return (
    <>
      {processing && (
        <Button variant="outline" size="sm" className="h-8" disabled={!!busy} onClick={refresh}>
          {icon("refresh", RefreshCw)}Atualizar
        </Button>
      )}
      {hasFiles && (
        <>
          <Button variant="outline" size="sm" className="h-8" disabled={!!busy} onClick={() => run("pdf", async () => {
            const file = await downloadFn({ data: { invoiceId: inv.id } });
            const { generateDanfe } = await import("@/lib/fiscal/danfe");
            generateDanfe(file.xml, { cancelled: inv.status === "cancelled" }).save(`DANFE-${inv.invoice_number}-${inv.access_key}.pdf`);
          })}>
            {icon("pdf", FileText)}DANFE
          </Button>
          <Button variant="outline" size="sm" className="h-8" disabled={!!busy} onClick={() => run("xml", async () => {
            const file = await downloadFn({ data: { invoiceId: inv.id } });
            saveText(file.filename, file.xml, "application/xml");
          })}>
            {icon("xml", Download)}XML
          </Button>
        </>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="sm" className="h-8 w-8 p-0" disabled={!!busy} aria-label="Mais ações">
            {busy && !["pdf", "xml", "refresh"].includes(busy) ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <MoreHorizontal className="h-4 w-4" />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {authorized && (
            <DropdownMenuItem onSelect={later(refresh)}>
              <RefreshCw className="mr-2 h-4 w-4" /> Consultar na SEFAZ
            </DropdownMenuItem>
          )}
          {authorized && (
            <DropdownMenuItem onSelect={later(email)}>
              <Mail className="mr-2 h-4 w-4" /> Enviar XML por e-mail
            </DropdownMenuItem>
          )}
          {authorized && (
            <DropdownMenuItem onSelect={later(correct)}>
              <FileText className="mr-2 h-4 w-4" /> Carta de correção
            </DropdownMenuItem>
          )}
          {authorized && inv.environment === "producao" && (
            <DropdownMenuItem onSelect={later(() => setWhatsapp(true))}>
              <Send className="mr-2 h-4 w-4" /> Enviar pelo WhatsApp
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={later(copyKey)}>
            <Copy className="mr-2 h-4 w-4" /> Copiar chave de acesso
          </DropdownMenuItem>
          {authorized && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-primary focus:text-primary"
                onSelect={later(() => void cancel())}
              >
                <Ban className="mr-2 h-4 w-4" /> Cancelar NF-e
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <NfeWhatsAppDialog
        invoice={whatsapp ? inv : null}
        customer={{ name: inv.recipient_name }}
        onOpenChange={(o) => setWhatsapp(o)}
      />
    </>
  );
}

function KpiCard({
  value,
  label,
  icon: Icon,
  hint,
  tone = "neutral",
}: {
  value: string;
  label: string;
  icon: any;
  hint: string;
  tone?: "red" | "amber" | "emerald" | "slate" | "neutral";
}) {
  const iconTones = {
    red: "bg-primary/10 text-primary",
    amber: "bg-amber-500/10 text-amber-600",
    emerald: "bg-emerald-500/10 text-emerald-600",
    slate: "bg-slate-500/10 text-slate-600",
    neutral: "bg-neutral-500/10 text-muted-foreground",
  };

  // Mesmo visual do StatCard comum: rótulo em cima, ícone neutro, número e explicação embaixo.
  const iconTone = tone === "amber" ? "bg-amber-50 text-amber-700" : tone === "red" ? "bg-primary/10 text-primary" : "bg-neutral-100 text-foreground";
  return (
    <div className="min-w-0 rounded-2xl border border-neutral-200 bg-white p-4 transition-colors hover:border-neutral-300 sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 text-[13px] font-medium leading-snug text-muted-foreground">{hint}</div>
        <div className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-full", iconTone)}>
          <Icon className="h-4 w-4" />
        </div>
      </div>
      <div className="mt-2 truncate text-2xl font-semibold tracking-tight tabular-nums">{value}</div>
      <p className="mt-1 text-xs text-muted-foreground">{label}</p>
    </div>
  );
}


