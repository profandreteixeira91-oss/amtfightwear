import { createServerFn } from "@tanstack/react-start";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { normalizeEmbroideryName, requiresEmbroideryName } from "@/lib/store/personalization";
import { formatMoney, freeShippingDiscountFor, pixDiscountFor } from "@/lib/store/pricing";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import type { Database } from "@/integrations/supabase/types";

import { requireStoreOwner } from "@/lib/auth/owner-middleware";
import { isSaasOwner } from "@/lib/auth/is-saas-owner";
function publicClient() {
  const key = process.env.SUPABASE_PUBLISHABLE_KEY!;
  const url = process.env.SUPABASE_URL!;
  return createClient<Database>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: (input, init) => {
        const h = new Headers(init?.headers);
        if (key.startsWith("sb_") && h.get("Authorization") === `Bearer ${key}`) {
          h.delete("Authorization");
        }
        h.set("apikey", key);
        return fetch(input, { ...init, headers: h });
      },
    },
  });
}

// ============ PUBLIC READS ============

// ---------- Wholesale settings (shared by storefront and admin) ----------

type WholesaleSettings = {
  enabled: boolean;
  default_discount_percent: number;
  min_qty_per_subcategory: number;
  conditions: string;
};

const WHOLESALE_SETTINGS_DEFAULT: WholesaleSettings = {
  enabled: true,
  default_discount_percent: 25,
  min_qty_per_subcategory: 10,
  conditions: "Mínimo de 10 unidades por subcategoria. Etiqueta personalizada grátis. Prazo de produção de até 10 dias úteis. Frete calculado no checkout.",
};

function normalizeWholesaleSettings(raw: unknown): WholesaleSettings {
  const v = (raw ?? {}) as Partial<WholesaleSettings>;
  return {
    enabled: typeof v.enabled === "boolean" ? v.enabled : WHOLESALE_SETTINGS_DEFAULT.enabled,
    default_discount_percent: Number(v.default_discount_percent ?? WHOLESALE_SETTINGS_DEFAULT.default_discount_percent),
    min_qty_per_subcategory: Math.max(1, Math.floor(Number(v.min_qty_per_subcategory ?? WHOLESALE_SETTINGS_DEFAULT.min_qty_per_subcategory))),
    conditions: String(v.conditions ?? WHOLESALE_SETTINGS_DEFAULT.conditions),
  };
}

async function readWholesaleSettings(sb: ReturnType<typeof publicClient>): Promise<WholesaleSettings> {
  const { data } = await sb.from("app_settings").select("value").eq("key", "wholesale_settings").maybeSingle();
  return normalizeWholesaleSettings(data?.value);
}

export const getWholesaleSettings = createServerFn({ method: "GET" }).handler(async () => {
  return readWholesaleSettings(publicClient());
});

export const adminSaveWholesaleSettings = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z.object({
      enabled: z.boolean(),
      default_discount_percent: z.number().min(0).max(90),
      min_qty_per_subcategory: z.number().int().min(1).max(1000),
      conditions: z.string().max(2000),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("app_settings")
      .upsert({ key: "wholesale_settings", value: data as never, updated_by: context.userId }, { onConflict: "key" });
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const adminBulkSetWholesaleEnabled = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ enabled: z.boolean() }).parse(i))
  .handler(async ({ data, context }) => {
    const { error, count } = await context.supabase
      .from("products")
      .update({ wholesale_enabled: data.enabled }, { count: "exact" })
      .neq("wholesale_enabled", data.enabled);
    if (error) throw new Error(error.message);
    return { ok: true, updated: count ?? 0 };
  });

// ---------- Wholesale catalog (public) ----------

export const listWholesaleCatalog = createServerFn({ method: "GET" }).handler(async () => {
  const sb = publicClient();
  const settings = await readWholesaleSettings(sb);
  // Fetch variants in pages to bypass the PostgREST 1000-row default cap.
  const PAGE = 1000;
  const fetchAllVariants = async (productIds: string[]) => {
    const out: Array<{ id: string; product_id: string; size: string | null; color: string | null; option_label: string | null; sku: string | null; price: number | null; sort_order: number; active: boolean }> = [];
    if (productIds.length === 0) return out;
    let from = 0;
    let keepGoing = true;
    while (keepGoing) {
      const res = await sb.from("store_product_variants")
        .select("id, product_id, size, color, option_label, sku, price, sort_order, active")
        .eq("active", true)
        .in("product_id", productIds)
        .order("product_id")
        .order("sort_order")
        .range(from, from + PAGE - 1);
      if (res.error) throw res.error;
      const rows = res.data ?? [];
      out.push(...rows);
      keepGoing = rows.length === PAGE;
      from += PAGE;
    }
    return out;
  };
  const [cats, prodsRes] = await Promise.all([
    sb.from("store_categories").select("id, slug, name, parent_id").eq("active", true).order("sort_order"),
    sb.from("products")
      .select("id, name, slug, price, compare_at_price, image_url, category_id, stock, status, short_description, wholesale_discount_percent")
      .order("name"),
  ]);
  const prods = (prodsRes.data as any[]) ?? [];
  const variants = await fetchAllVariants(prods.map((p: any) => p.id));
  return { categories: cats.data ?? [], products: prods, variants, settings };
});



const WholesaleItemSchema = z.object({
  product_id: z.string().uuid(),
  variant_id: z.string().uuid().optional().nullable(),
  quantity: z.number().int().min(1),
});

export const createWholesaleOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: unknown) =>
    z.object({
      customer_email: z.string().email(),
      customer_name: z.string().min(2),
      customer_phone: z.string().optional().nullable(),
      customer_document: z.string().optional().nullable(),
      shipping_address: AddressSchema,
      items: z.array(WholesaleItemSchema).min(1),
      label_logo: z.object({ data_url: z.string(), filename: z.string() }).optional().nullable(),
      notes: z.string().optional().nullable(),
      user_id: z.string().uuid().optional().nullable(),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");


    // Read admin-controlled wholesale settings.
    // Read admin-controlled wholesale settings.
    const { data: settingsRow } = await supabaseAdmin
      .from("app_settings")
      .select("value")
      .eq("key", "wholesale_settings")
      .maybeSingle();
    const settings = normalizeWholesaleSettings(settingsRow?.value);
    if (!settings.enabled) throw new Error("Vendas no atacado estão desativadas no momento.");
    const MIN_QTY = settings.min_qty_per_subcategory;
    const DEFAULT_PCT = settings.default_discount_percent;

    const productIds = [...new Set(data.items.map((i) => i.product_id))];
    const variantIds = [...new Set(data.items.map((i) => i.variant_id).filter((v): v is string => !!v))];
    const [{ data: products }, { data: variants }] = await Promise.all([
      supabaseAdmin
        .from("products")
        .select("id, name, price, image_url, category_id, wholesale_enabled, wholesale_discount_percent")
        .in("id", productIds),
      variantIds.length
        ? supabaseAdmin.from("store_product_variants").select("id, product_id, size, color, option_label, sku, price").in("id", variantIds)
        : Promise.resolve({ data: [] as Array<{ id: string; product_id: string; size: string | null; color: string | null; option_label: string | null; sku: string | null; price: number | null }> }),
    ]);
    if (!products || products.length !== productIds.length) {
      throw new Error("Um ou mais produtos não foram encontrados");
    }
    const disabled = (products as any[]).filter((p) => !p.wholesale_enabled);
    if (disabled.length > 0) {
      throw new Error(`Produtos fora do atacado no pedido: ${disabled.map((p) => p.name).join(", ")}`);
    }

    // Group quantities by leaf category (subcategoria)
    const qtyByCategory = new Map<string, number>();
    for (const it of data.items) {
      const p =  (products as any[]).find((pp: any) => pp.id === it.product_id)!;
      const cat = p.category_id ?? "__no_category__";
      qtyByCategory.set(cat, (qtyByCategory.get(cat) ?? 0) + it.quantity);
    }
    // Validate min qty per subcategory (from settings)
    const violations: string[] = [];
    for (const [cat, qty] of qtyByCategory) {
      if (qty < MIN_QTY) violations.push(`${cat}:${qty}`);
    }
    if (violations.length > 0) {
      throw new Error(
        `Atacado exige no mínimo ${MIN_QTY} unidades por subcategoria. Categorias abaixo do mínimo: ${violations.join(", ")}`,
      );
    }

    let subtotalOriginal = 0;
    let subtotal = 0;
    const orderItems: Array<Record<string, unknown>> = [];
    for (const it of data.items) {
      const p =  (products as any[]).find((pp: any) => pp.id === it.product_id)!;
      const v = it.variant_id ?  (variants as any[]).find((vv: any) => vv.id === it.variant_id) ?? null : null;
      const originalPrice = Number(v?.price ?? p.price);
      const productPct = p.wholesale_discount_percent != null ? Number(p.wholesale_discount_percent) : DEFAULT_PCT;
      const pct = Math.max(0, Math.min(90, productPct));
      const unit_price = Number((originalPrice * (1 - pct / 100)).toFixed(2));
      const total_price = unit_price * it.quantity;
      subtotal += total_price;
      subtotalOriginal += originalPrice * it.quantity;
      const sizeLabel = v ? [v.size, v.color, v.option_label].filter(Boolean).join(" / ") : null;
      const tag = `Atacado (${pct}% off · etiqueta personalizada grátis)`;
      orderItems.push({
        product_id: p.id,
        variant_id: v?.id ?? null,
        product_name: p.name,
        variant_label: sizeLabel ? `${sizeLabel} · ${tag}` : tag,
        sku: v?.sku ?? null,
        image_url: p.image_url,
        quantity: it.quantity,
        unit_price,
        total_price,
        custom_config: {
          wholesale: true,
          discount_percent: pct,
          original_unit_price: originalPrice,
          category_id: p.category_id,
          size: v?.size ?? null,
        },
        production_days: 10,
      });
    }


    const discount = Number((subtotalOriginal - subtotal).toFixed(2));
    const total = subtotal;

    const { data: order, error } = await supabaseAdmin
      .from("store_orders")
      .insert({
        user_id: context.userId ?? data.user_id ?? null,
        customer_email: data.customer_email,
        customer_name: data.customer_name,
        customer_phone: data.customer_phone,
        customer_document: data.customer_document,
        shipping_address: data.shipping_address,
        subtotal,
        shipping_cost: 0,
        discount,
        total,
        notes: data.notes,
        status: "pending_payment",
        payment_status: "pending",
        max_production_days: 10,
        metadata: {
          wholesale: true,
          default_discount_percent: DEFAULT_PCT,
          min_qty_per_subcategory: MIN_QTY,
          label_logo: data.label_logo ?? null,
          subtotal_original: subtotalOriginal,
        },
      })
      .select("*")
      .single();
    if (error || !order) throw new Error(error?.message ?? "Erro ao criar pedido");

    // Notificar admins sobre o novo pedido de ATACADO
    try {
      const { sendPushToAmtAdmins } = await import("@/lib/push/admin-push.server");
      await sendPushToAmtAdmins({
        title: "Novo Pedido de Atacado",
        body: `${order.customer_name}: R$ ${order.total.toFixed(2)} (Aguardando pagamento)`,
        url: `/admin/pedidos?id=${order.id}`,
        tag: `order-new-${order.id}`,
      }, "store_order.new");
    } catch (e) {
      console.warn("Falha ao notificar admin sobre novo pedido atacado:", e);
    }

    // Notificar admins sobre o novo pedido de ATACADO
    try {
      const { sendPushToAmtAdmins } = await import("@/lib/push/admin-push.server");
      await sendPushToAmtAdmins({
        title: "Novo Pedido de Atacado",
        body: `${order.customer_name}: R$ ${order.total.toFixed(2)} (Aguardando pagamento)`,
        url: `/admin/pedidos?id=${order.id}`,
        tag: `order-new-${order.id}`,
      }, "store_order.new");
    } catch (e) {
      console.warn("Falha ao notificar admin sobre novo pedido atacado:", e);
    }

    const insertPayload = orderItems.map((oi) => ({ ...oi, order_id: order.id })) as never;
    const { error: itemsErr } = await supabaseAdmin.from("store_order_items").insert(insertPayload);
    if (itemsErr) throw new Error(itemsErr.message);

    return { id: order.id, order_number: order.order_number, total: order.total, discount };
  });


export const listStorefrontHome = createServerFn({ method: "GET" }).handler(async () => {
  const sb = publicClient();

  const { data: allCats } = await sb
    .from("store_categories")
    .select("id, slug, name, parent_id")
    .eq("active", true) as any;
  const cats = (allCats as any[]) ?? [];
  const descendantIds = (rootSlug: string): string[] => {
    const root = cats.find((c) => c.slug === rootSlug);
    if (!root) return [];
    const ids = new Set<string>([root.id]);
    let added = true;
    while (added) {
      added = false;
      for (const c of cats) {
        if (c.parent_id && ids.has(c.parent_id) && !ids.has(c.id)) {
          ids.add(c.id);
          added = true;
        }
      }
    }
    return Array.from(ids);
  };
  const bjjBeltIds = descendantIds("faixas-de-jiu-jitsu");
  const judoBeltIds = descendantIds("faixas-de-judo");
  const kimonoIds = descendantIds("kimonos-de-jiu-jitsu");

  const productSel = "id, name, slug, price, compare_at_price, image_url, category_id, store_product_variants(id, color), store_product_images(url, alt, sort_order)";

  const [categoriesR, featuredR, newestR, bjjBeltsR, judoBeltsR, kimonosR] = await Promise.all([
    sb.from("store_categories").select("id, slug, name, image_url, sort_order").eq("active", true).order("sort_order").limit(12) as any,
    sb.from("products").select(productSel).eq("status", "active").limit(200) as any,
    sb.from("products").select(productSel).eq("status", "active").order("created_at", { ascending: false }).limit(12) as any,
    bjjBeltIds.length
      ? sb.from("products").select(productSel).eq("status", "active").in("category_id", bjjBeltIds).limit(60) as any
      : Promise.resolve({ data: [] as any[] }),
    judoBeltIds.length
      ? sb.from("products").select(productSel).eq("status", "active").in("category_id", judoBeltIds).limit(60) as any
      : Promise.resolve({ data: [] as any[] }),
    kimonoIds.length
      ? sb.from("products").select(productSel).eq("status", "active").in("category_id", kimonoIds).limit(24) as any
      : Promise.resolve({ data: [] as any[] }),
  ]);

  const today = new Date();
  const seed = today.getUTCFullYear() * 10000 + (today.getUTCMonth() + 1) * 100 + today.getUTCDate();
  const shuffle = (arr: any[], s: number): any[] => {
    const out = arr.slice();
    let state = s || 1;
    for (let i = out.length - 1; i > 0; i--) {
      state = (state * 1664525 + 1013904223) >>> 0;
      const j = state % (i + 1);
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  };

  const bjjBeltsDaily = shuffle((bjjBeltsR.data as any[]) ?? [], seed).slice(0, 12);
  const featuredDaily = shuffle((featuredR.data as any[]) ?? [], seed ^ 0x9e3779b1).slice(0, 12);

  return {
    categories: (categoriesR.data as any[]) ?? [],
    featured: featuredDaily,
    newest: (newestR.data as any[]) ?? [],
    bjjBelts: bjjBeltsDaily,
    judoBelts: ((judoBeltsR.data as any[]) ?? []).slice(0, 12),
    kimonos: ((kimonosR.data as any[]) ?? []).slice(0, 12),
  };
});


export const listStoreCategories = createServerFn({ method: "GET" }).handler(async () => {
  const sb = publicClient();
  const { data } = await sb.from("store_categories").select("id, slug, name, image_url, description, sort_order, parent_id").eq("active", true).order("sort_order");
  const cats = data ?? [];
  if (cats.length === 0) return [] as Array<(typeof cats)[number] & { preview_image: string | null; product_count: number }>;

  // Build descendants map so a top-level category can borrow an image from any child product.
  const childrenByParent = new Map<string, string[]>();
  for (const c of cats) {
    if (!c.parent_id) continue;
    const arr = childrenByParent.get(c.parent_id) ?? [];
    arr.push(c.id);
    childrenByParent.set(c.parent_id, arr);
  }
  const collectIds = (rootId: string) => {
    const out: string[] = [];
    const stack = [rootId];
    while (stack.length) {
      const cur = stack.pop()!;
      out.push(cur);
      const kids = childrenByParent.get(cur);
      if (kids) stack.push(...kids);
    }
    return out;
  };

  const ids = cats.map((c) => c.id);
  const { data: prods } = await sb
    .from("products")
    .select("category_id, image_url, featured, created_at")
    .eq("status", "active")
    .in("category_id", ids)
    .order("featured", { ascending: false })
    .order("created_at", { ascending: false });

  const imageByCat = new Map<string, string>();
  const countByCat = new Map<string, number>();
  for (const p of (prods as any[]) ?? []) {
    if (!p.category_id) continue;
    countByCat.set(p.category_id, (countByCat.get(p.category_id) ?? 0) + 1);
    if (p.image_url && !imageByCat.has(p.category_id)) imageByCat.set(p.category_id, p.image_url);
  }

  // Categorias sem nenhum produto ativo (nem nas subcategorias) não aparecem na vitrine.
  return cats
    .map((c) => {
      const subtree = collectIds(c.id);
      let preview: string | null = c.image_url ?? null;
      if (!preview) {
        for (const cid of subtree) {
          const img = imageByCat.get(cid);
          if (img) { preview = img; break; }
        }
      }
      const product_count = subtree.reduce((n, cid) => n + (countByCat.get(cid) ?? 0), 0);
      return { ...c, preview_image: preview, product_count };
    })
    .filter((c) => c.product_count > 0);
});

export const getCategoryWithProducts = createServerFn({ method: "GET" })
  .validator((i: { slug: string }) => z.object({ slug: z.string() }).parse(i))
  .handler(async ({ data }) => {
    const sb = publicClient();
    const { data: category } = await sb.from("store_categories").select("*").eq("slug", data.slug).eq("active", true).maybeSingle() as any;
    if (!category) return { category: null, products: [] };

    // Include products from this category AND all descendant categories,
    // so a root category page shows every product under its subtree.
    const { data: allCats } = await sb
      .from("store_categories")
      .select("id, parent_id")
      .eq("active", true);
    const childrenByParent = new Map<string, string[]>();
    for (const c of allCats ?? []) {
      if (!c.parent_id) continue;
      const arr = childrenByParent.get(c.parent_id) ?? [];
      arr.push(c.id);
      childrenByParent.set(c.parent_id, arr);
    }
    const ids: string[] = [];
    const stack: string[] = [category.id];
    while (stack.length) {
      const cur = stack.pop()!;
      ids.push(cur);
      const kids = childrenByParent.get(cur);
      if (kids) stack.push(...kids);
    }

    const { data: products } = await sb
      .from("products")
      .select("id, name, slug, price, compare_at_price, image_url, short_description, category_id, store_product_variants(id, color), store_product_images(url, alt, sort_order)")
      // .eq("status", "active")
      .in("category_id", ids)
      .order("featured", { ascending: false })
      .order("created_at", { ascending: false });
    return { category, products: products ?? [] };
  });


export const getProductBySlug = createServerFn({ method: "GET" })
  .validator((i: { slug: string }) => z.object({ slug: z.string() }).parse(i))
  .handler(async ({ data }) => {
    const sb = publicClient();
    const { data: product } = await sb.from("products").select("*").eq("slug", data.slug).maybeSingle() as any;
    if (!product) return { product: null, images: [], variants: [], related: [], category: null };
    const [imagesR, variantsR, categoryR] = await Promise.all([
      sb.from("store_product_images").select("*").eq("product_id", product.id).order("sort_order"),
      sb.from("store_product_variants").select("*").eq("product_id", product.id).eq("active", true).order("sort_order"),
      product.category_id
        ? sb.from("store_categories").select("id, slug, name").eq("id", product.category_id).maybeSingle()
        : Promise.resolve({ data: null }),
    ]);
    if (variantsR.error) throw new Error("Não foi possível consultar os tamanhos disponíveis. Tente novamente.");
    const { data: related } = product.category_id
      ? await sb.from("products").select("id, name, slug, price, compare_at_price, image_url").eq("category_id", product.category_id).neq("id", product.id).limit(4)
      : { data: [] };
    return {
      product,
      images: imagesR.data ?? [],
      variants: variantsR.data ?? [],
      related: related ?? [],
      category: categoryR.data,
    };
  });

// ============ CHECKOUT (public but authenticated where possible) ============

const AddressSchema = z.object({
  zip: z.string().min(8).max(9),
  street: z.string().min(2),
  number: z.string().min(1),
  complement: z.string().optional().nullable(),
  neighborhood: z.string().min(1),
  city: z.string().min(1),
  state: z.string().min(2).max(2),
});

const CheckoutItemSchema = z.object({
  type: z.literal("product").optional(),
  product_id: z.string().uuid(),
  variant_id: z.string().uuid().optional().nullable(),
  quantity: z.number().int().min(1),
  /** Nome a ser bordado (obrigatório em produtos "Bordada Personalizada"). */
  personalization: z.string().max(200).optional().nullable(),
});

export const createStoreOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: unknown) =>
    z.object({
      customer_email: z.string().email(),
      customer_name: z.string().min(2),
      customer_phone: z.string().optional().nullable(),
      customer_document: z.string().optional().nullable(),
      shipping_address: AddressSchema,
      items: z.array(CheckoutItemSchema).min(1),
      user_id: z.string().uuid().optional().nullable(),
      notes: z.string().optional().nullable(),
      shipping_cost: z.number().min(0).optional(),
      shipping_method: z.string().optional().nullable(),
      shipping_service_id: z.number().int().positive().optional().nullable(),
      payment_method: z.enum(["PIX", "CREDIT_CARD", "BOLETO"]).optional(),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");


    const productItems = data.items;

    const productIds = [...new Set(productItems.map((i) => i.product_id))];
    const { data: products } = productIds.length
      ? await supabaseAdmin.from("products").select("id, name, price, image_url").in("id", productIds)
      : { data: [] };
    const variantIds = productItems.map((i) => i.variant_id).filter(Boolean) as string[];
    const { data: variants } = variantIds.length
      ? await supabaseAdmin.from("store_product_variants").select("*").in("id", variantIds)
      : { data: [] };

    let subtotal = 0;
    const orderItems: Array<Record<string, unknown>> = [];

    for (const it of productItems) {
      const p =  (products as any[]).find((pp: any) => pp.id === it.product_id);
      if (!p) throw new Error(`Produto ${it.product_id} não encontrado`);
      const v = it.variant_id ?  (variants as any[]).find((vv: any) => vv.id === it.variant_id) : null;
      const embroideryName = normalizeEmbroideryName(it.personalization);
      if (requiresEmbroideryName(p.name) && !embroideryName) {
        throw new Error(`Informe o nome a ser bordado em "${p.name}".`);
      }
      const unit_price = Number(v?.price ?? p.price);
      const total_price = unit_price * it.quantity;
      subtotal += total_price;
      orderItems.push({
        product_id: p.id,
        variant_id: v?.id ?? null,
        product_name: p.name,
        variant_label: v ? [v.size, v.color].filter(Boolean).join(" / ") || v.option_label : null,
        sku: v?.sku ?? null,
        image_url: p.image_url,
        quantity: it.quantity,
        unit_price,
        total_price,
        ...(embroideryName ? { custom_config: { embroidery_name: embroideryName } } : {}),
      });
    }

    if (orderItems.length === 0) throw new Error("Nenhum item válido");

    // O frete é cotado de novo aqui: o preço que vem do navegador não vale.
    if (!data.shipping_service_id) throw new Error("Escolha o frete novamente para concluir o pedido.");
    const { quoteShipping } = await import("@/lib/store/shipping-quote.server");
    const quote = await quoteShipping({
      to_zip: data.shipping_address.zip,
      items: orderItems.map((oi) => ({
        product_id: String(oi.product_id),
        variant_id: (oi.variant_id as string | null) ?? null,
        quantity: Number(oi.quantity),
        unit_price: Number(oi.unit_price),
      })),
    });
    const option = quote.find((o) => o.id === data.shipping_service_id && !o.error && o.price > 0);
    if (!option) throw new Error("A opção de frete escolhida não está mais disponível. Calcule o frete novamente.");
    // Frete subiu desde a cotação do cliente: não cobra mais do que ele viu sem avisar.
    if (data.shipping_cost != null && option.price > data.shipping_cost + 1) {
      throw new Error(`O frete foi atualizado para ${formatMoney(option.price)}. Calcule o frete novamente.`);
    }
    const shipping_cost = option.price;
    const shipping_method = `${option.company} ${option.name}`.trim();
    const shipping_discount = freeShippingDiscountFor(subtotal, option.price, option.cheapest_price);
    // Varejo: desconto do Pix (regra do admin, `store_payment_rules`), aplicado sobre os produtos (não sobre o frete).
    const { readStorePaymentRules } = await import("@/lib/store/payment-rules.functions");
    const pix_discount = data.payment_method === "PIX" ? pixDiscountFor(subtotal, await readStorePaymentRules()) : 0;
    const total =
      Math.round((subtotal - pix_discount + shipping_cost - shipping_discount) * 100) / 100;

    const { data: order, error } = await supabaseAdmin
      .from("store_orders")
      .insert({
        user_id: context.userId ?? data.user_id ?? null,
        customer_email: data.customer_email,
        customer_name: data.customer_name,
        customer_phone: data.customer_phone,
        customer_document: data.customer_document,
        shipping_address: data.shipping_address,
        shipping_method,
        melhor_envio_service_id: option.id,
        melhor_envio_service_name: shipping_method,
        subtotal,
        shipping_cost,
        discount: shipping_discount + pix_discount,
        total,
        payment_method: data.payment_method ?? null,
        notes: data.notes,
        status: "pending_payment",
        payment_status: "pending",
        // Desconto do Pix tirado do total: se o cliente pagar no cartão, a cobrança e o pedido voltam ao preço cheio.
        ...(pix_discount > 0 ? { metadata: { pix_discount } } : {}),
      })
      .select("*")
      .single();

    if (error || !order) throw new Error(error?.message ?? "Erro ao criar pedido");

    const insertPayload = orderItems.map((oi) => ({ ...oi, order_id: order.id })) as never;
    const { error: itemsErr } = await supabaseAdmin
      .from("store_order_items")
      .insert(insertPayload);
    if (itemsErr) throw new Error(itemsErr.message);

    return { id: order.id, order_number: order.order_number, total: order.total };
  });


/** Só o cliente dono do pedido ou o dono da loja podem ver/cancelar um pedido. */
async function canAccessOrder(order: { user_id: string | null }, context: Parameters<typeof isSaasOwner>[0]) {
  return (!!order.user_id && order.user_id === context.userId) || (await isSaasOwner(context));
}

export const getStoreOrder = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .validator((i: { id: string }) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: order } = await supabaseAdmin.from("store_orders").select("*").eq("id", data.id).maybeSingle();
    if (!order || !(await canAccessOrder(order as { user_id: string | null }, context))) return null;
    const { data: items } = await supabaseAdmin.from("store_order_items").select("*").eq("order_id", order.id);
    return { order, items: items ?? [] };
  });

export const cancelStoreOrder = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: order } = await supabaseAdmin
      .from("store_orders")
      .select("id, status, payment_status, user_id, amtpag_cobranca_id")
      .eq("id", data.id)
      .maybeSingle();
    if (!order || !(await canAccessOrder(order as { user_id: string | null }, context))) {
      throw new Error("Pedido não encontrado.");
    }
    const allowed = ["pending_payment", "pending", "failed"];
    if (!allowed.includes(String(order.status ?? "").toLowerCase())) {
      throw new Error("Este pedido não pode mais ser cancelado.");
    }
    // Cobrança da AMT Pagamentos: se já foi paga, o pedido segue; em aberto, é cancelada junto.
    const cobrancaId = (order as { amtpag_cobranca_id?: string | null }).amtpag_cobranca_id;
    if (cobrancaId) {
      const { closeOrderChargeForCancel } = await import("@/lib/store/amtpag.server");
      let r: "paid" | "closed";
      try {
        r = await closeOrderChargeForCancel(supabaseAdmin, cobrancaId);
      } catch (err) {
        console.error("[loja] cancelar cobrança", (err as Error)?.message ?? err);
        throw new Error("Não foi possível cancelar agora. Tente de novo em instantes.");
      }
      if (r === "paid") throw new Error("O pagamento deste pedido já foi confirmado: ele não pode mais ser cancelado.");
    }
    const { error } = await supabaseAdmin
      .from("store_orders")
      .update({ status: "cancelled", payment_status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    try {
      const { createOrderNotification, notifyEventFromStatus } = await import("@/lib/store/notifications.server");
      const evt = notifyEventFromStatus("cancelled", "cancelled");
      if (evt) await createOrderNotification(data.id, evt);
    } catch (err) {
      console.error("[notifications] cancel order notify failed", err);
    }
    return { ok: true };
  });

// ============ ADMIN ============

const OrderListFilterSchema = z
  .object({
    q: z.string().trim().max(120).optional(),
    statuses: z.array(z.string().max(40)).max(10).optional(),
    /** true = só arquivados; padrão = fila sem os arquivados. */
    archived: z.boolean().optional(),
  })
  .default({});

/** A coluna archived_at ainda não existe (migration 20261103120000 não aplicada). */
const missingArchivedColumn = (error: { message?: string } | null) => !!error?.message?.includes("archived_at");

/**
 * Busca textual em pedidos via filtro `or` do PostgREST. Remove os caracteres
 * com significado na sintaxe do filtro (vírgula, parênteses, curingas, aspas)
 * para o termo do usuário não alterar a consulta.
 */
function orderSearchFilter(q: string | undefined): string | null {
  const term = (q ?? "").replace(/[,()*%"\\:]/g, " ").trim();
  if (!term) return null;
  const like = `%${term}%`;
  return ["order_number", "customer_name", "customer_email", "customer_phone"]
    .map((col) => `${col}.ilike.${like}`)
    .join(",");
}

export const adminListOrders = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => OrderListFilterSchema.parse(i ?? {}))
  .handler(async ({ context, data: filter }) => {
    // Só as colunas da listagem: payment_raw, melhor_envio_data e o QR Pix em base64
    // pesavam centenas de KB a cada atualização automática da tela.
    const COLUMNS =
      "id, order_number, customer_name, customer_email, customer_phone, total, payment_status, payment_method, status, created_at, melhor_envio_service_name, melhor_envio_status, melhor_envio_cart_id, melhor_envio_order_id, melhor_envio_label_url, shipping_tracking, quote_id:metadata->>quote_id, quote_number:metadata->>quote_number" as const;
    const run = (withArchive: boolean) => {
      let query = context.supabase
        .from("store_orders")
        .select((withArchive ? `${COLUMNS}, archived_at` : COLUMNS) as typeof COLUMNS)
        .order("created_at", { ascending: false })
        .limit(200);
      const search = orderSearchFilter(filter.q);
      if (search) query = query.or(search);
      if (filter.statuses?.length) query = query.in("status", filter.statuses);
      if (withArchive) query = filter.archived ? query.not("archived_at", "is", null) : query.is("archived_at", null);
      return query;
    };
    const { data, error } = await run(true);
    if (missingArchivedColumn(error)) return filter.archived ? [] : ((await run(false)).data ?? []);
    return data ?? [];
  });

/** Quantidade de pedidos por status (abas da fila), respeitando a mesma busca da listagem. */
export const adminCountOrdersByStatus = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => OrderListFilterSchema.parse(i ?? {}))
  .handler(async ({ context, data: filter }) => {
    const run = (columns: string) => {
      let query = context.supabase.from("store_orders").select(columns).limit(20000);
      const search = orderSearchFilter(filter.q);
      if (search) query = query.or(search);
      return query;
    };
    let { data, error } = await run("status, archived_at");
    if (missingArchivedColumn(error)) ({ data, error } = await run("status"));
    if (error) throw new Error(error.message);
    // Arquivados não entram nas abas da fila; ficam só no total `archived`.
    const statuses: Record<string, number> = {};
    let archived = 0;
    for (const row of (data ?? []) as unknown as Array<{ status: string; archived_at?: string | null }>) {
      if (row.archived_at) archived++;
      else statuses[row.status] = (statuses[row.status] ?? 0) + 1;
    }
    return { statuses, archived };
  });

/**
 * Arquiva pedidos finalizados (saem da fila, nada é apagado) ou os devolve à fila.
 * `all_completed` arquiva de uma vez todos os finalizados ainda não arquivados.
 */
export const adminArchiveOrders = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z
      .object({
        archive: z.boolean(),
        ids: z.array(z.string().uuid()).max(500).optional(),
        all_completed: z.boolean().optional(),
      })
      .refine((v) => v.all_completed || (v.ids?.length ?? 0) > 0, "Selecione os pedidos.")
      .parse(i),
  )
  .handler(async ({ context, data }) => {
    if (!data.archive && !data.ids?.length) throw new Error("Selecione os pedidos.");
    let query = context.supabase
      .from("store_orders")
      .update({ archived_at: data.archive ? new Date().toISOString() : null });
    if (data.archive) query = query.eq("status", "completed").is("archived_at", null);
    if (data.ids?.length) query = query.in("id", data.ids);
    const { data: rows, error } = await query.select("id");
    if (missingArchivedColumn(error)) {
      throw new Error("Arquivamento ainda não ativado: rode a migration 20261103120000_pedidos_arquivados.sql no Supabase.");
    }
    if (error) throw new Error(error.message);
    return { count: rows?.length ?? 0 };
  });

export const adminUpdateOrderStatus = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid(), status: z.string(), payment_status: z.string().optional() }).parse(i))
  .handler(async ({ data, context }) => {
    const patch: { status: string; payment_status?: string } = { status: data.status };
    if (data.payment_status) patch.payment_status = data.payment_status;
    const { data: order, error } = await context.supabase
      .from("store_orders")
      .update(patch)
      .eq("id", data.id)
      .select("id, order_number, status, payment_status, total, customer_name")
      .single();
    if (error) throw new Error(error.message);
    // Arquivado que deixou de ser Finalizado volta para a fila (erro ignorado se a coluna ainda não existir).
    if (data.status !== "completed") {
      await context.supabase.from("store_orders").update({ archived_at: null }).eq("id", data.id).not("archived_at", "is", null);
    }

    try {
      const { logOrderEvent } = await import("@/lib/store/order-events.server");
      await logOrderEvent({
        order_id: data.id,
        event: "status_changed",
        message: `Status: ${data.status}${data.payment_status ? ` · Pagamento: ${data.payment_status}` : ""}`,
        metadata: patch as Record<string, unknown>,
        actor_user_id: context.userId,
        actor_email: (context.claims?.email as string | undefined) ?? null,
      });
    } catch (err) {
      console.error("[order-events] status log failed", err);
    }

    // Notificar admins sobre mudanças importantes no pedido
    if (data.status === "paid" || data.payment_status === "paid") {
      try {
        const { sendPushToAmtAdmins } = await import("@/lib/push/admin-push.server");
        await sendPushToAmtAdmins({
          title: "Pagamento Confirmado",
          body: `Pedido ${order.order_number} (${order.customer_name}): R$ ${order.total.toFixed(2)}`,
          url: `/admin/pedidos?id=${order.id}`,
          tag: `order-paid-${order.id}`,
        }, "store_order.paid");
      } catch (e) {
        console.warn("Falha ao notificar admin sobre pagamento:", e);
      }
    }

    try {
      const { createOrderNotification, notifyEventFromStatus } = await import("@/lib/store/notifications.server");
      const evt = notifyEventFromStatus(data.status, data.payment_status);
      if (evt) await createOrderNotification(data.id, evt);
    } catch (err) {
      console.error("[notifications] status update notify failed", err);
    }
    return { ok: true };
  });

export const adminDeleteStoreOrder = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("store_orders").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });



export const adminListStoreProducts = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("products")
      .select("id, name, slug, sku, price, compare_at_price, cost, stock, status, featured, category_id, image_url, updated_at, wholesale_enabled, wholesale_discount_percent, ncm, cfop, cest, origem")
      .order("updated_at", { ascending: false })
      .limit(1000) as any;
    
    if (error) {
      console.error("[adminListStoreProducts] error:", error);
      throw new Error(error.message);
    }
    
    return data ?? [];
  });

export const adminUpsertStoreCategory = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z.object({
      id: z.string().uuid().optional(),
      slug: z.string().min(1),
      name: z.string().min(1),
      description: z.string().optional().nullable(),
      image_url: z.string().optional().nullable(),
      sort_order: z.number().int().default(0),
      active: z.boolean().default(true),
      ncm: z.string().optional().nullable(),
      cest: z.string().optional().nullable(),
      origem: z.string().optional().nullable(),
      cfop: z.string().optional().nullable(),
      unidade: z.string().optional().nullable(),
      parent_id: z.string().uuid().optional().nullable(),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    if (data.id && data.parent_id === data.id) throw new Error("Uma categoria não pode ser mãe dela mesma");
    if (data.id) {
      const { error } = await context.supabase.from("store_categories").update(data).eq("id", data.id);
      if (error) throw new Error(error.message);
      return { id: data.id };
    }
    const { data: created, error } = await context.supabase.from("store_categories").insert(data).select("id").single();
    if (error) throw new Error(error.message);
    return { id: created.id };
  });

/**
 * Aplica os dados fiscais (NCM, CEST, Origem, CFOP, Unidade) de uma categoria
 * em todos os produtos vinculados a ela. Sobrescreve o valor em cada produto.
 */
export const adminApplyCategoryFiscalToProducts = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z.object({
      category_id: z.string().uuid(),
      fields: z.array(z.enum(["ncm", "cest", "origem", "cfop", "unidade"])).min(1),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    const { data: cat, error: cErr } = await context.supabase
      .from("store_categories")
      .select("ncm, cest, origem, cfop, unidade")
      .eq("id", data.category_id)
      .maybeSingle();
    if (cErr) throw new Error(cErr.message);
    if (!cat) throw new Error("Categoria não encontrada");
    const patch: {
      ncm?: string | null;
      cest?: string | null;
      origem?: string | null;
      cfop?: string | null;
      unidade?: string | null;
    } = {};
    const catRec = cat as {
      ncm: string | null;
      cest: string | null;
      origem: string | null;
      cfop: string | null;
      unidade: string | null;
    };
    for (const f of data.fields) patch[f] = catRec[f] ?? null;
    const { data: updated, error } = await context.supabase
      .from("products")
      .update(patch)
      .eq("category_id", data.category_id)
      .select("id") as any;
    if (error) throw new Error(error.message);
    return { ok: true, updated: updated?.length ?? 0 };
  });

export const adminUpdateStoreProduct = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z.object({
      id: z.string().uuid(),
      patch: z.object({
        name: z.string().optional(),
        slug: z.string().optional(),
        short_description: z.string().optional().nullable(),
        description: z.string().optional().nullable(),
        description_html: z.string().optional().nullable(),
        price: z.number().optional(),
        compare_at_price: z.number().optional().nullable(),
        stock: z.number().int().min(0).optional(),
        status: z.string().optional(),
        featured: z.boolean().optional(),
        category_id: z.string().uuid().optional().nullable(),
        image_url: z.string().optional().nullable(),
        wholesale_enabled: z.boolean().optional(),
        wholesale_discount_percent: z.number().min(0).max(90).nullable().optional(),
        ncm: z.string().optional().nullable(),
        cest: z.string().optional().nullable(),
        origem: z.string().optional().nullable(),
        cfop_internal: z.string().optional().nullable(),
        cfop_interstate: z.string().optional().nullable(),
        unit_commercial: z.string().optional().nullable(),
        unit_taxable: z.string().optional().nullable(),
        unidade: z.string().optional().nullable(),
        gtin: z.string().optional().nullable(),
      }),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    // Preço antigo antes do update: define quais variações acompanhavam o produto.
    let oldPrice: number | null = null;
    if (typeof data.patch.price === "number") {
      const { data: prev, error: prevErr } = await context.supabase
        .from("products")
        .select("price")
        .eq("id", data.id)
        .maybeSingle();
      if (prevErr) throw new Error(prevErr.message);
      oldPrice = prev ? Number(prev.price) : null;
    }
    const { error } = await context.supabase.from("products").update(data.patch as any).eq("id", data.id);
    if (error) throw new Error(error.message);
    // Sincroniza estoque entre todas as variantes ativas quando alterado em massa
    if (typeof data.patch.stock === "number") {
      const { error: vErr } = await context.supabase
        .from("store_product_variants")
        .update({ stock: data.patch.stock })
        .eq("product_id", data.id);
      if (vErr) throw new Error(vErr.message);
    }
    // Preço: só as variações que acompanhavam o preço antigo mudam; preços por tamanho ficam.
    let ownPricedVariants = 0;
    if (typeof data.patch.price === "number" && oldPrice !== null) {
      const { syncFollowingVariantPrices } = await import("@/lib/store/product-price.server");
      const sync = await syncFollowingVariantPrices(context.supabase, data.id, oldPrice, data.patch.price);
      ownPricedVariants = sync.ownPriced;
    }
    return { ok: true, ownPricedVariants };
  });

/** Reajuste percentual em massa: produto e variações com preço próprio sobem/descem juntos. */
export const adminAdjustProductPrices = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z.object({
      ids: z.array(z.string().uuid()).min(1).max(1000),
      percent: z.number().min(-90).max(500),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    const { scaleProductPrice } = await import("@/lib/store/product-price.server");
    const factor = 1 + data.percent / 100;
    let ok = 0;
    const failed: string[] = [];
    for (const id of data.ids) {
      try {
        await scaleProductPrice(context.supabase, id, factor);
        ok++;
      } catch {
        failed.push(id);
      }
    }
    return { ok, failed };
  });

export const adminGetStoreProduct = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    // Ambas as consultas são independentes: rodam em paralelo para reduzir
    // o tempo de abertura do diálogo de edição (antes eram sequenciais).
    const [productRes, variantsRes] = await Promise.all([
      context.supabase
        .from("products")
        .select("id, name, slug, short_description, description, description_html, price, compare_at_price, stock, status, featured, category_id, image_url, ncm, cest, origem, cfop_internal, cfop_interstate, unit_commercial, unit_taxable, unidade, gtin")
        .eq("id", data.id)
        .maybeSingle() as unknown as Promise<{ data: any; error: any }>,
      context.supabase
        .from("store_product_variants")
        .select("id, product_id, size, color, option_label, sku, price, compare_at_price, stock, weight_grams, sort_order, active")
        .eq("product_id", data.id)
        .order("sort_order") as unknown as Promise<{ data: any[] | null; error: any }>,
    ]);
    if (productRes.error) throw new Error(productRes.error.message);
    return { product: productRes.data, variants: variantsRes.data ?? [] };
  });

// Consulta dedicada às variações: permite que a aba "Variações" carregue em
// paralelo, sem bloquear os campos do produto nem o botão Salvar.
export const adminGetStoreProductVariants = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("store_product_variants")
      .select("id, product_id, size, color, option_label, sku, price, compare_at_price, stock, weight_grams, sort_order, active")
      .eq("product_id", data.id)
      .order("sort_order");
    if (error) throw new Error(error.message);
    return { variants: rows ?? [] };
  });


const VariantSchema = z.object({
  id: z.string().uuid().optional(),
  size: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
  option_label: z.string().nullable().optional(),
  sku: z.string().nullable().optional(),
  price: z.number().nullable().optional(),
  compare_at_price: z.number().nullable().optional(),
  stock: z.number().int().default(0),
  weight_grams: z.number().nullable().optional(),
  sort_order: z.number().int().default(0),
  active: z.boolean().default(true),
});

export const adminSaveVariants = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z.object({
      product_id: z.string().uuid(),
      variants: z.array(VariantSchema),
      deleted_ids: z.array(z.string().uuid()).default([]),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    if (data.deleted_ids.length > 0) {
      const { error } = await context.supabase
        .from("store_product_variants")
        .delete()
        .in("id", data.deleted_ids);
      if (error) throw new Error(error.message);
    }
    for (const v of data.variants) {
      if (v.id) {
        const { id, ...patch } = v;
        const { error } = await context.supabase
          .from("store_product_variants")
          .update(patch)
          .eq("id", id);
        if (error) throw new Error(error.message);
      } else {
        const { error } = await context.supabase
          .from("store_product_variants")
          .insert({ ...v, product_id: data.product_id });
        if (error) throw new Error(error.message);
      }
    }
    return { ok: true };
  });

export const adminListStoreCategories = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("store_categories")
      .select("id, slug, name, description, image_url, sort_order, active, parent_id, ncm, cest, origem, cfop, unidade")
      .order("sort_order");
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const adminDeleteStoreCategory = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("store_categories").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const adminCreateStoreProduct = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) =>
    z.object({
      name: z.string().min(1),
      slug: z.string().min(1),
      price: z.number().min(0),
      stock: z.number().int().min(0).default(0),
      category_id: z.string().uuid().optional().nullable(),
      short_description: z.string().optional().nullable(),
      description: z.string().optional().nullable(),
      image_url: z.string().optional().nullable(),
      status: z.string().default("active"),
      featured: z.boolean().default(false),
      ncm: z.string().optional().nullable(),
      cest: z.string().optional().nullable(),
      origem: z.string().optional().nullable(),
      cfop_internal: z.string().optional().nullable(),
      cfop_interstate: z.string().optional().nullable(),
      unit_commercial: z.string().optional().nullable(),
      unit_taxable: z.string().optional().nullable(),
      unidade: z.string().optional().nullable(),
    }).parse(i),
  )
  .handler(async ({ data, context }) => {
    const { data: created, error } = await context.supabase
      .from("products")
      .insert(data as any)
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { id: (created as any).id };
  });

export const adminDeleteStoreProduct = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((i: unknown) => z.object({ id: z.string().uuid() }).parse(i))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("products").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });


