import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  ExternalLink,
  FileText,
  Loader2,
  Package,
  RefreshCw,
  Truck,
  Wallet,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/common/ConfirmDialog";
import { MelhorEnvioBalanceDialog } from "@/components/store/MelhorEnvioBalanceDialog";
import {
  ShippingPreparationDialog,
  type ShippingSelection,
} from "@/components/store/ShippingPreparationDialog";
import {
  adminMelhorEnvioCheckout,
  adminMelhorEnvioGenerate,
  adminMelhorEnvioPurchaseInfo,
  adminMelhorEnvioQuoteOrder,
  adminMelhorEnvioRemoveFromCart,
  adminMelhorEnvioSyncTracking,
  adminOrderShippingState,
} from "@/lib/store/shipping.functions";
import { PAID_SHIPPING_STATUSES, shippingStatusLabel } from "@/lib/store/shipping-flow";
import { formatBRL } from "@/lib/store/cart-store";
import { cn } from "@/lib/utils";

/**
 * Envio de um pedido, o mesmo na lista de pedidos e no detalhe — para pedidos da loja e de orçamentos:
 *  1. Frete: o que o cliente escolheu no checkout ou um da cotação (orçamentos sempre cotam aqui);
 *  2. Revisar destinatário, embalagem e agência, e colocar no carrinho do Melhor Envio;
 *  3. Pagar a etiqueta com o saldo da carteira (com recarga por Pix sem sair do sistema);
 *  4. Imprimir a etiqueta e acompanhar o rastreio (o aviso no WhatsApp é o dono quem manda).
 * Com NF-e autorizada, o envio vai com a chave da nota; sem ela, com declaração de conteúdo.
 */
export function OrderShippingPanel({
  orderId,
  onChange,
}: {
  orderId: string;
  onChange?: () => void;
}) {
  const stateFn = useServerFn(adminOrderShippingState);
  const quoteFn = useServerFn(adminMelhorEnvioQuoteOrder);
  const purchaseFn = useServerFn(adminMelhorEnvioPurchaseInfo);
  const checkout = useServerFn(adminMelhorEnvioCheckout);
  const generate = useServerFn(adminMelhorEnvioGenerate);
  const sync = useServerFn(adminMelhorEnvioSyncTracking);
  const removeFn = useServerFn(adminMelhorEnvioRemoveFromCart);
  const [confirm, confirmDialog] = useConfirm();
  const [selection, setSelection] = useState<ShippingSelection | null>(null);
  const [showOptions, setShowOptions] = useState(false);
  const [topUp, setTopUp] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const state = useQuery({
    queryKey: ["admin", "store", "order", orderId, "shipping-state"],
    queryFn: () => stateFn({ data: { order_id: orderId } }),
    staleTime: 10_000,
  });
  const s = state.data;
  const status = s?.me_status ?? "";
  const paid = PAID_SHIPPING_STATUSES.includes(status);
  const inCart = Boolean(s?.cart_id) && !paid;
  const needsChoice = Boolean(s) && !s?.cart_id && !s?.shipment_id;
  const listOptions = needsChoice && (showOptions || !s?.chosen);

  const options = useQuery({
    queryKey: ["admin", "store", "order", orderId, "shipping-options"],
    queryFn: () => quoteFn({ data: { order_id: orderId } }),
    enabled: listOptions,
    staleTime: 60_000,
    retry: false,
  });
  const purchase = useQuery({
    queryKey: ["admin", "store", "order", orderId, "me-purchase"],
    queryFn: () => purchaseFn({ data: { order_id: orderId } }),
    enabled: inCart,
    staleTime: 15_000,
    // Cada tentativa espera o Melhor Envio; repetir 3 vezes deixava "Consultando saldo…" por muito tempo.
    retry: false,
  });
  const shortfall =
    purchase.data?.price != null
      ? Math.max(0, Math.round((purchase.data.price - purchase.data.balance) * 100) / 100)
      : 0;

  const refresh = async () => {
    await state.refetch();
    onChange?.();
  };

  // O item expirou no carrinho do Melhor Envio (o servidor já liberou o pedido): volta para a escolha do frete.
  const expired = purchase.data?.expired === true;
  useEffect(() => {
    if (!expired) return;
    toast.info("Este envio expirou no carrinho do Melhor Envio. Escolha o frete de novo.");
    setShowOptions(true);
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- uma vez por expiração
  }, [expired]);
  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não foi possível concluir.");
    } finally {
      setBusy(null);
    }
  };

  if (state.isPending) {
    return (
      <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Carregando o envio…
      </div>
    );
  }
  if (state.error || !s) {
    return (
      <div className="space-y-2 text-sm">
        <p role="alert" className="text-destructive">
          {state.error instanceof Error
            ? state.error.message
            : "Não foi possível carregar o envio."}
        </p>
        <Button size="sm" variant="outline" onClick={() => state.refetch()}>
          Tentar novamente
        </Button>
      </div>
    );
  }

  const buyLabel = () =>
    run("checkout", async () => {
      const ok = await confirm({
        title: "Comprar a etiqueta com o saldo do Melhor Envio?",
        description: `${purchase.data?.price != null ? formatBRL(purchase.data.price) : "O valor do frete"} será debitado da carteira do Melhor Envio e a etiqueta será gerada.`,
        confirmLabel: "Comprar etiqueta",
      });
      if (!ok) return;
      await checkout({ data: { order_ids: [orderId] } });
      toast.success("Etiqueta comprada");
      try {
        await generate({ data: { order_ids: [orderId] } });
        toast.success("Etiqueta pronta. Use Abrir PDF para imprimir.");
      } catch (e) {
        toast.info(e instanceof Error ? e.message : "A etiqueta fica pronta em instantes.");
      }
      await refresh();
    });

  const removeFromCart = () =>
    run("remove", async () => {
      const ok = await confirm({
        title: "Tirar este envio do carrinho?",
        description:
          "Nada foi pago ainda. O envio sai do carrinho do Melhor Envio e você escolhe outro frete, corrige o destinatário ou a embalagem.",
        confirmLabel: "Tirar do carrinho",
      });
      if (!ok) return;
      await removeFn({ data: { order_id: orderId } });
      toast.success("Envio retirado do carrinho. Escolha o frete de novo.");
      setShowOptions(true);
      await refresh();
    });

  const step = (n: number, title: string, active: boolean, done: boolean) => (
    <div className="flex items-center gap-2">
      <span
        className={cn(
          "grid h-5 w-5 shrink-0 place-items-center rounded-full text-[11px] font-bold",
          done
            ? "bg-emerald-600 text-white"
            : active
              ? "bg-primary text-primary-foreground"
              : "bg-muted text-muted-foreground",
        )}
      >
        {n}
      </span>
      <span className={cn("font-semibold", !active && !done && "text-muted-foreground")}>
        {title}
      </span>
    </div>
  );

  return (
    <div className="space-y-3 text-sm">
      {confirmDialog}
      <ShippingPreparationDialog
        orderId={orderId}
        selection={selection}
        onClose={() => setSelection(null)}
        onChange={() => void refresh()}
      />

      <div className="grid gap-3 rounded-md border bg-muted/40 p-3 sm:grid-cols-2">
        <Info
          label={
            s.origin === "quote"
              ? `Frete do orçamento ${s.quote_number ?? ""}`.trim()
              : "Frete escolhido pelo cliente"
          }
          value={s.service_name || s.chosen?.name || "A definir na cotação"}
        />
        <Info label="Frete cobrado do cliente" value={formatBRL(s.charged_shipping)} />
        <Info
          label="Etapa no Melhor Envio"
          value={shippingStatusLabel(s.me_status ?? (s.cart_id ? "in_cart" : null))}
        />
        <Info label="Rastreio" value={s.tracking || "—"} mono />
        <div className="sm:col-span-2">
          <div className="text-[11px] uppercase text-muted-foreground">Nota fiscal no envio</div>
          {s.nfe ? (
            <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
              <FileText className="h-3.5 w-3.5" /> NF-e nº {s.nfe.number}: a chave da nota vai junto
              com o envio.
            </div>
          ) : (
            <div className="text-muted-foreground">
              Sem NF-e autorizada: o envio vai com declaração de conteúdo. Para enviar com nota,
              emita a NF-e antes de contratar o frete.
            </div>
          )}
        </div>
      </div>

      {/* 1. Frete */}
      <div className="space-y-2 rounded-md border p-3">
        {step(1, "Escolher o frete", needsChoice, !needsChoice)}
        {needsChoice ? (
          <>
            {s.chosen ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 p-2">
                <div className="min-w-0">
                  <div className="font-medium">{s.chosen.name}</div>
                  <div className="text-xs text-muted-foreground">
                    Escolhido no checkout · cobrado {formatBRL(s.charged_shipping)}
                  </div>
                </div>
                <Button
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => s.chosen && setSelection({ id: s.chosen.id, name: s.chosen.name })}
                >
                  <Truck className="mr-1 h-3 w-3" /> Contratar este frete
                </Button>
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                {s.origin === "quote"
                  ? "Pedido de orçamento: escolha a transportadora na cotação abaixo."
                  : "O serviço escolhido pelo cliente não foi registrado: escolha o equivalente na cotação."}
              </p>
            )}
            {s.chosen ? (
              <button
                type="button"
                className="text-xs font-medium text-muted-foreground underline"
                onClick={() => setShowOptions((v) => !v)}
              >
                {showOptions ? "Ocultar outras opções" : "Ver outras opções de frete"}
              </button>
            ) : null}
            {listOptions ? (
              <ShippingOptions
                loading={options.isFetching}
                error={options.error instanceof Error ? options.error.message : null}
                options={options.data ?? []}
                chosenId={s.chosen?.id ?? null}
                disabled={busy !== null}
                onRetry={() => void options.refetch()}
                onPick={(o) => setSelection({ id: o.id, name: `${o.company} ${o.name}`.trim() })}
              />
            ) : null}
          </>
        ) : (
          <div className="text-xs text-muted-foreground">
            {s.service_name ?? s.chosen?.name ?? "Frete contratado"}
          </div>
        )}
      </div>

      {/* 2. Pagamento da etiqueta */}
      <div className="space-y-2 rounded-md border p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            {step(2, "Comprar a etiqueta", inCart, paid)}
            {inCart ? (
              <div className="mt-1 text-xs text-muted-foreground">
                {purchase.isPending ? (
                  "Consultando saldo…"
                ) : purchase.data ? (
                  `Etiqueta ${purchase.data.price != null ? formatBRL(purchase.data.price) : "—"} · saldo ${formatBRL(purchase.data.balance)}`
                ) : purchase.error ? (
                  <span className="text-destructive">
                    {purchase.error instanceof Error ? purchase.error.message : "Não foi possível consultar o saldo."}{" "}
                    <button type="button" className="underline" onClick={() => void purchase.refetch()}>
                      Tentar de novo
                    </button>
                  </span>
                ) : (
                  "Pagamento pela carteira do Melhor Envio."
                )}
              </div>
            ) : null}
          </div>
          {inCart ? (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="ghost" disabled={busy !== null} onClick={removeFromCart}>
                <X className="mr-1 h-3 w-3" /> {busy === "remove" ? "Retirando…" : "Trocar frete"}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => setTopUp(true)}
              >
                <Wallet className="mr-1 h-3 w-3" /> Adicionar saldo
              </Button>
              <Button
                size="sm"
                disabled={busy !== null || shortfall > 0 || purchase.isPending}
                onClick={buyLabel}
              >
                {busy === "checkout" ? "Comprando…" : "Comprar etiqueta"}
              </Button>
            </div>
          ) : null}
        </div>
        {inCart && shortfall > 0 ? (
          <div
            role="alert"
            className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-950/40 dark:text-amber-200"
          >
            Saldo insuficiente: faltam {formatBRL(shortfall)}. Adicione saldo por Pix para comprar a
            etiqueta.
          </div>
        ) : null}
        <MelhorEnvioBalanceDialog
          open={topUp}
          onOpenChange={setTopUp}
          suggested={shortfall > 0 ? shortfall : undefined}
          onPaid={() => void purchase.refetch()}
        />
      </div>

      {/* 3. Etiqueta */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
        <div>
          {step(3, "Imprimir a etiqueta", paid, Boolean(s.label_url))}
          {paid ? (
            <div className="mt-1 text-xs text-muted-foreground">
              {s.label_url ? "PDF disponível." : "Prepare a etiqueta para impressão."}
            </div>
          ) : null}
        </div>
        {paid ? (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={busy !== null}
              onClick={() =>
                run("gen", async () => {
                  await generate({ data: { order_ids: [orderId] } });
                  toast.success("Etiqueta pronta. Use Abrir PDF para imprimir.");
                  await refresh();
                })
              }
            >
              <Package className="mr-1 h-3 w-3" />{" "}
              {s.label_url ? "Atualizar impressão" : "Preparar impressão"}
            </Button>
            {s.label_url ? (
              <Button size="sm" variant="secondary" asChild>
                <a href={s.label_url} target="_blank" rel="noreferrer">
                  <ExternalLink className="mr-1 h-3 w-3" /> Abrir PDF
                </a>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 4. Rastreio */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
        <div>
          {step(4, "Rastreio", paid, status === "delivered")}
          {s.cart_id || s.shipment_id ? (
            <div className="mt-1 text-xs text-muted-foreground">
              {s.tracking ? `Código ${s.tracking}` : "O código aparece depois da postagem."} · o
              cliente recebe as atualizações no WhatsApp.
            </div>
          ) : null}
        </div>
        {s.cart_id || s.shipment_id ? (
          <Button
            size="sm"
            variant="outline"
            disabled={busy !== null}
            onClick={() =>
              run("sync", async () => {
                await sync({ data: { order_ids: [orderId] } });
                toast.success("Envio atualizado com o Melhor Envio");
                await refresh();
              })
            }
          >
            <RefreshCw className="mr-1 h-3 w-3" /> {busy === "sync" ? "Atualizando…" : "Atualizar"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

type QuoteOption = {
  id: number;
  name: string;
  company: string;
  price: number;
  delivery_time: number | null;
  error: string | null;
};

function ShippingOptions({
  loading,
  error,
  options,
  chosenId,
  disabled,
  onRetry,
  onPick,
}: {
  loading: boolean;
  error: string | null;
  options: QuoteOption[];
  chosenId: number | null;
  disabled: boolean;
  onRetry: () => void;
  onPick: (o: QuoteOption) => void;
}) {
  if (loading && !options.length) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> Cotando no Melhor Envio…
      </div>
    );
  }
  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span role="alert" className="text-destructive">
          {error}
        </span>
        <Button size="sm" variant="outline" className="h-7" onClick={onRetry}>
          Cotar de novo
        </Button>
      </div>
    );
  }
  const sorted = [...options].sort(
    (a, b) => Number(!!a.error) - Number(!!b.error) || a.price - b.price,
  );
  return (
    <div className="divide-y rounded-md border">
      {sorted.map((o) => (
        <div
          key={o.id}
          className={cn(
            "flex items-center justify-between gap-3 p-2",
            o.id === chosenId && "bg-primary/5",
          )}
        >
          <div className="min-w-0">
            <div className="font-medium">
              {o.company} · {o.name}
              {o.id === chosenId ? (
                <span className="ml-1 text-xs text-primary">(escolhido pelo cliente)</span>
              ) : null}
            </div>
            <div className="text-xs text-muted-foreground">
              {o.error ? o.error : `${o.delivery_time ?? "?"} dias úteis · ${formatBRL(o.price)}`}
            </div>
          </div>
          <Button size="sm" disabled={!!o.error || disabled} onClick={() => onPick(o)}>
            Escolher
          </Button>
        </div>
      ))}
      <div className="flex justify-end p-2">
        <Button
          size="sm"
          variant="ghost"
          className="h-7 text-xs"
          disabled={loading}
          onClick={onRetry}
        >
          <RefreshCw className={cn("mr-1 h-3 w-3", loading && "animate-spin")} /> Cotar de novo
        </Button>
      </div>
    </div>
  );
}

function Info({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <div className="text-[11px] uppercase text-muted-foreground">{label}</div>
      <div className={cn("break-words", mono ? "font-mono text-xs" : "text-sm")}>{value}</div>
    </div>
  );
}
