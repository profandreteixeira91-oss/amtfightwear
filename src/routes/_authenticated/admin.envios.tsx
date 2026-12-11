import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ExternalLink, Loader2, PackageCheck, Printer, RefreshCw, ShoppingCart, Truck, Wallet } from "lucide-react";
import { PageShell } from "@/components/common/PageShell";
import { useConfirm } from "@/components/common/ConfirmDialog";
import { OrderShippingPanel } from "@/components/store/OrderShippingPanel";
import { MelhorEnvioBalanceDialog } from "@/components/store/MelhorEnvioBalanceDialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  adminMelhorEnvioBalance,
  adminMelhorEnvioCheckout,
  adminMelhorEnvioGenerate,
  adminMelhorEnvioSyncTracking,
  adminShippingQueue,
  type ShippingQueueRow,
} from "@/lib/store/shipping.functions";
import {
  SHIPPING_STAGE_LABEL,
  SHIPPING_STAGES,
  shippingStatusLabel,
  type ShippingStage,
} from "@/lib/store/shipping-flow";
import { formatBRL } from "@/lib/store/cart-store";
import { orderStatusLabel } from "@/lib/store/order-status";
import { adminUpdateOrderStatus } from "@/lib/store/store.functions";
import { READY_TO_SHIP, summarizeAutoShip, useAutoShip, type AutoShipToastResult } from "@/lib/store/use-auto-ship";

export const Route = createFileRoute("/_authenticated/admin/envios")({
  head: () => ({ meta: [{ title: "Envios — AMT Fight Wear" }] }),
  component: ShippingQueuePage,
});

/** Etiquetas por link de impressão (e por chamada ao servidor). */
const PRINT_BATCH = 20;
/** Pedidos por chamada de rastreio (cada um consulta o Melhor Envio; só a entrega avisa o cliente). */
const SYNC_BATCH = 5;

const STAGE_HELP: Record<ShippingStage, string> = {
  contract:
    "Pedidos pagos sem frete contratado. Marque \"Pronto para envio\" quando o pacote estiver pronto: com frete escolhido no checkout, a etiqueta é comprada sozinha. Sem frete escolhido, abra o pedido e contrate.",
  cart: "Envios no carrinho do Melhor Envio, ainda sem pagamento. Selecione e compre as etiquetas de uma vez com o saldo da carteira.",
  print: "Etiquetas pagas que ainda não foram impressas. Selecione e gere um link com todas para imprimir.",
  post: "Etiquetas impressas esperando a postagem ou a coleta. Dá para imprimir de novo e atualizar o rastreio.",
  transit: "Pacotes postados a caminho do cliente. Atualize o rastreio para acompanhar cada etapa; o código vai ao cliente só quando você envia (Rastreio no WhatsApp).",
};

type PrintLink = { url: string; orders: string[] };

const chunks = <T,>(list: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

const errorText = (e: unknown) => (e instanceof Error ? e.message : "erro");

function ShippingQueuePage() {
  const queueFn = useServerFn(adminShippingQueue);
  const balanceFn = useServerFn(adminMelhorEnvioBalance);
  const checkout = useServerFn(adminMelhorEnvioCheckout);
  const generate = useServerFn(adminMelhorEnvioGenerate);
  const sync = useServerFn(adminMelhorEnvioSyncTracking);
  const updateStatus = useServerFn(adminUpdateOrderStatus);
  const autoShip = useAutoShip();
  const [confirm, confirmDialog] = useConfirm();

  const queue = useQuery({
    queryKey: ["admin", "store", "shipping-queue"],
    queryFn: () => queueFn(),
    retry: false,
  });
  const balance = useQuery({
    queryKey: ["admin", "store", "me-balance"],
    queryFn: () => balanceFn(),
    retry: false,
    staleTime: 15_000,
  });

  const rows = useMemo(() => queue.data ?? [], [queue.data]);
  const counts = useMemo(() => {
    const c = Object.fromEntries(SHIPPING_STAGES.map((s) => [s, 0])) as Record<ShippingStage, number>;
    for (const r of rows) c[r.stage] += 1;
    return c;
  }, [rows]);
  const [picked, setPicked] = useState<ShippingStage | null>(null);
  // Abre na primeira etapa com pedidos (a mais urgente), até a pessoa escolher outra.
  const stage: ShippingStage = picked ?? SHIPPING_STAGES.find((s) => counts[s] > 0) ?? "contract";
  const visible = rows.filter((r) => r.stage === stage);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const selectedRows = visible.filter((r) => selected.has(r.id));
  const allSelected = visible.length > 0 && selectedRows.length === visible.length;
  const toggle = (id: string, on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const [progress, setProgress] = useState<{ label: string; done: number; total: number } | null>(null);
  const [links, setLinks] = useState<PrintLink[] | null>(null);
  const [topUp, setTopUp] = useState(false);
  const [openOrder, setOpenOrder] = useState<ShippingQueueRow | null>(null);

  const refresh = async () => {
    await Promise.all([queue.refetch(), balance.refetch()]);
  };
  const changeStage = (s: ShippingStage) => {
    setPicked(s);
    setSelected(new Set());
  };

  // Valor das etiquetas selecionadas no carrinho x saldo da carteira.
  const cartTotal = selectedRows.reduce((sum, r) => sum + (r.label_price ?? 0), 0);
  const unpriced = selectedRows.filter((r) => r.label_price == null).length;
  const wallet = balance.data?.balance ?? null;
  const shortfall = wallet != null ? Math.max(0, Math.round((cartTotal - wallet) * 100) / 100) : 0;

  /** Gera as etiquetas e um link de impressão por lote de até 20. */
  const printOrders = async (list: ShippingQueueRow[]) => {
    const made: PrintLink[] = [];
    const failed: string[] = [];
    const batches = chunks(list, PRINT_BATCH);
    setProgress({ label: "Gerando etiquetas", done: 0, total: list.length });
    let done = 0;
    for (const batch of batches) {
      try {
        const { url } = await generate({ data: { order_ids: batch.map((r) => r.id) } });
        made.push({ url, orders: batch.map((r) => r.order_number) });
      } catch (e) {
        failed.push(errorText(e));
      }
      done += batch.length;
      setProgress({ label: "Gerando etiquetas", done, total: list.length });
    }
    setProgress(null);
    if (made.length) setLinks(made);
    if (failed.length) toast.error(failed[0]);
    return made.length > 0;
  };

  const buyLabels = async () => {
    const list = selectedRows;
    if (!list.length) return;
    const ok = await confirm({
      title: `Comprar ${list.length} etiqueta(s)?`,
      description: `${formatBRL(cartTotal)}${unpriced ? " (mais os envios sem valor consultado)" : ""} saem da carteira do Melhor Envio. Depois as etiquetas são geradas para imprimir.`,
      confirmLabel: "Comprar etiquetas",
    });
    if (!ok) return;
    const bought: ShippingQueueRow[] = [];
    const failed: string[] = [];
    setProgress({ label: "Comprando etiquetas", done: 0, total: list.length });
    // Uma de cada vez: cada compra confere o envio e o saldo no Melhor Envio antes de pagar.
    for (const [index, row] of list.entries()) {
      try {
        await checkout({ data: { order_ids: [row.id] } });
        bought.push(row);
      } catch (e) {
        failed.push(`${row.order_number}: ${errorText(e)}`);
      }
      setProgress({ label: "Comprando etiquetas", done: index + 1, total: list.length });
    }
    setProgress(null);
    setSelected(new Set());
    if (bought.length) toast.success(`${bought.length} etiqueta(s) comprada(s)`);
    if (failed.length) toast.error(`Não compradas: ${failed.slice(0, 2).join(" · ")}${failed.length > 2 ? "…" : ""}`);
    if (bought.length) {
      const printed = await printOrders(bought);
      if (!printed) toast.info("As etiquetas ficam prontas em instantes. Imprima pela etapa \"Imprimir etiqueta\".");
    }
    await refresh();
  };

  const printSelected = async () => {
    const list = selectedRows;
    if (!list.length) return;
    await printOrders(list);
    setSelected(new Set());
    await refresh();
  };

  const syncSelected = async () => {
    const list = selectedRows.filter((r) => r.has_me_shipment);
    if (!list.length) {
      toast.info("Os pedidos selecionados foram enviados fora do Melhor Envio: o rastreio é atualizado no próprio pedido.");
      return;
    }
    const failed: string[] = [];
    let done = 0;
    setProgress({ label: "Atualizando rastreio", done: 0, total: list.length });
    for (const batch of chunks(list, SYNC_BATCH)) {
      try {
        await sync({ data: { order_ids: batch.map((r) => r.id) } });
      } catch (e) {
        failed.push(errorText(e));
      }
      done += batch.length;
      setProgress({ label: "Atualizando rastreio", done, total: list.length });
    }
    setProgress(null);
    setSelected(new Set());
    if (failed.length) toast.error(failed[0]);
    else toast.success("Rastreio atualizado");
    await refresh();
  };

  /** Marca "Pronto para envio" (o cliente é avisado) e compra a etiqueta dos que têm frete escolhido. */
  const markReady = async () => {
    const list = selectedRows.filter((r) => r.status !== READY_TO_SHIP);
    const already = selectedRows.filter((r) => r.status === READY_TO_SHIP);
    if (!selectedRows.length) return;
    const ok = await confirm({
      title: `Marcar ${selectedRows.length} pedido(s) como Pronto para envio?`,
      description:
        "O cliente recebe o aviso no WhatsApp. Para os pedidos com frete escolhido no checkout, a etiqueta é comprada com o saldo do Melhor Envio e gerada para imprimir.",
      confirmLabel: "Marcar e comprar",
    });
    if (!ok) return;
    const results: AutoShipToastResult[] = [];
    const failed: string[] = [];
    const all = [...list, ...already];
    setProgress({ label: "Marcando e comprando etiquetas", done: 0, total: all.length });
    for (const [index, row] of all.entries()) {
      try {
        if (row.status !== READY_TO_SHIP) await updateStatus({ data: { id: row.id, status: READY_TO_SHIP } });
        results.push(await autoShip(row.id, { quiet: true }));
      } catch (e) {
        failed.push(`${row.order_number}: ${errorText(e)}`);
      }
      setProgress({ label: "Marcando e comprando etiquetas", done: index + 1, total: all.length });
    }
    setProgress(null);
    setSelected(new Set());
    summarizeAutoShip(results);
    if (failed.length) toast.error(`Não marcados: ${failed.slice(0, 2).join(" · ")}`);
    await refresh();
  };

  const busy = progress !== null;

  return (
    <PageShell
      title="Envios"
      description="Do pedido pago à entrega: contratar o frete, comprar e imprimir as etiquetas em lote e acompanhar o rastreio."
      actions={
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-sm">
            <Wallet className="h-4 w-4 text-muted-foreground" />
            <span className="text-muted-foreground">Saldo Melhor Envio</span>
            <span className="font-semibold tabular-nums">
              {balance.isPending ? "…" : wallet != null ? formatBRL(wallet) : "—"}
            </span>
          </div>
          <Button size="sm" variant="outline" onClick={() => setTopUp(true)}>
            Adicionar saldo
          </Button>
          <Button size="sm" variant="ghost" disabled={queue.isFetching} onClick={() => void refresh()}>
            <RefreshCw className={queue.isFetching ? "mr-1 h-4 w-4 animate-spin" : "mr-1 h-4 w-4"} /> Atualizar
          </Button>
        </div>
      }
    >
      {confirmDialog}
      <Tabs value={stage} onValueChange={(v) => changeStage(v as ShippingStage)}>
        <TabsList className="h-auto flex-wrap justify-start">
          {SHIPPING_STAGES.map((s) => (
            <TabsTrigger key={s} value={s} className="gap-1.5">
              {SHIPPING_STAGE_LABEL[s]}
              <Badge variant={counts[s] > 0 ? "default" : "secondary"} className="h-5 px-1.5 text-[11px] tabular-nums">
                {counts[s]}
              </Badge>
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <p className="-mt-2 text-sm text-muted-foreground">{STAGE_HELP[stage]}</p>

      {selectedRows.length > 0 ? (
        <Card className="border-primary/30 bg-primary/5">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3">
            <div className="text-sm">
              <span className="font-medium">{selectedRows.length} selecionado(s)</span>
              {stage === "cart" ? (
                <span className="text-muted-foreground">
                  {" "}
                  · etiquetas {formatBRL(cartTotal)}
                  {unpriced ? ` (${unpriced} sem valor)` : ""}
                </span>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-2">
              {stage === "contract" ? (
                <Button size="sm" disabled={busy} onClick={() => void markReady()}>
                  <PackageCheck className="mr-1 h-4 w-4" /> Pronto para envio
                </Button>
              ) : null}
              {stage === "cart" ? (
                <>
                  {shortfall > 0 ? (
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => setTopUp(true)}>
                      <Wallet className="mr-1 h-4 w-4" /> Adicionar {formatBRL(shortfall)}
                    </Button>
                  ) : null}
                  <Button size="sm" disabled={busy || shortfall > 0} onClick={() => void buyLabels()}>
                    <ShoppingCart className="mr-1 h-4 w-4" /> Comprar {selectedRows.length} etiqueta(s)
                  </Button>
                </>
              ) : null}
              {stage === "print" || stage === "post" ? (
                <Button size="sm" disabled={busy} onClick={() => void printSelected()}>
                  <Printer className="mr-1 h-4 w-4" />
                  {stage === "print" ? "Gerar e imprimir" : "Imprimir de novo"}
                </Button>
              ) : null}
              {stage === "post" || stage === "transit" ? (
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void syncSelected()}>
                  <Truck className="mr-1 h-4 w-4" /> Atualizar rastreio
                </Button>
              ) : null}
            </div>
          </CardContent>
          {stage === "cart" && shortfall > 0 ? (
            <div role="alert" className="border-t border-primary/20 px-3 py-2 text-xs text-amber-800 dark:text-amber-200">
              Saldo insuficiente: faltam {formatBRL(shortfall)} para as etiquetas selecionadas. Adicione saldo por Pix.
            </div>
          ) : null}
        </Card>
      ) : null}

      {progress ? (
        <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> {progress.label}: {progress.done} de {progress.total}…
        </div>
      ) : null}

      <Card>
        <CardContent className="p-0">
          {queue.isPending ? (
            <div className="space-y-2 p-4">
              {[0, 1, 2].map((i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : queue.error ? (
            <div className="space-y-2 p-4 text-sm">
              <p role="alert" className="text-destructive">
                {errorText(queue.error)}
              </p>
              <Button size="sm" variant="outline" onClick={() => void queue.refetch()}>
                Tentar novamente
              </Button>
            </div>
          ) : visible.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">Nenhum pedido nesta etapa.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10">
                      <Checkbox
                        checked={allSelected ? true : selectedRows.length > 0 ? "indeterminate" : false}
                        onCheckedChange={(v) => setSelected(v ? new Set(visible.map((r) => r.id)) : new Set())}
                        aria-label="Selecionar todos desta etapa"
                      />
                    </TableHead>
                    <TableHead>Pedido</TableHead>
                    <TableHead>Cliente</TableHead>
                    <TableHead>Destino</TableHead>
                    <TableHead>Frete</TableHead>
                    <TableHead className="text-right">{stage === "cart" ? "Etiqueta" : "Situação"}</TableHead>
                    <TableHead className="w-28" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visible.map((r) => (
                    <TableRow key={r.id} data-state={selected.has(r.id) ? "selected" : undefined}>
                      <TableCell>
                        <Checkbox
                          checked={selected.has(r.id)}
                          onCheckedChange={(v) => toggle(r.id, v === true)}
                          aria-label={`Selecionar pedido ${r.order_number}`}
                        />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Link
                          to="/admin/pedidos/$orderId"
                          params={{ orderId: r.id }}
                          className="font-mono text-xs font-medium hover:underline"
                        >
                          {r.order_number}
                        </Link>
                        {r.origin === "quote" ? (
                          <div className="text-[11px] text-muted-foreground">Orçamento {r.quote_number ?? ""}</div>
                        ) : null}
                        {r.status === READY_TO_SHIP && stage !== "transit" ? (
                          <Badge variant="outline" className="mt-0.5 border-violet-300 text-[10px] text-violet-700">
                            Pronto para envio
                          </Badge>
                        ) : null}
                      </TableCell>
                      <TableCell className="max-w-[220px] truncate">{r.customer_name}</TableCell>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{r.city || "—"}</TableCell>
                      <TableCell className="text-sm">
                        {r.service_name ?? <span className="text-muted-foreground">A escolher</span>}
                        {r.charged_shipping > 0 ? (
                          <div className="text-[11px] text-muted-foreground">cobrado {formatBRL(r.charged_shipping)}</div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-right text-sm">
                        {stage === "cart" ? (
                          r.label_price != null ? (
                            <span className="font-medium tabular-nums">{formatBRL(r.label_price)}</span>
                          ) : (
                            <span className="text-xs text-destructive">{r.label_error ?? "sem valor"}</span>
                          )
                        ) : stage === "transit" || stage === "post" ? (
                          <span className="text-xs">
                            {r.tracking ? <span className="font-mono">{r.tracking}</span> : shippingStatusLabel(r.me_status)}
                          </span>
                        ) : stage === "print" ? (
                          <span className="text-xs">{shippingStatusLabel(r.me_status)}</span>
                        ) : (
                          <span className="text-xs text-muted-foreground">{orderStatusLabel[r.status] ?? r.status}</span>
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        <Button size="sm" variant={stage === "contract" ? "default" : "ghost"} onClick={() => setOpenOrder(r)}>
                          {stage === "contract" ? "Contratar" : "Abrir"}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={openOrder !== null} onOpenChange={(o) => !o && setOpenOrder(null)}>
        <DialogContent className="max-h-[90dvh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Envio — {openOrder?.order_number}</DialogTitle>
            <DialogDescription>{openOrder?.customer_name}</DialogDescription>
          </DialogHeader>
          {openOrder ? <OrderShippingPanel orderId={openOrder.id} onChange={() => void refresh()} /> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={links !== null} onOpenChange={(o) => !o && setLinks(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Etiquetas prontas para imprimir</DialogTitle>
            <DialogDescription>
              Cada link abre as etiquetas (e a declaração de conteúdo, quando não há NF-e) numa página só. Use Ctrl+P
              para imprimir.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {links?.map((l, i) => (
              <a
                key={l.url}
                href={l.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-center justify-between gap-3 rounded-md border p-3 text-sm hover:bg-accent"
              >
                <span>
                  <span className="font-medium">
                    {links.length > 1 ? `Lote ${i + 1}: ` : ""}
                    {l.orders.length} etiqueta(s)
                  </span>
                  <span className="block text-xs text-muted-foreground">{l.orders.join(", ")}</span>
                </span>
                <ExternalLink className="h-4 w-4 shrink-0" />
              </a>
            ))}
          </div>
        </DialogContent>
      </Dialog>

      <MelhorEnvioBalanceDialog
        open={topUp}
        onOpenChange={setTopUp}
        suggested={shortfall > 0 ? shortfall : undefined}
        onPaid={() => void balance.refetch()}
      />
    </PageShell>
  );
}
