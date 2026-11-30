/**
 * Resolve dados fiscais dos itens diretamente do catálogo.
 *
 * Ordem de precedência (por item):
 *   1. Campos fiscais do próprio produto (products), achado por product_id,
 *      depois por SKU e por fim pelo nome exato
 *   2. Campos fiscais herdados da categoria (store_categories)
 *   3. Classificação padrão pelo tipo reconhecido no nome (`ncm-rules.ts`),
 *      para itens antigos sem produto ligado
 *   4. Padrões da AMT: produção própria (CFOP 5101/6101), origem 0, unidade UN
 *
 * O NCM é o único campo que bloqueia a emissão quando não sai de nenhum nível.
 */
import { classifyProduct, DEFAULT_FISCAL, FISCAL_RULES, interstateCfop } from "./ncm-rules";

export type ResolvedFiscalItem = {
  item: any;
  product_id: string | null;
  product_name: string;
  sku: string | null;
  gtin: string | null;
  ncm: string | null;
  cest: string | null;
  cfop: string;
  origem: string;
  unit_commercial: string;
  unit_taxable: string;
};

const clean = (v: unknown): string | null => {
  const s = typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
  return s.length > 0 ? s : null;
};

const PRODUCT_COLS =
  "id, name, sku, gtin, category_id, ncm, cest, cfop, cfop_internal, cfop_interstate, origem, unidade, unit_commercial, unit_taxable";

/** Nome do item sem o sufixo de tamanho/variação ("... — Tam. M3"). */
const baseName = (name: string | null) => (name ? name.split(" — ")[0].trim() : null);

export async function resolveItemsFiscal(
  supabase: any,
  items: any[],
  opts: { interstate: boolean },
): Promise<{ resolved: ResolvedFiscalItem[]; missingNcm: string[] }> {
  const productIds = Array.from(
    new Set(
      items
        .map((i) => i?.product_id)
        .filter((v): v is string => typeof v === "string" && v.length > 0),
    ),
  );
  const skus = Array.from(new Set(items.map((i) => clean(i?.sku)).filter((v): v is string => !!v)));
  const names = Array.from(
    new Set(
      items
        .filter((i) => !i?.product_id)
        .map((i) => baseName(clean(i?.product_name) ?? clean(i?.name)))
        .filter((v): v is string => !!v),
    ),
  );

  const [byId, bySku, byName] = await Promise.all([
    productIds.length
      ? supabase.from("products").select(PRODUCT_COLS).in("id", productIds)
      : Promise.resolve({ data: [], error: null }),
    skus.length
      ? supabase.from("products").select(PRODUCT_COLS).in("sku", skus)
      : Promise.resolve({ data: [], error: null }),
    names.length
      ? supabase.from("products").select(PRODUCT_COLS).in("name", names)
      : Promise.resolve({ data: [], error: null }),
  ]);

  for (const r of [byId, bySku, byName]) {
    if (r.error) throw new Error(`Falha ao ler dados fiscais do catálogo: ${r.error.message}`);
  }

  const products: any[] = [...(byId.data ?? []), ...(bySku.data ?? []), ...(byName.data ?? [])];
  const prodById = new Map<string, any>();
  const prodBySku = new Map<string, any>();
  const prodByName = new Map<string, any>();
  for (const p of products) {
    prodById.set(p.id, p);
    const sku = clean(p.sku);
    if (sku && !prodBySku.has(sku)) prodBySku.set(sku, p);
    const nm = clean(p.name)?.toLowerCase();
    if (nm && !prodByName.has(nm)) prodByName.set(nm, p);
  }

  const categoryIds = Array.from(
    new Set(products.map((p) => p.category_id).filter((v): v is string => !!v)),
  );
  let catMap = new Map<string, any>();
  if (categoryIds.length) {
    const catRes = await supabase
      .from("store_categories")
      .select("id, name, ncm, cest, cfop, origem, unidade")
      .in("id", categoryIds);
    if (catRes.error)
      throw new Error(`Falha ao ler dados fiscais da categoria: ${catRes.error.message}`);
    catMap = new Map(((catRes.data as any[]) || []).map((c: any) => [c.id, c]));
  }

  const resolved: ResolvedFiscalItem[] = [];
  const missingNcm: string[] = [];

  for (const item of items) {
    const sku = clean(item?.sku);
    const itemName = clean(item?.product_name) || clean(item?.name);
    const prod =
      (item?.product_id ? prodById.get(item.product_id) : undefined) ??
      (sku ? prodBySku.get(sku) : undefined) ??
      (itemName ? prodByName.get(baseName(itemName)!.toLowerCase()) : undefined);
    const cat = prod?.category_id ? catMap.get(prod.category_id) : undefined;

    const name = itemName || clean(prod?.name) || "sem nome";
    const kind = classifyProduct(prod?.name ?? name) ?? classifyProduct(cat?.name);

    const ncm = clean(prod?.ncm) ?? clean(cat?.ncm) ?? (kind ? FISCAL_RULES[kind].ncm : null);
    const cest = clean(prod?.cest) ?? clean(cat?.cest);
    const internal =
      clean(prod?.cfop_internal) ??
      clean(prod?.cfop) ??
      clean(cat?.cfop) ??
      DEFAULT_FISCAL.cfopInternal;
    const cfop = opts.interstate
      ? (clean(prod?.cfop_interstate) ?? interstateCfop(internal) ?? DEFAULT_FISCAL.cfopInterstate)
      : internal;
    const origem = clean(prod?.origem) ?? clean(cat?.origem) ?? DEFAULT_FISCAL.origem;
    const unitCommercial =
      clean(prod?.unit_commercial) ??
      clean(prod?.unidade) ??
      clean(cat?.unidade) ??
      DEFAULT_FISCAL.unidade;
    const unitTaxable = clean(prod?.unit_taxable) ?? unitCommercial;

    if (!ncm) missingNcm.push(name);

    resolved.push({
      item,
      product_id: prod?.id ?? clean(item?.product_id),
      product_name: name,
      sku: clean(prod?.sku) ?? sku,
      gtin: clean(prod?.gtin),
      ncm,
      cest,
      cfop,
      origem,
      unit_commercial: unitCommercial,
      unit_taxable: unitTaxable,
    });
  }

  return { resolved, missingNcm };
}
