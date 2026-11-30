/**
 * NF-e (modelo 55) emitida direto na SEFAZ (SVRS, autorizador de AL).
 *
 * A loja monta e valida a nota (`nfe-payload.ts` + `nfe-xml.ts`); a Edge
 * Function `nfe-sefaz` (Supabase) guarda o certificado A1, assina e transmite.
 *
 * As tabelas fiscais são da loja inteira (uma só empresa emitente): as funções
 * usam o cliente admin depois de `requireStoreOwner`.
 *
 * Regras:
 *  - Tudo é validado antes de reservar o número da nota.
 *  - Número rejeitado pela SEFAZ não é usado: a nova tentativa do mesmo pedido
 *    reaproveita o número. Nota em "erro" (falha de comunicação) pode ter sido
 *    autorizada: precisa ser consultada pela chave antes de emitir de novo.
 *  - `xml_content` guarda a NF-e assinada enquanto processa e o `nfeProc`
 *    (nota + protocolo, o arquivo legal) depois de autorizada.
 *  - O status do pedido/orçamento não muda: a situação fiscal fica em `fiscal_invoices`.
 */
import { resolveItemsFiscal } from "./fiscal-resolve.server";
import { ibgeCityCode } from "./ibge";
import {
  brasiliaDateTime,
  buildNfePayload,
  UF_CODE,
  type NfeAddress,
  type NfeEnvironment,
} from "./nfe-payload";
import {
  buildNFeXml,
  consSitNFeXml,
  consStatServXml,
  eventoXml,
  inutNFeXml,
  NFE_NS,
  nfeProcXml,
  procEventoXml,
  xmlElement,
  xmlTag,
} from "./nfe-xml";
import { sefaz, SefazRelayError } from "./sefaz-relay.server";

const admin = async () =>
  (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;

/** Orçamento faturável: aprovado ou pago (`accepted` é o nome antigo de aprovado). */
const PAID_QUOTE_STATUSES = ["paid_100", "paid_50", "approved", "accepted"];
const AUTHORIZED = ["100", "150"];
const DENIED = ["110", "301", "302", "303"];

export type DocType = "order" | "quote";

const clean = (v: unknown) =>
  typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
const tpAmbOf = (env: NfeEnvironment): 1 | 2 => (env === "producao" ? 1 : 2);

async function loadIssuer(db: any) {
  const { data: config, error } = await db
    .from("fiscal_issuer_config")
    .select("*")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Erro ao ler o emitente: ${error.message}`);
  if (!config) throw new Error("Cadastre o emitente em Fiscal > Emitente antes de emitir.");
  return config;
}

const envOf = (config: any): NfeEnvironment =>
  config.environment === "producao" ? "producao" : "homologacao";

/** Código IBGE do município: usa o do endereço ou a tabela oficial do IBGE (nome + UF). */
function withCityCode(a: NfeAddress): NfeAddress {
  if ((a.cityCode ?? "").replace(/\D/g, "").length === 7) return a;
  return { ...a, cityCode: ibgeCityCode(a.cityName, a.uf) };
}

function addressFrom(raw: any): NfeAddress {
  const a = raw && typeof raw === "object" ? raw : {};
  return {
    street: clean(a.street ?? a.logradouro) || null,
    number: clean(a.number ?? a.numero) || null,
    complement: clean(a.complement ?? a.complemento) || null,
    neighborhood: clean(a.neighborhood ?? a.district ?? a.bairro) || null,
    cityCode: clean(a.city_code ?? a.ibge ?? a.codigo_ibge) || null,
    cityName: clean(a.city ?? a.cidade) || null,
    uf: clean(a.state ?? a.uf).toUpperCase() || null,
    zip: clean(a.zip ?? a.cep ?? a.postal_code) || null,
  };
}

type LoadedDoc = {
  label: string;
  channel: "online" | "quote";
  total: number;
  shipping: number;
  discount: number;
  paymentMethod: string | null;
  customer: {
    name: string;
    document: string;
    email: string | null;
    phone: string | null;
    address: NfeAddress;
  };
  items: any[];
};

/** Dados da venda de um orçamento (itens, frete e desconto do orçamento, valor cheio). */
function quoteDoc(q: any, label: string): LoadedDoc {
  if (!PAID_QUOTE_STATUSES.includes(q.status))
    throw new Error("Só é possível emitir NF-e de orçamento aprovado ou pago.");
  const items = Array.isArray(q.items) ? q.items : [];
  return {
    label,
    channel: "quote",
    total: Number(q.total),
    shipping: Number(q.shipping_cost || 0),
    discount: Number(q.discount || 0),
    paymentMethod: clean(q.payment_terms) || null,
    customer: {
      name: clean(q.customer_company) || clean(q.customer_name),
      document: clean(q.customer_document),
      email: clean(q.customer_email) || null,
      phone: clean(q.customer_phone) || null,
      address: addressFrom(q.customer_address),
    },
    items: (items as any[]).map((it) => ({
      ...it,
      product_name: clean(it.name) || clean(it.product_name),
      line_name: clean(it.name) || clean(it.product_name),
      unit_price: Number(it.unit_price),
      quantity: Number(it.quantity),
    })),
  };
}

/** Orçamento de origem de um pedido (pedido gerado de orçamento aprovado/pago). */
const quoteIdOf = (order: any): string | null =>
  (order?.metadata && typeof order.metadata === "object" && order.metadata.quote_id) || null;

async function loadDoc(db: any, type: DocType, id: string): Promise<LoadedDoc> {
  if (type === "order") {
    const { data: o, error } = await db.from("store_orders").select("*").eq("id", id).maybeSingle();
    if (error || !o) throw new Error("Pedido não encontrado.");
    // Pedido de orçamento: a nota sai com os dados do orçamento (valor cheio da venda,
    // mesmo com pagamento de 50% ou ainda pendente no aprovado).
    const fromQuote = quoteIdOf(o);
    if (fromQuote) {
      const { data: q } = await db
        .from("store_quotes")
        .select("*")
        .eq("id", fromQuote)
        .maybeSingle();
      if (!q) throw new Error("Orçamento de origem do pedido não encontrado.");
      return quoteDoc(
        q,
        `Pedido ${o.order_number ?? id.slice(0, 8)} (orçamento ${q.quote_number ?? ""})`.replace(
          " ()",
          "",
        ),
      );
    }
    if (o.payment_status !== "paid") throw new Error("Só é possível emitir NF-e de pedido pago.");
    const { data: items, error: itErr } = await db
      .from("store_order_items")
      .select("*")
      .eq("order_id", id);
    if (itErr) throw new Error(`Erro ao ler itens do pedido: ${itErr.message}`);
    return {
      label: `Pedido ${o.order_number ?? id.slice(0, 8)}`,
      channel: o.payment_method === "quote" ? "quote" : "online",
      total: Number(o.total),
      shipping: Number(o.shipping_cost || 0),
      discount: Number(o.discount || 0),
      paymentMethod: o.payment_method,
      customer: {
        name: clean(o.customer_name),
        document: clean(o.customer_document),
        email: clean(o.customer_email) || null,
        phone: clean(o.customer_phone) || null,
        address: addressFrom(
          o.billing_address && Object.values(o.billing_address).some(Boolean)
            ? o.billing_address
            : o.shipping_address,
        ),
      },
      items: ((items as any[]) || []).map((it) => ({
        ...it,
        line_name: [clean(it.product_name), clean(it.variant_label)].filter(Boolean).join(" - "),
        unit_price: Number(it.unit_price),
        quantity: Number(it.quantity),
      })),
    };
  }
  const { data: q, error } = await db.from("store_quotes").select("*").eq("id", id).maybeSingle();
  if (error || !q) throw new Error("Orçamento não encontrado.");
  // Orçamento aprovado/pago vira pedido: a nota é emitida pelo pedido, uma vez só.
  const { data: ord } = await db
    .from("store_orders")
    .select("order_number")
    .eq("metadata->>quote_id", id)
    .limit(1);
  if (ord?.length)
    throw new Error(
      `Este orçamento virou o pedido ${ord[0].order_number}: emita a NF-e pelo pedido.`,
    );
  return quoteDoc(q, `Orçamento ${q.quote_number ?? id.slice(0, 8)}`);
}

/** Notas da venda: as do pedido e as emitidas antes pelo orçamento de origem. */
async function invoicesOf(db: any, type: DocType, id: string) {
  let filter = type === "order" ? `order_id.eq.${id}` : `quote_id.eq.${id}`;
  if (type === "order") {
    const { data: o } = await db.from("store_orders").select("metadata").eq("id", id).maybeSingle();
    const q = quoteIdOf(o);
    if (q) filter += `,quote_id.eq.${q}`;
  }
  const { data } = await db
    .from("fiscal_invoices")
    .select("*")
    .or(filter)
    .order("created_at", { ascending: false });
  return (data as any[]) || [];
}

/**
 * Último número usado no ambiente. Produção usa o contador do emitente;
 * homologação (testes, sem valor fiscal) tem numeração própria, tirada das
 * notas de teste, para não gastar números de produção.
 */
async function lastNumber(db: any, config: any, env: NfeEnvironment): Promise<number> {
  if (env === "producao") return Number(config.last_nfe_number || 0);
  const { data } = await db
    .from("fiscal_invoices")
    .select("invoice_number")
    .eq("environment", "homologacao")
    .eq("series", Number(config.last_nfe_series || 1))
    .order("invoice_number", { ascending: false })
    .limit(1);
  return Number((data as any[])?.[0]?.invoice_number || 0);
}

/** Reserva o próximo número com controle otimista (dois cliques não pegam o mesmo número). */
async function allocateNumber(db: any, config: any, env: NfeEnvironment): Promise<number> {
  if (env === "homologacao") return (await lastNumber(db, config, env)) + 1;
  for (let attempt = 0; attempt < 5; attempt++) {
    const { data: cur } = await db
      .from("fiscal_issuer_config")
      .select("last_nfe_number")
      .eq("id", config.id)
      .single();
    const current = Number(cur?.last_nfe_number || 0);
    const next = current + 1;
    const { data: upd } = await db
      .from("fiscal_issuer_config")
      .update({ last_nfe_number: next, updated_at: new Date().toISOString() })
      .eq("id", config.id)
      .eq("last_nfe_number", current)
      .select("id");
    if (upd && upd.length) return next;
  }
  throw new Error("Não foi possível reservar o número da nota. Tente de novo.");
}

/** Responsável técnico (NT 2018.005), quando configurado nos segredos do servidor. */
function respTec() {
  const cnpj = (process.env.NFE_RESP_TEC_CNPJ ?? "").replace(/\D/g, "");
  if (cnpj.length !== 14) return undefined;
  return {
    CNPJ: cnpj,
    xContato: (process.env.NFE_RESP_TEC_CONTATO || "AMT Sistemas").slice(0, 60),
    email: (process.env.NFE_RESP_TEC_EMAIL || "contato@amtsistemas.com.br").slice(0, 60),
    fone: (process.env.NFE_RESP_TEC_FONE || "").replace(/\D/g, "") || "82999999999",
  };
}

/** Monta e valida a NF-e de um pedido/orçamento sem transmitir nada. */
const ieCache = new Map<string, { ie: string | null; at: number }>();

/**
 * Inscrição Estadual ativa do destinatário (CNPJ) na UF de destino, pela consulta
 * pública de CNPJ (a mesma do cadastro de orçamento). A SEFAZ confere no cadastro
 * nacional (CCC): empresa com IE ativa precisa ir como contribuinte, com a IE
 * (senão rejeição 232). Sem resposta da consulta, segue como não contribuinte.
 */
async function recipientIe(document: string | null, uf: string | null): Promise<string | null> {
  const cnpj = (document ?? "").replace(/\D/g, "");
  const ufDest = (uf ?? "").toUpperCase();
  if (cnpj.length !== 14 || !ufDest) return null;
  const key = `${cnpj}:${ufDest}`;
  const hit = ieCache.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.ie;
  try {
    const res = await fetch(`https://publica.cnpj.ws/cnpj/${cnpj}`, {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const body: any = await res.json();
    const list: any[] = body?.estabelecimento?.inscricoes_estaduais ?? [];
    const active = list.find(
      (i) => i?.ativo !== false && String(i?.estado?.sigla ?? "").toUpperCase() === ufDest,
    );
    const ie = active ? String(active.inscricao_estadual ?? "").replace(/\D/g, "") || null : null;
    ieCache.set(key, { ie, at: Date.now() });
    return ie;
  } catch {
    return null;
  }
}

export async function prepareNfe(db: any, type: DocType, id: string, number = 1) {
  const config = await loadIssuer(db);
  const environment = envOf(config);
  const doc = await loadDoc(db, type, id);

  const recipientAddress = withCityCode(doc.customer.address);
  const issuerAddress = withCityCode({
    street: config.address_street,
    number: config.address_number,
    complement: config.address_complement,
    neighborhood: config.address_neighborhood,
    cityCode: config.address_city_code,
    cityName: config.address_city_name,
    uf: config.address_state,
    zip: config.address_zip,
  });

  const interstate = (recipientAddress.uf ?? "") !== (issuerAddress.uf ?? "");
  const { resolved } = await resolveItemsFiscal(db, doc.items, { interstate });

  const built = buildNfePayload({
    environment,
    reference: "",
    number,
    series: Number(config.last_nfe_series || 1),
    issuedAt: new Date(),
    channel: doc.channel,
    orderLabel: doc.label,
    issuer: {
      ...issuerAddress,
      cnpj: config.cnpj,
      name: config.razao_social,
      tradeName: config.nome_fantasia,
      ie: config.inscricao_estadual,
      crt: Number(config.regime_tributario) || null,
    },
    recipient: {
      name: doc.customer.name,
      document: doc.customer.document,
      email: doc.customer.email,
      phone: doc.customer.phone,
      address: recipientAddress,
      ie: await recipientIe(doc.customer.document, recipientAddress.uf ?? null),
    },
    lines: resolved.map((r, i) => ({
      code: r.sku || r.product_id?.slice(0, 8) || String(i + 1),
      name: r.item.line_name || r.product_name,
      ncm: r.ncm,
      cest: r.cest,
      cfop: r.cfop,
      origem: r.origem,
      unit: r.unit_commercial,
      quantity: Number(r.item.quantity),
      unitPrice: Number(r.item.unit_price),
      gtin: r.gtin,
    })),
    shipping: doc.shipping,
    discount: doc.discount,
    payment: { method: doc.paymentMethod },
  });

  let problems = [...built.problems];
  // Cidade preenchida mas fora da tabela do IBGE: diz qual é (erro de digitação ou distrito).
  for (const [who, addr] of [
    ["Endereço do cliente", recipientAddress],
    ["Emitente", issuerAddress],
  ] as const) {
    if (addr.cityName && addr.uf && !(addr.cityCode ?? "").match(/^\d{7}$/)) {
      problems = problems.filter(
        (p) => p !== `${who}: código IBGE do município ausente ou inválido.`,
      );
      problems.push(
        `${who}: a cidade "${addr.cityName}/${addr.uf}" não existe na tabela de municípios do IBGE. Confira o nome (pode ser um distrito).`,
      );
    }
  }
  if (Math.abs(built.totals.vNF - doc.total) > 0.01 && built.problems.length === 0) {
    problems.push(
      `Total calculado da nota (R$ ${built.totals.vNF.toFixed(2)}) difere do total do ${type === "order" ? "pedido" : "orçamento"} (R$ ${doc.total.toFixed(2)}). Confira itens, frete e desconto.`,
    );
  }
  if (built.body) {
    const rt = respTec();
    if (rt) built.body.infNFe.infRespTec = rt;
  }
  return { config, environment, doc, built, problems };
}

/** Lê o protocolo (`protNFe`) e decide a situação da nota. */
function fromProtNFe(protNFe: string | null) {
  const infProt = protNFe ? (xmlElement(protNFe, "infProt") ?? protNFe) : null;
  const cStat = infProt ? xmlTag(infProt, "cStat") : null;
  const xMotivo = infProt ? xmlTag(infProt, "xMotivo") : null;
  const nProt = infProt ? xmlTag(infProt, "nProt") : null;
  const status = !cStat
    ? null
    : AUTHORIZED.includes(cStat)
      ? "authorized"
      : DENIED.includes(cStat)
        ? "denied"
        : "rejected";
  return { cStat, xMotivo, nProt, status };
}

async function saveInvoice(db: any, id: string, patch: Record<string, unknown>) {
  const { data, error } = await db
    .from("fiscal_invoices")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", id)
    .select()
    .single();
  if (error) throw new Error(`Nota processada, mas houve erro ao salvar: ${error.message}`);
  return data;
}

/** Aplica o retorno da autorização (síncrona) ou da consulta do recibo. */
async function applyAuthorization(db: any, invoice: any, signedNFe: string, retXml: string) {
  const loteStat = xmlTag(retXml, "cStat");
  const loteMotivo = xmlTag(retXml, "xMotivo");
  const protNFe = xmlElement(retXml, "protNFe");
  if (protNFe) {
    const p = fromProtNFe(protNFe);
    return saveInvoice(db, invoice.id, {
      status: p.status,
      protocol: p.nProt,
      error_message: p.status === "authorized" ? null : `${p.cStat} - ${p.xMotivo}`,
      xml_content:
        p.status === "authorized" || p.status === "denied"
          ? nfeProcXml(signedNFe, protNFe)
          : signedNFe,
    });
  }
  if (loteStat === "103" || loteStat === "105") {
    // Lote recebido para processamento assíncrono: consultar o recibo depois.
    const nRec = xmlTag(retXml, "nRec");
    return saveInvoice(db, invoice.id, {
      status: "pending",
      protocol: nRec ? `REC:${nRec}` : null,
      error_message: null,
      xml_content: signedNFe,
    });
  }
  // Lote recusado inteiro (schema, certificado, etc.): a nota não foi registrada.
  return saveInvoice(db, invoice.id, {
    status: "rejected",
    error_message: `${loteStat ?? "?"} - ${loteMotivo ?? "retorno sem motivo"}`,
    xml_content: signedNFe,
  });
}

export async function emitNfe(type: DocType, id: string, userId: string) {
  const db = await admin();

  // Notas de outro ambiente (homologação × produção) não contam aqui.
  const env = envOf(await loadIssuer(db));
  const previous = (await invoicesOf(db, type, id)).filter((i) => i.environment === env);
  const blocking = previous.find((i) => i.status === "authorized" || i.status === "pending");
  if (blocking) {
    throw new Error(
      blocking.status === "authorized"
        ? `Este ${type === "order" ? "pedido" : "orçamento"} já tem a NF-e nº ${blocking.invoice_number} autorizada.`
        : `A NF-e nº ${blocking.invoice_number} deste ${type === "order" ? "pedido" : "orçamento"} ainda está em processamento. Use "Atualizar" no histórico.`,
    );
  }
  const unsynced = previous.find((i) => i.status === "error" && i.access_key);
  if (unsynced) {
    throw new Error(
      `A NF-e nº ${unsynced.invoice_number} teve falha de comunicação e pode ter sido autorizada. Use "Atualizar" no histórico antes de emitir de novo.`,
    );
  }

  // 1) Valida com número provisório: nada é reservado se faltar dado.
  const pre = await prepareNfe(db, type, id);
  if (pre.problems.length)
    throw new Error(`Corrija antes de emitir:\n• ${pre.problems.join("\n• ")}`);

  // 2) Número: reaproveita o de uma tentativa rejeitada/não transmitida deste pedido,
  // só se for da série atual (cada série tem a própria sequência) e se a SEFAZ não
  // recusou o próprio número (já inutilizado, duplicado ou denegado: usar o próximo).
  const series = Number(pre.config.last_nfe_series || 1);
  const numberBurned = (msg: string | null) => /^(204|205|206|539)\b/.test(String(msg ?? ""));
  const reusable = previous.find(
    (i) =>
      Number(i.series) === series &&
      !numberBurned(i.error_message) &&
      (i.status === "rejected" || (i.status === "error" && !i.access_key)),
  );
  const number = reusable
    ? Number(reusable.invoice_number)
    : await allocateNumber(db, pre.config, pre.environment);

  const { built } = await prepareNfe(db, type, id, number);
  if (!built.body) throw new Error("Falha ao montar a NF-e.");
  const { xml, chave } = buildNFeXml(built.body.infNFe);

  const { data: invoice, error: insErr } = await db
    .from("fiscal_invoices")
    .insert({
      owner_id: userId,
      order_id: type === "order" ? id : null,
      quote_id: type === "quote" ? id : null,
      invoice_number: number,
      series: built.body.infNFe.ide.serie,
      recipient_name: pre.doc.customer.name || "Consumidor",
      recipient_document: (pre.doc.customer.document || "").replace(/\D/g, ""),
      total_amount: built.totals.vNF,
      status: "pending",
      issue_date: new Date().toISOString(),
      access_key: chave,
      provider: "sefaz",
      provider_id: chave,
      environment: pre.environment,
      xml_content: xml,
    })
    .select()
    .single();
  if (insErr) throw new Error(`Erro ao registrar a nota: ${insErr.message}`);

  try {
    const r = await sefaz.autorizar(pre.environment, xml, String(Date.now()));
    const saved = await applyAuthorization(db, invoice, r.signed ?? xml, r.result!);
    return { invoice: saved, status: saved.status as string };
  } catch (e: any) {
    const relayErr = e instanceof SefazRelayError ? e : null;
    const msg = String(e?.message ?? e);
    await saveInvoice(db, invoice.id, {
      // Pode ter chegado: fica em "erro" com a chave, para consultar antes de repetir.
      // Não chegou (configuração/validação): "rejeitada", número reaproveitável.
      status: relayErr?.maybeDelivered ? "error" : "rejected",
      error_message: msg,
      access_key: relayErr?.maybeDelivered ? chave : null,
      xml_content: relayErr?.signed ?? xml,
    });
    throw new Error(`NF-e não emitida: ${msg}`);
  }
}

async function loadInvoice(db: any, invoiceId: string) {
  const { data, error } = await db
    .from("fiscal_invoices")
    .select("*")
    .eq("id", invoiceId)
    .maybeSingle();
  if (error || !data) throw new Error("Nota não encontrada.");
  if (data.provider !== "sefaz" || !data.access_key)
    throw new Error("Esta nota não foi transmitida à SEFAZ.");
  return data;
}

const signedNFeOf = (inv: any): string => xmlElement(inv.xml_content ?? "", "NFe") ?? "";

/** Consulta a situação da nota na SEFAZ (pela chave, ou pelo recibo do lote). */
export async function refreshNfe(invoiceId: string) {
  const db = await admin();
  const inv = await loadInvoice(db, invoiceId);
  const env: NfeEnvironment = inv.environment === "producao" ? "producao" : "homologacao";
  const signed = signedNFeOf(inv);

  if (typeof inv.protocol === "string" && inv.protocol.startsWith("REC:")) {
    const nRec = inv.protocol.slice(4);
    const r = await sefaz.retAutorizacao(
      env,
      `<consReciNFe xmlns="${NFE_NS}" versao="4.00"><tpAmb>${tpAmbOf(env)}</tpAmb><nRec>${nRec}</nRec></consReciNFe>`,
    );
    if (xmlElement(r.result!, "protNFe") || xmlTag(r.result!, "cStat") !== "105") {
      return applyAuthorization(db, inv, signed, r.result!);
    }
    return inv; // 105: lote ainda em processamento
  }

  const r = await sefaz.consulta(env, consSitNFeXml(tpAmbOf(env), inv.access_key));
  const cStat = xmlTag(r.result!, "cStat");
  const xMotivo = xmlTag(r.result!, "xMotivo");
  const protNFe = xmlElement(r.result!, "protNFe");

  if (cStat === "100" || cStat === "150") {
    const p = fromProtNFe(protNFe);
    return saveInvoice(db, inv.id, {
      status: "authorized",
      protocol: p.nProt,
      error_message: null,
      xml_content: protNFe && signed ? nfeProcXml(signed, protNFe) : inv.xml_content,
    });
  }
  if (cStat === "101" || cStat === "151" || cStat === "135" || cStat === "155") {
    return saveInvoice(db, inv.id, { status: "cancelled", error_message: `${cStat} - ${xMotivo}` });
  }
  if (cStat && DENIED.includes(cStat)) {
    return saveInvoice(db, inv.id, { status: "denied", error_message: `${cStat} - ${xMotivo}` });
  }
  if (cStat === "217" && (inv.status === "pending" || inv.status === "error")) {
    // Não consta na SEFAZ: não foi registrada, o número pode ser usado de novo.
    return saveInvoice(db, inv.id, {
      status: "rejected",
      access_key: null,
      error_message: `${cStat} - ${xMotivo} (não chegou à SEFAZ; pode emitir de novo)`,
    });
  }
  return saveInvoice(db, inv.id, { error_message: `Consulta: ${cStat} - ${xMotivo}` });
}

export async function nfeXmlFile(invoiceId: string) {
  const db = await admin();
  const inv = await loadInvoice(db, invoiceId);
  if (inv.status !== "authorized" && inv.status !== "cancelled")
    throw new Error("Só há XML de nota autorizada.");
  if (!inv.xml_content?.includes("<protNFe"))
    throw new Error("XML com protocolo indisponível: use Atualizar.");
  return {
    filename: `NFe${inv.access_key}.xml`,
    xml: inv.xml_content as string,
    environment: inv.environment as string,
    events: await eventsOf(db, inv.id),
  };
}

async function eventsOf(db: any, invoiceId: string) {
  const { data } = await db
    .from("fiscal_invoice_events")
    .select("id, kind, sequence, status, cstat, motivo, protocol, text, created_at")
    .eq("invoice_id", invoiceId)
    .order("created_at", { ascending: true });
  return (data as any[]) || [];
}

/** Envia um evento (cancelamento ou carta de correção) e registra o retorno. */
async function sendEvent(
  invoiceId: string,
  kind: "cancelamento" | "cce",
  texto: string,
  userId: string,
) {
  const db = await admin();
  const inv = await loadInvoice(db, invoiceId);
  if (inv.status !== "authorized")
    throw new Error("Só é possível enviar evento de nota autorizada.");
  const config = await loadIssuer(db);
  const env: NfeEnvironment = inv.environment === "producao" ? "producao" : "homologacao";

  const previous = (await eventsOf(db, inv.id)).filter(
    (e) => e.kind === kind && e.status === "registered",
  );
  if (kind === "cce" && previous.length >= 20)
    throw new Error("Limite de 20 cartas de correção atingido.");
  const sequence = kind === "cce" ? previous.length + 1 : 1;

  const ev = eventoXml({
    tpAmb: tpAmbOf(env),
    cOrgao: UF_CODE[String(config.address_state).toUpperCase()],
    cnpj: config.cnpj,
    chave: inv.access_key,
    dhEvento: brasiliaDateTime(new Date()),
    nSeqEvento: sequence,
    tipo: kind,
    nProt: inv.protocol,
    texto,
  });
  const r = await sefaz.evento(env, ev.xml, String(Date.now()));
  const retEvento = xmlElement(r.result!, "retEvento");
  const infEvento = retEvento ? (xmlElement(retEvento, "infEvento") ?? retEvento) : r.result!;
  const cStat = xmlTag(infEvento, "cStat") ?? xmlTag(r.result!, "cStat");
  const xMotivo = xmlTag(infEvento, "xMotivo") ?? xmlTag(r.result!, "xMotivo");
  const ok = cStat === "135" || cStat === "136" || cStat === "155";

  await db.from("fiscal_invoice_events").insert({
    invoice_id: inv.id,
    kind,
    sequence,
    environment: env,
    status: ok ? "registered" : "rejected",
    cstat: cStat,
    motivo: xMotivo,
    protocol: xmlTag(infEvento, "nProt"),
    text: texto,
    xml_content:
      ok && r.signed && retEvento ? procEventoXml(r.signed, retEvento) : (r.signed ?? ev.xml),
    created_by: userId,
  });
  if (!ok) throw new Error(`SEFAZ recusou o evento: ${cStat} - ${xMotivo}`);
  if (kind === "cancelamento") {
    return saveInvoice(db, inv.id, { status: "cancelled", error_message: `Cancelada: ${texto}` });
  }
  return inv;
}

export const cancelNfe = (invoiceId: string, justificativa: string, userId: string) =>
  sendEvent(invoiceId, "cancelamento", justificativa, userId);

export const correctNfe = (invoiceId: string, correcao: string, userId: string) =>
  sendEvent(invoiceId, "cce", correcao, userId);

/** Inutiliza uma faixa de números não usados (obrigatório para números pulados). */
export async function inutilizeNumbers(nIni: number, nFin: number, xJust: string, userId: string) {
  const db = await admin();
  const config = await loadIssuer(db);
  const env = envOf(config);
  if (nIni < 1 || nFin < nIni) throw new Error("Faixa de números inválida.");
  if (nFin > (await lastNumber(db, config, env)))
    throw new Error("Só é possível inutilizar números já reservados.");
  const { data: used } = await db
    .from("fiscal_invoices")
    .select("invoice_number, status")
    .eq("environment", env)
    .eq("series", Number(config.last_nfe_series || 1))
    .gte("invoice_number", nIni)
    .lte("invoice_number", nFin)
    .in("status", ["authorized", "cancelled", "denied", "pending", "error"]);
  if (used && used.length) {
    throw new Error(
      `Números já usados na faixa: ${used.map((u: any) => u.invoice_number).join(", ")}.`,
    );
  }
  const xml = inutNFeXml({
    tpAmb: tpAmbOf(env),
    cUF: UF_CODE[String(config.address_state).toUpperCase()],
    ano: new Date().getFullYear(),
    cnpj: config.cnpj,
    serie: Number(config.last_nfe_series || 1),
    nIni,
    nFin,
    xJust,
  });
  const r = await sefaz.inutilizar(env, xml);
  const cStat = xmlTag(r.result!, "cStat");
  const xMotivo = xmlTag(r.result!, "xMotivo");
  const ok = cStat === "102";
  await db.from("fiscal_invoice_events").insert({
    invoice_id: null,
    kind: "inutilizacao",
    environment: env,
    status: ok ? "registered" : "rejected",
    cstat: cStat,
    motivo: xMotivo,
    protocol: xmlTag(r.result!, "nProt"),
    text: xJust,
    number_start: nIni,
    number_end: nFin,
    xml_content: ok
      ? `<?xml version="1.0" encoding="UTF-8"?><procInutNFe xmlns="${NFE_NS}" versao="4.00">${r.signed}${r.result}</procInutNFe>`
      : r.signed,
    created_by: userId,
  });
  if (!ok) throw new Error(`SEFAZ recusou a inutilização: ${cStat} - ${xMotivo}`);
  return { cStat, xMotivo };
}

export async function emailNfe(invoiceId: string) {
  const db = await admin();
  const inv = await loadInvoice(db, invoiceId);
  if (inv.status !== "authorized") throw new Error("Só é possível enviar nota autorizada.");
  const doc = inv.order_id
    ? await loadDoc(db, "order", inv.order_id)
    : inv.quote_id
      ? await loadDoc(db, "quote", inv.quote_id)
      : null;
  const to = doc?.customer.email;
  if (!to) throw new Error("O cliente não tem e-mail cadastrado.");
  const { sendEmail } = await import("@/lib/email/provider.server");
  const key = inv.access_key as string;
  const homolog = inv.environment === "homologacao";
  await sendEmail({
    to,
    subject: `${homolog ? "[TESTE] " : ""}NF-e nº ${inv.invoice_number} — AMT Fight Wear`,
    html:
      `<p>Olá${doc?.customer.name ? `, ${doc.customer.name}` : ""}!</p>` +
      `<p>Segue em anexo o XML da sua nota fiscal eletrônica nº ${inv.invoice_number} (${doc?.label ?? ""}).</p>` +
      `<p>Chave de acesso: <b>${key.replace(/(\d{4})/g, "$1 ").trim()}</b></p>` +
      `<p>Consulte a autenticidade em <a href="https://www.nfe.fazenda.gov.br/portal/consultaRecaptcha.aspx">nfe.fazenda.gov.br</a>.</p>` +
      (homolog ? `<p><b>Nota de teste (homologação), sem valor fiscal.</b></p>` : ""),
    attachments: [
      { filename: `NFe${key}.xml`, content: toBase64(new TextEncoder().encode(inv.xml_content)) },
    ],
    idempotencyKey: `nfe-email-${inv.id}`,
    tag: "nfe",
  });
  return { ok: true, to };
}

/**
 * Envia a NF-e pelo WhatsApp da loja: o DANFE (PDF gerado na tela) com a mensagem
 * e, em seguida, o XML. Só nota autorizada de produção; nota de teste não vai ao cliente.
 * O destino é uma conversa da caixa de entrada (cliente que já falou com a loja).
 */
export async function whatsappNfe(
  invoiceId: string,
  chatId: string,
  message: string,
  danfeBase64: string,
) {
  const db = await admin();
  const inv = await loadInvoice(db, invoiceId);
  if (inv.status !== "authorized") throw new Error("Só é possível enviar nota autorizada.");
  if (inv.environment !== "producao")
    throw new Error("Nota de homologação (teste, sem valor fiscal) não é enviada ao cliente.");
  if (!inv.xml_content?.includes("<protNFe"))
    throw new Error("XML com protocolo indisponível: use Consultar na SEFAZ.");

  const { sendWhatsAppMedia, evolutionConfig } = await import("@/lib/whatsapp/evolution.server");
  if (!evolutionConfig()) throw new Error("O WhatsApp da loja não está configurado.");
  const { data: chat } = await db
    .from("whatsapp_chats")
    .select("id, remote_jid, phone_normalized, name")
    .eq("id", chatId)
    .maybeSingle();
  if (!chat) throw new Error("Conversa não encontrada.");

  const key = inv.access_key as string;
  const base = `NF-e_${inv.invoice_number}_serie${inv.series ?? 1}`;
  const pdf = await sendWhatsAppMedia(chat.remote_jid, {
    mediatype: "document",
    mimetype: "application/pdf",
    fileName: `${base}.pdf`,
    base64: danfeBase64.replace(/^data:[^,]*,/, ""),
    caption: message,
  });
  if (!pdf.ok) throw new Error(`O WhatsApp não enviou o DANFE: ${pdf.error}`);
  const xml = await sendWhatsAppMedia(chat.remote_jid, {
    mediatype: "document",
    mimetype: "application/xml",
    fileName: `NFe${key}.xml`,
    base64: toBase64(new TextEncoder().encode(inv.xml_content)),
  });
  if (!xml.ok) throw new Error(`O DANFE foi enviado, mas o XML não: ${xml.error}`);
  return { ok: true, to: (chat.name as string | null) || `+${chat.phone_normalized ?? ""}` };
}

export type DocInvoice = {
  id: string;
  invoice_number: number;
  series: number | null;
  status: string;
  environment: string | null;
  access_key: string | null;
  total_amount: number;
  recipient_name: string | null;
  error_message: string | null;
};

/**
 * Situação fiscal de pedidos e orçamentos (telas de Pedidos e Orçamentos): a nota que
 * vale para cada um e por onde emitir. Orçamento que virou pedido emite pelo pedido.
 * Prioridade: produção autorizada > produção (mais recente) > homologação (mais recente).
 */
export async function docInvoices(orderIds: string[], quoteIds: string[]) {
  const db = await admin();
  const quoteOrder = new Map<string, string>();
  if (quoteIds.length) {
    const { data } = await db
      .from("store_orders")
      .select("id, metadata")
      .in("metadata->>quote_id", quoteIds);
    for (const o of (data as any[]) ?? []) {
      const q = quoteIdOf(o);
      if (q) quoteOrder.set(q, o.id);
    }
  }
  const allOrders = Array.from(new Set([...orderIds, ...quoteOrder.values()]));
  const filters = [
    allOrders.length ? `order_id.in.(${allOrders.join(",")})` : null,
    quoteIds.length ? `quote_id.in.(${quoteIds.join(",")})` : null,
  ].filter(Boolean);
  const invoices: any[] = [];
  if (filters.length) {
    const { data, error } = await db
      .from("fiscal_invoices")
      .select(
        "id, order_id, quote_id, invoice_number, series, status, environment, access_key, total_amount, recipient_name, error_message, created_at",
      )
      .eq("provider", "sefaz")
      .or(filters.join(","))
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    invoices.push(...((data as any[]) ?? []));
  }
  const rank = (i: any) =>
    (i.environment === "producao" ? 2 : 0) + (i.environment === "producao" && i.status === "authorized" ? 2 : 0);
  const pick = (list: any[]): DocInvoice | null => {
    const best = [...list].sort((a, b) => rank(b) - rank(a))[0];
    if (!best) return null;
    const { order_id: _o, quote_id: _q, created_at: _c, ...rest } = best;
    return rest as DocInvoice;
  };

  const result: Record<
    string,
    { emit: { type: DocType; id: string }; invoice: DocInvoice | null }
  > = {};
  for (const id of orderIds) {
    result[`order:${id}`] = {
      emit: { type: "order", id },
      invoice: pick(invoices.filter((i) => i.order_id === id)),
    };
  }
  for (const id of quoteIds) {
    const orderId = quoteOrder.get(id);
    result[`quote:${id}`] = {
      emit: orderId ? { type: "order", id: orderId } : { type: "quote", id },
      invoice: pick(invoices.filter((i) => i.quote_id === id || (orderId && i.order_id === orderId))),
    };
  }
  return result;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Status do serviço da SEFAZ (cStat 107 = em operação) e certificado do relay. */
export async function sefazHealth() {
  const db = await admin();
  const config = await loadIssuer(db);
  const env = envOf(config);
  const cert = await sefaz.certificado();
  const r = await sefaz.status(
    env,
    consStatServXml(tpAmbOf(env), UF_CODE[String(config.address_state).toUpperCase()]),
  );
  return {
    environment: env,
    certificate: cert,
    cStat: xmlTag(r.result!, "cStat"),
    xMotivo: xmlTag(r.result!, "xMotivo"),
    tMed: xmlTag(r.result!, "tMed"),
  };
}
