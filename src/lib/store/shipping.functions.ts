import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

import { requireStoreOwner } from "@/lib/auth/owner-middleware";
const ME_PROD = "https://www.melhorenvio.com.br/api/v2";
const ME_SANDBOX = "https://sandbox.melhorenvio.com.br/api/v2";

function baseUrl(env: string) {
  return env === "sandbox" ? ME_SANDBOX : ME_PROD;
}

function onlyDigits(s: string) {
  return (s ?? "").replace(/\D/g, "");
}

/* --------------------- Settings --------------------- */

export const getShippingSettings = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("store_shipping_settings")
      .select("*")
      .eq("singleton", true)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data;
  });

const SettingsInput = z.object({
  env: z.enum(["sandbox", "production"]),
  origin_zip: z.string().min(8),
  default_weight_kg: z.number().positive(),
  default_length_cm: z.number().int().positive(),
  default_width_cm: z.number().int().positive(),
  default_height_cm: z.number().int().positive(),
  default_insurance_value: z.number().min(0),
  sender_address_id: z.number().int().positive().nullable().optional(),
});

export const updateShippingSettings = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: z.infer<typeof SettingsInput>) => SettingsInput.parse(i))
  .handler(async ({ data, context }) => {
    const { assertSaasOwner } = await import("@/lib/auth/is-saas-owner");
    await assertSaasOwner(context);
    const patch = { ...data, origin_zip: onlyDigits(data.origin_zip) };
    if (!/^\d{8}$/.test(patch.origin_zip)) throw new Error("Informe um CEP de origem válido.");
    if (data.sender_address_id) {
      const { meRequest } = await import("./shipping-admin.server");
      const { SenderAddressesSchema } = await import("./shipping-sender");
      const address = SenderAddressesSchema.parse(await meRequest("/me/addresses", data.env)).find((a) => a.id === data.sender_address_id);
      if (!address) throw new Error("Endereço de remetente não encontrado no Melhor Envio.");
      patch.origin_zip = onlyDigits(address.postal_code);
    }
    const { data: updated, error } = await context.supabase
      .from("store_shipping_settings")
      .update(patch)
      .eq("singleton", true)
      .select()
      .single();
    if (error) throw new Error(error.message);
    return updated;
  });

/* --------------------- Cotação pública --------------------- */

const QuoteInput = z.object({
  to_zip: z.string().min(8),
  items: z.array(
    z.object({
      product_id: z.string().uuid(),
      variant_id: z.string().uuid().nullable().optional(),
      quantity: z.number().int().positive(),
      // Preço unitário efetivamente pago pelo cliente (após atacado/descontos).
      // Quando informado, o seguro do Melhor Envio será exatamente igual ao
      // valor da compra sem o frete. Caso ausente, usamos o preço do catálogo.
      unit_price: z.number().nonnegative().optional(),
    }),
  ).min(1),
});


export type ShippingOption = {
  id: number;
  name: string;
  company: string;
  company_picture: string | null;
  price: number;
  delivery_time: number | null;
  delivery_range: { min: number | null; max: number | null } | null;
  error: string | null;
  /** Preço da opção mais barata da mesma cotação: base do frete grátis. */
  cheapest_price?: number | null;
};

export const calculateShipping = createServerFn({ method: "POST" })
  .validator((i: z.infer<typeof QuoteInput>) => QuoteInput.parse(i))
  .handler(async ({ data }): Promise<{ options: ShippingOption[] }> => {
    const { quoteShipping } = await import("@/lib/store/shipping-quote.server");
    return { options: await quoteShipping(data) };
  });

/* --------------------- Melhor Envio: operações admin --------------------- */

async function meFetch(path: string, init: RequestInit = {}, env = "production") {
  const token = process.env.MELHOR_ENVIO_TOKEN;
  const userAgent = process.env.MELHOR_ENVIO_USER_AGENT ?? "AMT Fight Wear (contato@amtfightwear.com.br)";
  if (!token) throw new Error("MELHOR_ENVIO_TOKEN não configurado");
  const url = `${baseUrl(env)}${path}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": userAgent,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  if (!res.ok) {
    const msg = typeof json === "object" && json && "message" in json ? String((json as { message?: unknown }).message) : text.slice(0, 400);
    throw new Error(`Melhor Envio [${res.status}]: ${msg}`);
  }
  return json;
}

async function loadMeEnv() {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin.from("store_shipping_settings").select("env").eq("singleton", true).maybeSingle();
  return String(data?.env ?? "production");
}

export const adminMelhorEnvioBalance = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertSaasOwner } = await import("@/lib/auth/is-saas-owner");
    await assertSaasOwner(context);
    const env = await loadMeEnv();
    const [me, balance] = (await Promise.all([meFetch("/me", { method: "GET" }, env), meFetch("/me/balance", { method: "GET" }, env)])) as [
      { id?: number; name?: string; email?: string; firstname?: string; lastname?: string } | null,
      { balance?: number } | null,
    ];
    return {
      name: me?.name ?? [me?.firstname, me?.lastname].filter(Boolean).join(" ") ?? null,
      email: me?.email ?? null,
      balance: Number(balance?.balance ?? 0),
    };
  });

const OrderIdInput = z.object({ order_id: z.string().uuid() });

/**
 * Cota o envio para um pedido existente usando o CEP salvo em shipping_address.
 */
export const adminMelhorEnvioQuoteOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: z.infer<typeof OrderIdInput>) => OrderIdInput.parse(i))
  .handler(async ({ data, context }) => {
    const { assertSaasOwner } = await import("@/lib/auth/is-saas-owner");
    await assertSaasOwner(context);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const env = await loadMeEnv();
    const { data: order } = await supabaseAdmin.from("store_orders").select("*").eq("id", data.order_id).maybeSingle();
    if (!order) throw new Error("Pedido não encontrado");
    const { data: settings } = await supabaseAdmin.from("store_shipping_settings").select("*").eq("singleton", true).maybeSingle();
    if (!settings) throw new Error("Configuração de envio ausente");

    const { data: items } = await supabaseAdmin.from("store_order_items").select("*").eq("order_id", data.order_id);
    if (!items || items.length === 0) throw new Error("Pedido sem itens");

    const productIds = Array.from(new Set(items.map((i) => i.product_id).filter((x): x is string => !!x)));
    const productMap = new Map<string, { price: number | null; weight_grams: number | null; length_cm: number | null; width_cm: number | null; height_cm: number | null }>();
    if (productIds.length > 0) {
      const { data: products } = await supabaseAdmin.from("products").select("id, price, weight_grams, length_cm, width_cm, height_cm").in("id", productIds);
      for (const p of products ?? [])
        productMap.set(p.id, {
          price: p.price ? Number(p.price) : null,
          weight_grams: p.weight_grams ?? null,
          length_cm: p.length_cm != null ? Number(p.length_cm) : null,
          width_cm: p.width_cm != null ? Number(p.width_cm) : null,
          height_cm: p.height_cm != null ? Number(p.height_cm) : null,
        });
    }

    const shipping = order.shipping_address as Record<string, unknown>;
    const toZip = onlyDigits(String(shipping.zip ?? shipping.postal_code ?? shipping.cep ?? ""));
    if (!toZip) throw new Error("Pedido sem CEP de destino");

    const meProducts = items.map((it, idx) => {
      const prod = it.product_id ? productMap.get(it.product_id) : null;
      const weightKg = prod?.weight_grams ? Number(prod.weight_grams) / 1000 : Number(settings.default_weight_kg);
      const dim = (v: number | null | undefined, fallback: unknown) => (v != null && v > 0 ? v : Number(fallback));
      return {
        id: `${idx}`,
        width: dim(prod?.width_cm, settings.default_width_cm),
        height: dim(prod?.height_cm, settings.default_height_cm),
        length: dim(prod?.length_cm, settings.default_length_cm),
        weight: weightKg > 0 ? weightKg : Number(settings.default_weight_kg),
        insurance_value: Number(it.unit_price) * it.quantity,
        quantity: it.quantity,
      };
    });

    const { resolveShipmentVolumes } = await import("./shipping-preflight");
    const savedVolumes = order.shipping_volumes == null ? null : resolveShipmentVolumes(order.shipping_volumes, []);
    const raw = (await meFetch(
      "/me/shipment/calculate",
      {
        method: "POST",
        body: JSON.stringify({
          from: { postal_code: onlyDigits(String(settings.origin_zip)) },
          to: { postal_code: toZip },
          ...(savedVolumes ? { volumes: savedVolumes, options: { insurance_value: Number(items.reduce((sum, item) => sum + Number(item.unit_price) * item.quantity, 0).toFixed(2)), receipt: false, own_hand: false } } : { products: meProducts }),
        }),
      },
      env,
    )) as Array<{
      id: number;
      name: string;
      price?: string | number;
      custom_price?: string | number;
      delivery_time?: number;
      company?: { name?: string; picture?: string };
      error?: string;
    }>;

    return raw.map((r) => ({
      id: r.id,
      name: r.name,
      company: r.company?.name ?? "",
      picture: r.company?.picture ?? null,
      price: r.error ? 0 : Number(r.custom_price ?? r.price ?? 0),
      delivery_time: r.delivery_time ?? null,
      error: r.error ?? null,
    }));
  });

const AddToCartInput = z.object({
  order_id: z.string().uuid(),
  service_id: z.number().int().positive(),
  service_name: z.string().optional(),
  agency_id: z.number().int().positive().optional(),
});

/**
 * Adiciona o pedido ao carrinho do Melhor Envio (POST /me/cart).
 * Retorna o cart_id, salvo no pedido para permitir checkout/geração de etiqueta.
 */
export const adminMelhorEnvioAddToCart = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: z.infer<typeof AddToCartInput>) => AddToCartInput.parse(i))
  .handler(async ({ data, context }) => {
    const { assertSaasOwner } = await import("@/lib/auth/is-saas-owner");
    await assertSaasOwner(context);
    const { loadShippingOrders, addShippingToCart } = await import("./shipping-admin.server");
    const [order] = await loadShippingOrders([data.order_id]);
    if (!order) throw new Error("Pedido não encontrado.");
    return addShippingToCart(order, data);
  });

const CartIdsInput = z.object({ order_ids: z.array(z.string().uuid()).min(1) });

/**
 * Faz checkout dos itens no carrinho do Melhor Envio (paga com saldo da conta).
 */
export const adminMelhorEnvioCheckout = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: z.infer<typeof CartIdsInput>) => CartIdsInput.parse(i))
  .handler(async ({ data, context }) => {
    const { assertSaasOwner } = await import("@/lib/auth/is-saas-owner");
    await assertSaasOwner(context);
    const { loadShippingOrders, checkoutShipping } = await import("./shipping-admin.server");
    for (const order of await loadShippingOrders(data.order_ids)) await checkoutShipping(order);
    return { ok: true };
  });

/**
 * Gera as etiquetas (imprimir).
 */
export const adminMelhorEnvioGenerate = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: z.infer<typeof CartIdsInput>) => CartIdsInput.parse(i))
  .handler(async ({ data, context }) => {
    const { assertSaasOwner } = await import("@/lib/auth/is-saas-owner");
    await assertSaasOwner(context);
    const { loadShippingOrders, printShipping } = await import("./shipping-admin.server");
    return { url: await printShipping(await loadShippingOrders(data.order_ids)) };
  });

/**
 * Consulta o rastreio dos pedidos no Melhor Envio e atualiza a base local.
 */
export const adminMelhorEnvioSyncTracking = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: z.infer<typeof CartIdsInput>) => CartIdsInput.parse(i))
  .handler(async ({ data, context }) => {
    const { assertSaasOwner } = await import("@/lib/auth/is-saas-owner");
    await assertSaasOwner(context);
    const { loadShippingOrders, loadShippingSettings, findShipment, forgetMissingCart, saveShippingOrder, meRequest, releaseShipping } = await import("./shipping-admin.server");
    const { z } = await import("zod");
    const settings = await loadShippingSettings();
    let updated = 0;
    for (const order of await loadShippingOrders(data.order_ids)) {
      if (!order.melhor_envio_cart_id && !order.melhor_envio_order_id) continue;
      const current = await findShipment(order, order.melhor_envio_env || settings.env);
      if (!current) {
        // Carrinho expirado sem pagamento: libera o pedido. Envio pago que sumiu fica como está.
        if (await forgetMissingCart(order)) updated += 1;
        continue;
      }
      const tracking = z.record(z.string(), z.object({ tracking: z.string().nullish(), melhorenvio_tracking: z.string().nullish() })).parse(await meRequest("/me/shipment/tracking", order.melhor_envio_env || settings.env, { orders: [current.id] }));
      const row = tracking[current.id];
      const code = row?.tracking || row?.melhorenvio_tracking;
      await saveShippingOrder(order.id, { melhor_envio_status: current.status, melhor_envio_order_id: current.id, melhor_envio_synced_at: new Date().toISOString(), ...(code ? { shipping_tracking: code } : {}), ...(current.status === "posted" ? { status: "shipped" } : {}), ...(current.status === "delivered" ? { status: "delivered" } : {}) });
      if (order.melhor_envio_operation_id && ["paid", "released", "generated", "posted", "delivered"].includes(current.status)) await releaseShipping(order.id, order.melhor_envio_operation_id);
      const { notifyShipmentUpdate } = await import("./whatsapp.server");
      await notifyShipmentUpdate(order.id);
      updated += 1;
    }
    return { updated };
  });

/** Saldo da carteira e valor da etiqueta no carrinho, para decidir se dá para comprar. */
export const adminMelhorEnvioPurchaseInfo = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: z.infer<typeof OrderIdInput>) => OrderIdInput.parse(i))
  .handler(async ({ data }) => {
    const { loadShippingOrders, loadShippingSettings, findShipment, forgetMissingCart, meRequest } = await import("./shipping-admin.server");
    const [[order], settings] = await Promise.all([loadShippingOrders([data.order_id]), loadShippingSettings()]);
    if (!order) throw new Error("Pedido não encontrado.");
    const env = order.melhor_envio_env || settings.env;
    const hasShipment = Boolean(order.melhor_envio_cart_id || order.melhor_envio_order_id);
    // Saldo e envio em paralelo: cada consulta ao Melhor Envio pode levar segundos.
    const [balanceRaw, current] = await Promise.all([meRequest("/me/balance", env), hasShipment ? findShipment(order, env) : Promise.resolve(null)]);
    const balance = z.object({ balance: z.coerce.number() }).parse(balanceRaw);
    // Item do carrinho que expirou (ou foi apagado no Melhor Envio) sem ser pago: libera o pedido para escolher o frete de novo.
    const expired = hasShipment && !current ? await forgetMissingCart(order) : false;
    return { balance: balance.balance, price: current?.price ?? null, status: current?.status ?? null, expired };
  });

const AddBalanceInput = z.object({ value: z.number().min(1).max(10000) });

/** Procura no retorno do Melhor Envio o Pix copia-e-cola, a imagem do QR e o link de pagamento. */
function readBalancePayment(raw: unknown) {
  let pix: string | null = null;
  let image: string | null = null;
  let link: string | null = null;
  const walk = (v: unknown, key = "", depth = 0) => {
    if (depth > 5 || v == null) return;
    if (typeof v === "string") {
      const s = v.trim();
      if (!pix && s.startsWith("000201")) pix = s;
      else if (!image && (s.startsWith("data:image/") || (/qr/i.test(key) && /^[A-Za-z0-9+/=]{200,}$/.test(s)))) image = s.startsWith("data:") ? s : `data:image/png;base64,${s}`;
      else if (!link && /^https:\/\//.test(s)) link = s;
      return;
    }
    if (Array.isArray(v)) v.forEach((x) => walk(x, key, depth + 1));
    else if (typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, k, depth + 1);
  };
  walk(raw);
  const message = z.object({ message: z.string() }).safeParse(raw);
  return { pix_code: pix as string | null, qr_image: image as string | null, link: link as string | null, message: message.success ? message.data.message : null };
}

/** Gera um Pix para adicionar saldo à carteira do Melhor Envio (paga as etiquetas). */
export const adminMelhorEnvioAddBalance = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: z.infer<typeof AddBalanceInput>) => AddBalanceInput.parse(i))
  .handler(async ({ data }) => {
    const { loadShippingSettings, meRequest } = await import("./shipping-admin.server");
    const settings = await loadShippingSettings();
    const site = (process.env.SITE_URL || "https://amtfightwear.com.br").replace(/\/+$/, "");
    const raw = await meRequest("/me/balance", settings.env, {
      gateway: "yapay-transparente",
      slug: "pix",
      value: data.value.toFixed(2),
      redirect_url: `${site}/admin/pedidos`,
    });
    const payment = readBalancePayment(raw);
    if (!payment.pix_code && !payment.qr_image && !payment.link) {
      console.warn("[melhor-envio] saldo: retorno sem Pix", JSON.stringify(raw).slice(0, 800));
      throw new Error(payment.message || "O Melhor Envio não retornou o Pix. Adicione o saldo pelo painel do Melhor Envio.");
    }
    return payment;
  });

export const adminMelhorEnvioSenderOptions = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { assertSaasOwner } = await import("@/lib/auth/is-saas-owner");
    await assertSaasOwner(context);
    const { senderOptions } = await import("./shipping-admin.server");
    return senderOptions();
  });

export const adminMelhorEnvioPrepare = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((input: unknown) => z.object({ order_id: z.string().uuid(), service_id: z.number().int().positive() }).parse(input))
  .handler(async ({ data, context }) => {
    const { assertSaasOwner } = await import("@/lib/auth/is-saas-owner");
    await assertSaasOwner(context);
    const { loadShippingOrders, prepareShipping } = await import("./shipping-admin.server");
    const [order] = await loadShippingOrders([data.order_id]);
    if (!order) throw new Error("Pedido não encontrado.");
    return prepareShipping(order, data.service_id);
  });

export const adminMelhorEnvioSaveRecipient = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(async (input: unknown) => {
    const { RecipientSchema } = await import("./shipping-preflight");
    return z.object({ order_id: z.string().uuid(), recipient: RecipientSchema }).parse(input);
  })
  .handler(async ({ data, context }) => {
    const { assertSaasOwner } = await import("@/lib/auth/is-saas-owner");
    await assertSaasOwner(context);
    const { loadShippingOrders, saveShippingOrder } = await import("./shipping-admin.server");
    const { recipientIssues } = await import("./shipping-preflight");
    const issues = recipientIssues(data.recipient);
    if (issues.length) throw new Error(`Corrija os campos: ${issues.join(", ")}.`);
    const [order] = await loadShippingOrders([data.order_id]);
    if (!order) throw new Error("Pedido não encontrado.");
    if (order.melhor_envio_cart_id || order.melhor_envio_order_id || order.melhor_envio_operation_id) throw new Error("Não é possível alterar o destinatário após iniciar a contratação.");
    const { recipient: r } = data;
    const previous = z.record(z.string(), z.unknown()).safeParse(order.shipping_address);
    const address = { ...(previous.success ? previous.data : {}), street: r.address, number: r.number, complement: r.complement, neighborhood: r.district, city: r.city, zip: r.postal_code.replace(/\D/g, ""), state: r.state_abbr };
    const contact = { customer_email: r.email, customer_phone: r.phone.replace(/\D/g, ""), customer_document: r.document.replace(/\D/g, "") };
    await saveShippingOrder(order.id, { customer_name: r.name, ...contact, shipping_address: address });
    // Pedido de orçamento: o orçamento é a fonte (NF-e e sincronização do pedido). Grava lá também, senão a
    // próxima mudança de status do orçamento desfaz a correção.
    const { quoteIdOfOrder, shippingDb } = await import("./shipping-admin.server");
    const quoteId = quoteIdOfOrder(order);
    if (quoteId) {
      const db = await shippingDb();
      const { error } = await db.from("store_quotes").update({ ...contact, customer_address: address }).eq("id", quoteId);
      if (error) throw new Error("Destinatário salvo no pedido, mas não no orçamento de origem. Tente salvar de novo.");
    }
    return { ok: true };
  });

export const adminMelhorEnvioSaveVolumes = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator(async (input: unknown) => {
    const { ShipmentVolumesSchema } = await import("./shipping-preflight");
    return z.object({ order_id: z.string().uuid(), volumes: ShipmentVolumesSchema }).parse(input);
  })
  .handler(async ({ data, context }) => {
    const { assertSaasOwner } = await import("@/lib/auth/is-saas-owner");
    await assertSaasOwner(context);
    const { loadShippingOrders, saveShippingVolumes } = await import("./shipping-admin.server");
    const [order] = await loadShippingOrders([data.order_id]);
    if (!order) throw new Error("Pedido não encontrado.");
    await saveShippingVolumes(order, data.volumes);
    return { ok: true };
  });

/**
 * Situação do envio de um pedido, igual para a lista de pedidos e o detalhe: frete escolhido (loja) ou cobrado
 * (orçamento), etapa no Melhor Envio, etiqueta, rastreio e NF-e que acompanha o envio.
 */
export const adminOrderShippingState = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: z.infer<typeof OrderIdInput>) => OrderIdInput.parse(i))
  .handler(async ({ data }) => {
    const { loadShippingOrders, authorizedNfe, quoteIdOfOrder } = await import("./shipping-admin.server");
    const [order] = await loadShippingOrders([data.order_id]);
    if (!order) throw new Error("Pedido não encontrado.");
    const meta = z.object({ quote_number: z.string().nullish() }).passthrough().safeParse(order.metadata);
    const quoteId = quoteIdOfOrder(order);
    return {
      id: order.id,
      order_number: order.order_number,
      status: order.status,
      origin: quoteId ? ("quote" as const) : ("store" as const),
      quote_number: meta.success ? (meta.data.quote_number ?? null) : null,
      /** Serviço que o cliente escolheu no checkout da loja (orçamentos não têm). */
      chosen: order.melhor_envio_service_id
        ? { id: order.melhor_envio_service_id, name: order.shipping_method || order.melhor_envio_service_name || `Serviço #${order.melhor_envio_service_id}` }
        : null,
      charged_shipping: Number(order.shipping_cost ?? 0),
      service_name: order.melhor_envio_service_name,
      me_status: order.melhor_envio_status,
      cart_id: order.melhor_envio_cart_id,
      shipment_id: order.melhor_envio_order_id,
      label_url: order.melhor_envio_label_url,
      synced_at: order.melhor_envio_synced_at,
      tracking: order.shipping_tracking,
      nfe: await authorizedNfe(order).catch(() => null),
    };
  });

/** Tira o envio do carrinho do Melhor Envio (antes de pagar), para escolher outro frete. */
export const adminMelhorEnvioRemoveFromCart = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: z.infer<typeof OrderIdInput>) => OrderIdInput.parse(i))
  .handler(async ({ data }) => {
    const { loadShippingOrders, removeShippingFromCart } = await import("./shipping-admin.server");
    const [order] = await loadShippingOrders([data.order_id]);
    if (!order) throw new Error("Pedido não encontrado.");
    await removeShippingFromCart(order);
    return { ok: true };
  });


/**
 * Fila de envios (/admin/envios): pedidos pagos e o que falta para cada um chegar ao cliente. Para os que estão
 * no carrinho, traz o valor da etiqueta no Melhor Envio; item que expirou lá sem pagamento volta para "Contratar".
 */
export const adminShippingQueue = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async () => {
    const { shippingDb, loadShippingSettings, findShipment, forgetMissingCart, quoteIdOfOrder } = await import("./shipping-admin.server");
    const { shippingStage } = await import("./shipping-flow");
    const { normalizeRecipient } = await import("./shipping-preflight");
    const db = await shippingDb();
    const [{ data, error }, settings] = await Promise.all([
      db.from("store_orders").select("*").is("archived_at", null).in("status", ["paid", "preparing", "processing", "ready_to_ship", "shipped"]).order("created_at", { ascending: true }).limit(300),
      loadShippingSettings(),
    ]);
    if (error) throw new Error(error.message);
    const rows = (data ?? []).map((order) => ({ order, stage: shippingStage(order) })).filter((r) => r.stage !== null);
    // Valor de cada etiqueta no carrinho (uma consulta por envio, em paralelo).
    const prices = new Map<string, { price: number | null; error?: string }>();
    await Promise.all(
      rows.filter((r) => r.stage === "cart").slice(0, 30).map(async ({ order }) => {
        try {
          const current = await findShipment(order, order.melhor_envio_env || settings.env);
          if (!current && (await forgetMissingCart(order))) {
            Object.assign(order, { melhor_envio_cart_id: null, melhor_envio_order_id: null, melhor_envio_status: null, melhor_envio_label_url: null });
            return;
          }
          prices.set(order.id, { price: current?.price ?? null });
        } catch (e) {
          prices.set(order.id, { price: null, error: e instanceof Error ? e.message : "Não foi possível consultar." });
        }
      }),
    );
    return rows.map(({ order }) => {
      const recipient = normalizeRecipient(order);
      const meta = z.object({ quote_number: z.string().nullish() }).passthrough().safeParse(order.metadata);
      return {
        id: order.id,
        order_number: order.order_number,
        customer_name: order.customer_name,
        city: [recipient.city, recipient.state_abbr].filter(Boolean).join("/"),
        status: order.status,
        stage: shippingStage(order)!,
        created_at: order.created_at,
        origin: quoteIdOfOrder(order) ? ("quote" as const) : ("store" as const),
        quote_number: meta.success ? (meta.data.quote_number ?? null) : null,
        service_name: order.melhor_envio_service_name || order.shipping_method || null,
        charged_shipping: Number(order.shipping_cost ?? 0),
        me_status: order.melhor_envio_status,
        label_price: prices.get(order.id)?.price ?? null,
        label_error: prices.get(order.id)?.error ?? null,
        label_url: order.melhor_envio_label_url,
        tracking: order.shipping_tracking,
        has_me_shipment: Boolean(order.melhor_envio_cart_id || order.melhor_envio_order_id),
      };
    }).filter((r) => r.stage !== null);
  });

export type ShippingQueueRow = Awaited<ReturnType<typeof adminShippingQueue>>[number];


/**
 * Compra automática da etiqueta, chamada logo depois que o pedido é marcado "Pronto para envio" (no pedido, na
 * lista ou na fila de envios). Registra o resultado no histórico do pedido e avisa no app do admin quando a
 * etiqueta não foi comprada.
 */
export const adminAutoShipOrder = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: z.infer<typeof OrderIdInput>) => OrderIdInput.parse(i))
  .handler(async ({ data, context }) => {
    const { loadShippingOrders, autoShipReadyOrder } = await import("./shipping-admin.server");
    const [order] = await loadShippingOrders([data.order_id]);
    if (!order) throw new Error("Pedido não encontrado.");
    if (order.status !== "ready_to_ship") return { outcome: "skipped" as const, message: "O pedido não está Pronto para envio." };
    let result: import("./shipping-admin.server").AutoShipResult;
    try {
      result = await autoShipReadyOrder(order.id);
    } catch (e) {
      result = { outcome: "needs_choice", message: `Etiqueta não comprada: ${e instanceof Error ? e.message : "erro no Melhor Envio"}` };
    }
    try {
      const { logOrderEvent } = await import("@/lib/store/order-events.server");
      await logOrderEvent({
        order_id: order.id,
        event: "auto_shipping",
        message: result.message,
        metadata: { outcome: result.outcome },
        actor_user_id: context.userId,
        actor_email: (context.claims?.email as string | undefined) ?? null,
      });
    } catch (err) {
      console.error("[order-events] auto_shipping log failed", err);
    }
    if (result.outcome === "needs_choice" || result.outcome === "in_cart") {
      try {
        const { sendPushToAmtAdmins } = await import("@/lib/push/admin-push.server");
        await sendPushToAmtAdmins(
          { title: `Etiqueta não comprada — ${order.order_number}`, body: result.message, url: "/admin/envios", tag: `auto-ship-${order.id}` },
          "store_order.shipping",
        );
      } catch (err) {
        console.warn("[envio] push da compra automática falhou", err);
      }
    }
    return result;
  });
