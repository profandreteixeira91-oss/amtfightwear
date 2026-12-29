import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { OrderShippingPanel } from "@/components/store/OrderShippingPanel";
import {
  adminGetOrderDetail,
  adminAddOrderNote,
  adminUpdateOrderFields,
} from "@/lib/store/order-detail.functions";
import { adminUpdateOrderStatus } from "@/lib/store/store.functions";
import { READY_TO_SHIP, useAutoShip } from "@/lib/store/use-auto-ship";
import { adminSendTrackingWhatsApp } from "@/lib/store/whatsapp-admin.functions";
import { adminCheckOrderPayment } from "@/lib/store/amtpag.functions";
import { PageShell } from "@/components/common/PageShell";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatBRL } from "@/lib/store/cart-store";
import {
  orderStatusLabel,
  paymentStatusLabel,
  orderStatusOptions,
  paymentStatusOptions,
  orderStatusBadgeClass,
} from "@/lib/store/order-status";
import { useConfirm } from "@/components/common/ConfirmDialog";
import {
  ArrowLeft,
  Package,
  RefreshCw,
  Truck,
  ExternalLink,
  Printer,
  User,
  MapPin,
  Receipt,
  History,
  StickyNote,
  Factory,
  Wallet,
  MessageCircle,
} from "lucide-react";
import { ADMIN_REFRESH } from "@/lib/admin-refresh";

export const Route = createFileRoute("/_authenticated/admin/pedidos/$orderId")({
  head: () => ({ meta: [{ title: "Detalhes do pedido e etiqueta — AMT Fight Wear" }, { name: "description", content: "Consulta do pedido, pagamento de envio e impressão da etiqueta." }, { property: "og:title", content: "Detalhes do pedido — AMT Fight Wear" }, { property: "og:description", content: "Gestão do envio e da etiqueta do pedido." }, { property: "og:type", content: "website" }, { name: "twitter:card", content: "summary" }] }),
  component: AdminOrderDetailPage,
});

type AnyRec = Record<string, unknown>;

const str = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v));
const dt = (v: unknown) => (v ? new Date(String(v)).toLocaleString("pt-BR") : "—");

function Field({ label, value, mono }: { label: string; value: React.ReactNode; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className={mono ? "break-all font-mono text-xs" : "text-sm"}>{value}</div>
    </div>
  );
}

function addressLines(raw: unknown): string[] {
  const a = (raw ?? {}) as AnyRec;
  if (!a || Object.keys(a).length === 0) return [];
  const line1 = [a.street ?? a.address ?? a.logradouro, a.number ?? a.numero].filter(Boolean).join(", ");
  const line2 = [a.complement ?? a.complemento, a.neighborhood ?? a.bairro].filter(Boolean).join(" · ");
  const line3 = [a.city ?? a.cidade, a.state ?? a.uf].filter(Boolean).join(" / ");
  const line4 = a.zip ?? a.zipcode ?? a.cep ?? a.postal_code;
  return [line1, line2, line3, line4 ? `CEP ${String(line4)}` : ""].filter((l) => l && l.length > 0) as string[];
}

function AdminOrderDetailPage() {
  const { orderId } = Route.useParams();
  const getFn = useServerFn(adminGetOrderDetail);
  const statusFn = useServerFn(adminUpdateOrderStatus);
  const autoShip = useAutoShip();
  const noteFn = useServerFn(adminAddOrderNote);
  const fieldsFn = useServerFn(adminUpdateOrderFields);
  const trackingFn = useServerFn(adminSendTrackingWhatsApp);
  const [confirmTracking, confirmTrackingDialog] = useConfirm();

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ["admin", "store", "order", orderId],
    queryFn: () => getFn({ data: { id: orderId } }),
    refetchInterval: ADMIN_REFRESH.queue,
  });

  const order = (data?.order ?? null) as AnyRec | null;
  const [note, setNote] = useState("");
  const [notes, setNotes] = useState("");
  const [tracking, setTracking] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    if (order) {
      setNotes(String(order.notes ?? ""));
      setTracking(String(order.shipping_tracking ?? ""));
    }
  }, [order?.id, order?.notes, order?.shipping_tracking]);

  const run = async (key: string, fn: () => Promise<void>) => {
    try {
      setBusy(key);
      await fn();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Erro");
    } finally {
      setBusy(null);
    }
  };

  if (isLoading) {
    return (
      <PageShell title="Pedido" description="Carregando…">
        <div className="h-64 animate-pulse rounded-xl bg-muted" />
      </PageShell>
    );
  }

  if (error || !order) {
    return (
      <PageShell title="Pedido" description="Não foi possível carregar">
        <Card>
          <CardContent className="space-y-3 p-6 text-sm">
            <p className="text-muted-foreground">
              {error instanceof Error ? error.message : "Pedido não encontrado."}
            </p>
            <Button asChild variant="outline">
              <Link to="/admin/pedidos">
                <ArrowLeft className="mr-1 h-4 w-4" /> Voltar aos pedidos
              </Link>
            </Button>
          </CardContent>
        </Card>
      </PageShell>
    );
  }

  const items = (data?.items ?? []) as AnyRec[];
  const products = (data?.products ?? []) as AnyRec[];
  const events = (data?.events ?? []) as AnyRec[];
  const notifications = (data?.notifications ?? []) as AnyRec[];
  const production = (data?.production ?? []) as AnyRec[];
  const customerOrders = (data?.customerOrders ?? []) as AnyRec[];
  const productById = new Map(products.map((p) => [String(p.id), p]));

  const timeline = [
    ...events.map((e) => ({
      id: `e-${String(e.id)}`,
      when: String(e.created_at),
      title: String(e.message ?? e.event),
      tag: String(e.event),
      who: (e.actor_email as string | null) ?? null,
    })),
    ...notifications.map((n) => ({
      id: `n-${String(n.id)}`,
      when: String(n.created_at),
      title: String(n.title ?? n.event),
      tag: `notificação · ${String(n.event)}`,
      who: null as string | null,
    })),
    {
      id: "created",
      when: String(order.created_at),
      title: "Pedido criado",
      tag: "created",
      who: null as string | null,
    },
  ].sort((a, b) => new Date(b.when).getTime() - new Date(a.when).getTime());

  const saveStatus = (status: string, payment_status?: string) =>
    run("status", async () => {
      await statusFn({ data: { id: orderId, status, ...(payment_status ? { payment_status } : {}) } });
      toast.success("Status atualizado");
      // Pronto para envio: compra a etiqueta do frete escolhido com o saldo do Melhor Envio.
      if (status === READY_TO_SHIP) await autoShip(orderId);
      await refetch();
    });

  const saveFields = (patch: Record<string, string>) =>
    run("fields", async () => {
      await fieldsFn({ data: { id: orderId, ...patch } });
      toast.success("Pedido atualizado");
      await refetch();
    });

  const savedTracking = String(order.shipping_tracking ?? "").trim();
  const trackingSentAt = (() => {
    const notified = (order.whatsapp_notified ?? {}) as Record<string, unknown>;
    const v = savedTracking ? notified[`tracking:${savedTracking}`] : null;
    return typeof v === "string" ? v : null;
  })();
  const sendTracking = () =>
    run("tracking-wa", async () => {
      const ok = await confirmTracking({
        title: trackingSentAt ? "Reenviar o rastreio no WhatsApp?" : "Enviar o rastreio no WhatsApp?",
        description: `O cliente recebe o código ${savedTracking} e o link para acompanhar a entrega.`,
        confirmLabel: "Enviar",
      });
      if (!ok) return;
      const { results } = await trackingFn({ data: { order_ids: [orderId], force: true } });
      const r = results[0];
      if (!r?.ok) throw new Error(r?.error ?? "Não foi possível enviar.");
      toast.success("Rastreio enviado ao cliente no WhatsApp");
      await refetch();
    });

  return (
    <PageShell
      title={`Pedido ${String(order.order_number ?? "")}`}
      description={`Criado em ${dt(order.created_at)} · ${str(order.customer_name)}`}
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild variant="outline">
            <Link to="/admin/pedidos">
              <ArrowLeft className="mr-1 h-4 w-4" /> Todos os pedidos
            </Link>
          </Button>
          <Button variant="outline" onClick={() => window.print()}>
            <Printer className="mr-1 h-4 w-4" /> Imprimir
          </Button>
        </div>
      }
    >
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Badge className={orderStatusBadgeClass(String(order.status ?? ""))}>
          {orderStatusLabel[String(order.status ?? "")] ?? str(order.status)}
        </Badge>
        <Badge variant="outline">
          Pagamento: {paymentStatusLabel[String(order.payment_status ?? "")] ?? str(order.payment_status)}
        </Badge>
        <Badge variant="secondary">
          <Truck className="mr-1 h-3 w-3" /> {str(order.melhor_envio_status)}
        </Badge>
        <span className="font-mono text-xs text-muted-foreground">{String(order.id)}</span>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-4">
          {/* Itens */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Package className="h-4 w-4" /> Itens do pedido ({items.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="divide-y p-0">
              {items.map((it) => {
                const p = productById.get(String(it.product_id ?? ""));
                return (
                  <div key={String(it.id)} className="flex gap-3 p-4">
                    <div className="h-16 w-16 shrink-0 overflow-hidden rounded-md border bg-muted">
                      {it.image_url ? (
                        <img src={String(it.image_url)} alt="" className="h-full w-full object-contain" />
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="text-sm font-semibold">{str(it.product_name)}</div>
                      {it.variant_label ? (
                        <div className="text-xs text-muted-foreground">{String(it.variant_label)}</div>
                      ) : null}
                      <div className="text-xs text-muted-foreground">
                        SKU {str(it.sku ?? p?.sku)} · Qtd {str(it.quantity)} × {formatBRL(Number(it.unit_price ?? 0))}
                        {it.production_days ? ` · produção ${String(it.production_days)}d` : ""}
                      </div>
                      {p ? (
                        <div className="text-xs text-muted-foreground">
                          Estoque atual: <b>{str(p.stock)}</b>
                          {p.weight_grams ? ` · ${String(p.weight_grams)}g` : ""}
                          {p.length_cm ? ` · ${String(p.length_cm)}×${String(p.width_cm)}×${String(p.height_cm)}cm` : ""}
                        </div>
                      ) : null}
                      {typeof (it.custom_config as { embroidery_name?: unknown } | null)?.embroidery_name === "string" ? (
                        <div className="mt-1 inline-flex items-center gap-1.5 rounded-md bg-primary/10 px-2 py-1 text-xs text-primary">
                          Nome a bordar:{" "}
                          <b className="tracking-wide">{String((it.custom_config as { embroidery_name: string }).embroidery_name)}</b>
                        </div>
                      ) : it.custom_config ? (
                        <pre className="mt-1 max-h-32 overflow-auto rounded bg-muted p-2 text-[11px]">
                          {JSON.stringify(it.custom_config, null, 2)}
                        </pre>
                      ) : null}
                    </div>
                    <div className="shrink-0 text-right text-sm font-bold tabular-nums">
                      {formatBRL(Number(it.total_price ?? 0))}
                    </div>
                  </div>
                );
              })}
              {items.length === 0 && (
                <div className="p-6 text-sm text-muted-foreground">Nenhum item registrado.</div>
              )}
            </CardContent>
          </Card>

          {/* Pagamento */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Receipt className="h-4 w-4" /> Pagamento
              </CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-3">
              <Field label="Método" value={str(order.payment_method)} />
              <Field label="Provedor" value={str(order.payment_provider)} />
              <Field label="Parcelas" value={str(order.installments)} />
              <Field label="Referência" value={str(order.payment_reference)} mono />
              <Field label="Cartão final" value={str(order.card_last4)} />
              <Field label="Mercado Pago ID" value={str(order.mp_payment_id)} mono />
              <Field label="Asaas pagamento" value={str(order.asaas_payment_id)} mono />
              <Field label="Pix expira em" value={dt(order.asaas_pix_expires_at)} />
              <Field
                label="Links"
                value={
                  <div className="flex flex-wrap gap-2">
                    {order.asaas_invoice_url ? (
                      <a
                        className="inline-flex items-center gap-1 text-xs underline"
                        href={String(order.asaas_invoice_url)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Fatura <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : null}
                    {order.asaas_boleto_url ? (
                      <a
                        className="inline-flex items-center gap-1 text-xs underline"
                        href={String(order.asaas_boleto_url)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Boleto <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : null}
                    {!order.asaas_invoice_url && !order.asaas_boleto_url ? "—" : null}
                  </div>
                }
              />
            </CardContent>
            {order.amtpag_cobranca_id ? (
              <AmtpagPaymentBox orderId={orderId} cobrancaId={String(order.amtpag_cobranca_id)} onChange={() => refetch()} />
            ) : null}
          </Card>

          {/* Envio */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Truck className="h-4 w-4" /> Envio
              </CardTitle>
            </CardHeader>
            <CardContent>
              <OrderShippingPanel orderId={orderId} onChange={() => refetch()} />
              {order.melhor_envio_cart_id || order.melhor_envio_order_id ? null : (
              <details className="mt-4 rounded-md border p-3" open={Boolean(savedTracking)}>
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                Envio fora do Melhor Envio (retirada ou entrega própria): informar rastreio manualmente
              </summary>
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <div className="min-w-[200px] flex-1">
                  <div className="mb-1 text-[11px] uppercase text-muted-foreground">Código de rastreio</div>
                  <Input value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder="Ex.: AA123456789BR" />
                </div>
                <Button
                  variant="outline"
                  disabled={busy === "fields"}
                  onClick={() => saveFields({ shipping_tracking: tracking })}
                >
                  Salvar rastreio
                </Button>
                <Button
                  variant="outline"
                  disabled={!savedTracking || tracking.trim() !== savedTracking || busy !== null}
                  onClick={sendTracking}
                >
                  <MessageCircle className="mr-1 h-4 w-4" />
                  {busy === "tracking-wa" ? "Enviando…" : trackingSentAt ? "Reenviar no WhatsApp" : "Enviar no WhatsApp"}
                </Button>
              </div>
              {confirmTrackingDialog}
              <p className="mt-2 text-xs text-muted-foreground">
                {!savedTracking
                  ? "O cliente não recebe o rastreio sozinho: salve o código e envie pelo botão acima."
                  : trackingSentAt
                    ? `Rastreio enviado ao cliente em ${dt(trackingSentAt)}.`
                    : "Este código ainda não foi enviado ao cliente."}
              </p>
              </details>
              )}
            </CardContent>
          </Card>

          {/* Produção */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Factory className="h-4 w-4" /> Produção ({production.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              {production.map((j) => (
                <div key={String(j.id)} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm">
                  <div className="min-w-0">
                    <div className="font-medium">{str(j.product_name)}</div>
                    <div className="text-xs text-muted-foreground">
                      {str(j.variant_label)} · Qtd {str(j.quantity)} · Prazo {j.deadline ? new Date(String(j.deadline)).toLocaleDateString("pt-BR") : "—"}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">{str(j.stage)}</Badge>
                    <Badge variant="secondary">{str(j.status)}</Badge>
                  </div>
                </div>
              ))}
              {production.length === 0 && (
                <div className="text-sm text-muted-foreground">Nenhum job de produção vinculado.</div>
              )}
            </CardContent>
          </Card>

          {/* Histórico */}
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <History className="h-4 w-4" /> Histórico do pedido
              </CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="space-y-3">
                {timeline.map((t) => (
                  <li key={t.id} className="flex gap-3">
                    <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-primary" />
                    <div className="min-w-0">
                      <div className="text-sm">{t.title}</div>
                      <div className="text-xs text-muted-foreground">
                        {dt(t.when)} · {t.tag}
                        {t.who ? ` · ${t.who}` : ""}
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        </div>

        {/* Coluna lateral */}
        <div className="space-y-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Resumo financeiro</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1.5 text-sm">
              <div className="flex justify-between">
                <span className="text-muted-foreground">Subtotal</span>
                <span className="tabular-nums">{formatBRL(Number(order.subtotal ?? 0))}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Frete</span>
                <span className="tabular-nums">{formatBRL(Number(order.shipping_cost ?? 0))}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">Desconto</span>
                <span className="tabular-nums">−{formatBRL(Number(order.discount ?? 0))}</span>
              </div>
              <Separator className="my-2" />
              <div className="flex items-baseline justify-between">
                <span className="font-semibold">Total</span>
                <span className="text-xl font-bold tabular-nums">{formatBRL(Number(order.total ?? 0))}</span>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Status</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div>
                <div className="mb-1 text-[11px] uppercase text-muted-foreground">Status do pedido</div>
                <Select value={String(order.status ?? "")} onValueChange={(v) => saveStatus(v)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {orderStatusOptions.map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <div className="mb-1 text-[11px] uppercase text-muted-foreground">Status do pagamento</div>
                <Select
                  value={String(order.payment_status ?? "")}
                  onValueChange={(v) => saveStatus(String(order.status ?? ""), v)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {paymentStatusOptions.map((s) => (
                      <SelectItem key={s.value} value={s.value}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <User className="h-4 w-4" /> Cliente
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2">
              <Field label="Nome" value={str(order.customer_name)} />
              <Field label="E-mail" value={str(order.customer_email)} />
              <Field label="Telefone" value={str(order.customer_phone)} />
              <Field label="Documento" value={str(order.customer_document)} />
              <Separator />
              <div>
                <div className="mb-1 flex items-center gap-1 text-[11px] uppercase text-muted-foreground">
                  <MapPin className="h-3 w-3" /> Entrega
                </div>
                {addressLines(order.shipping_address).length ? (
                  addressLines(order.shipping_address).map((l) => (
                    <div key={l} className="text-sm">
                      {l}
                    </div>
                  ))
                ) : (
                  <div className="text-sm text-muted-foreground">—</div>
                )}
              </div>
              <Separator />
              <div>
                <div className="mb-1 text-[11px] uppercase text-muted-foreground">
                  Histórico do cliente ({customerOrders.length})
                </div>
                <div className="space-y-1">
                  {customerOrders.map((c) => (
                    <Link
                      key={String(c.id)}
                      to="/admin/pedidos/$orderId"
                      params={{ orderId: String(c.id) }}
                      className="flex items-center justify-between rounded px-1 py-0.5 text-xs hover:bg-accent"
                    >
                      <span className="font-mono">{str(c.order_number)}</span>
                      <span className="tabular-nums">{formatBRL(Number(c.total ?? 0))}</span>
                    </Link>
                  ))}
                </div>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <StickyNote className="h-4 w-4" /> Observações internas
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <Textarea
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                rows={3}
                placeholder="Observações do pedido"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={busy === "fields"}
                onClick={() => saveFields({ notes })}
              >
                Salvar observações
              </Button>
              <Separator />
              <Textarea
                value={note}
                onChange={(e) => setNote(e.target.value)}
                rows={2}
                placeholder="Adicionar nota ao histórico"
              />
              <Button
                size="sm"
                disabled={!note.trim() || busy === "note"}
                onClick={() =>
                  run("note", async () => {
                    await noteFn({ data: { id: orderId, note: note.trim() } });
                    setNote("");
                    toast.success("Nota adicionada");
                    await refetch();
                  })
                }
              >
                Adicionar nota
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
    </PageShell>
  );
}

const AMTPAG_STATUS: Record<string, string> = {
  pendente: "Aguardando pagamento",
  vencida: "Vencida",
  paga: "Paga",
  cancelada: "Cancelada",
  estornada: "Estornada",
};

/** Cobrança do pedido na AMT Pagamentos: conferir no núcleo (se o aviso atrasou) e copiar o link para o cliente. */
function AmtpagPaymentBox({ orderId, cobrancaId, onChange }: { orderId: string; cobrancaId: string; onChange: () => void }) {
  const checkFn = useServerFn(adminCheckOrderPayment);
  const [checking, setChecking] = useState(false);
  const link = `${typeof window !== "undefined" ? window.location.origin : "https://amtfightwear.com.br"}/loja/pagar?c=${encodeURIComponent(cobrancaId)}`;
  return (
    <CardContent className="flex flex-wrap items-center gap-2 border-t pt-4 text-xs">
      <span className="text-muted-foreground">AMT Pagamentos:</span>
      <span className="font-mono">{cobrancaId}</span>
      <Button
        size="sm"
        variant="outline"
        disabled={checking}
        onClick={async () => {
          setChecking(true);
          try {
            const r = await checkFn({ data: { order_id: orderId } });
            toast.success(`Cobrança: ${AMTPAG_STATUS[r.status] ?? r.status}`, {
              description: r.applied ? "Pedido atualizado." : undefined,
            });
            onChange();
          } catch (err) {
            toast.error("Não foi possível conferir", { description: (err as Error).message });
          } finally {
            setChecking(false);
          }
        }}
      >
        {checking ? "Conferindo…" : "Conferir pagamento"}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        onClick={() => {
          navigator.clipboard.writeText(link);
          toast.success("Link de pagamento copiado");
        }}
      >
        Copiar link de pagamento
      </Button>
    </CardContent>
  );
}
