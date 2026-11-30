/**
 * Fluxo real de NF-e (modelo 55) pela Nuvem Fiscal.
 *
 * As tabelas fiscais são da loja inteira (uma só empresa emitente): as funções
 * usam o cliente admin depois de `requireStoreOwner`, como os custos de produto,
 * em vez do RLS por `owner_id`.
 *
 * Regras:
 *  - Tudo é validado antes de reservar o número da nota (`buildNfePayload`).
 *  - Número rejeitado pela SEFAZ não é usado: a nova tentativa do mesmo pedido
 *    reaproveita o número. Nota em "erro" que chegou ao provedor precisa ser
 *    sincronizada antes (pode ter sido autorizada apesar da falha).
 *  - O status do pedido/orçamento não muda: a situação fiscal fica em
 *    `fiscal_invoices` (o pedido segue no fluxo de produção e envio).
 */
import { resolveItemsFiscal } from "./fiscal-resolve.server";
import { buildNfePayload, type NfeAddress, type NfeEnvironment } from "./nfe-payload";
import {
  mapDfeStatus,
  nuvemFiscal,
  nuvemFiscalConfigured,
  NuvemFiscalError,
  type NuvemDfe,
} from "./nuvem-fiscal.server";

const admin = async () =>
  (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;

const PAID_QUOTE_STATUSES = ["paid_100", "paid_50", "accepted"];

export type DocType = "order" | "quote";

const clean = (v: unknown) =>
  typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();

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

async function activeCertificate(db: any, cnpj: string) {
  const { data } = await db
    .from("fiscal_certificates")
    .select("*")
    .eq("status", "active")
    .order("valid_to", { ascending: false });
  const digits = cnpj.replace(/\D/g, "");
  return ((data as any[]) || []).find((c) => clean(c.cnpj).replace(/\D/g, "") === digits) ?? null;
}

/** Código IBGE do município: usa o que veio no endereço ou consulta o CEP. */
async function withCityCode(a: NfeAddress): Promise<NfeAddress> {
  if ((a.cityCode ?? "").replace(/\D/g, "").length === 7) return a;
  const cep = (a.zip ?? "").replace(/\D/g, "");
  if (cep.length !== 8) return a;
  try {
    const r = await nuvemFiscal.cep(cep);
    return {
      ...a,
      cityCode: r.codigo_ibge ?? null,
      cityName: a.cityName || r.municipio || null,
      uf: a.uf || r.uf || null,
    };
  } catch {
    return a;
  }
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

async function loadDoc(db: any, type: DocType, id: string): Promise<LoadedDoc> {
  if (type === "order") {
    const { data: o, error } = await db.from("store_orders").select("*").eq("id", id).maybeSingle();
    if (error || !o) throw new Error("Pedido não encontrado.");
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
  if (!PAID_QUOTE_STATUSES.includes(q.status)) {
    throw new Error("Só é possível emitir NF-e de orçamento aprovado/pago.");
  }
  const items = Array.isArray(q.items) ? q.items : [];
  return {
    label: `Orçamento ${q.quote_number ?? id.slice(0, 8)}`,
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

async function invoicesOf(db: any, type: DocType, id: string) {
  const { data } = await db
    .from("fiscal_invoices")
    .select("*")
    .eq(type === "order" ? "order_id" : "quote_id", id)
    .order("created_at", { ascending: false });
  return (data as any[]) || [];
}

/** Reserva o próximo número com controle otimista (dois cliques não pegam o mesmo número). */
async function allocateNumber(db: any, config: any): Promise<number> {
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

/** Monta e valida a NF-e de um pedido/orçamento sem transmitir nada. */
export async function prepareNfe(db: any, type: DocType, id: string, number = 1) {
  const config = await loadIssuer(db);
  const environment: NfeEnvironment =
    config.environment === "producao" ? "producao" : "homologacao";
  const doc = await loadDoc(db, type, id);

  const recipientAddress = await withCityCode(doc.customer.address);
  const issuerAddress = await withCityCode({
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

  const problems = [...built.problems];
  if (Math.abs(built.totals.vNF - doc.total) > 0.01 && built.problems.length === 0) {
    problems.push(
      `Total calculado da nota (R$ ${built.totals.vNF.toFixed(2)}) difere do total do ${type === "order" ? "pedido" : "orçamento"} (R$ ${doc.total.toFixed(2)}). Confira itens, frete e desconto.`,
    );
  }
  return { config, environment, doc, built, problems };
}

async function applyDfe(db: any, invoiceId: string, dfe: NuvemDfe) {
  const status = mapDfeStatus(dfe.status);
  const motivo = dfe.autorizacao?.motivo_status
    ? `${dfe.autorizacao.codigo_status ?? ""} ${dfe.autorizacao.motivo_status}`.trim()
    : null;
  const patch: any = {
    status,
    provider_id: dfe.id,
    access_key: dfe.chave ?? null,
    protocol: dfe.autorizacao?.numero_protocolo ?? null,
    error_message:
      status === "authorized" || status === "pending"
        ? null
        : motivo || `Status na Nuvem Fiscal: ${dfe.status}`,
    updated_at: new Date().toISOString(),
  };
  if (dfe.numero) patch.invoice_number = dfe.numero;
  if (status === "authorized") {
    try {
      patch.xml_content = await nuvemFiscal.xml(dfe.id);
    } catch {
      // O XML pode ser baixado depois; a autorização já está registrada.
    }
  }
  const { data, error } = await db
    .from("fiscal_invoices")
    .update(patch)
    .eq("id", invoiceId)
    .select()
    .single();
  if (error) throw new Error(`Nota processada, mas houve erro ao salvar: ${error.message}`);
  return data;
}

export async function emitNfe(type: DocType, id: string, userId: string) {
  if (!nuvemFiscalConfigured()) {
    throw new Error(
      "Emissão indisponível: a Nuvem Fiscal ainda não foi configurada nos segredos do servidor.",
    );
  }
  const db = await admin();

  const previous = await invoicesOf(db, type, id);
  const blocking = previous.find((i) => i.status === "authorized" || i.status === "pending");
  if (blocking) {
    throw new Error(
      blocking.status === "authorized"
        ? `Este ${type === "order" ? "pedido" : "orçamento"} já tem a NF-e nº ${blocking.invoice_number} autorizada.`
        : `A NF-e nº ${blocking.invoice_number} deste ${type === "order" ? "pedido" : "orçamento"} ainda está em processamento. Use "Atualizar" no histórico.`,
    );
  }
  const unsynced = previous.find((i) => i.status === "error" && i.provider_id);
  if (unsynced) {
    throw new Error(
      `A NF-e nº ${unsynced.invoice_number} teve erro de transmissão e pode ter sido autorizada. Use "Atualizar" no histórico antes de emitir de novo.`,
    );
  }

  // 1) Valida com número provisório: nada é reservado se faltar dado.
  const pre = await prepareNfe(db, type, id);
  if (pre.problems.length)
    throw new Error(`Corrija antes de emitir:\n• ${pre.problems.join("\n• ")}`);

  const cert = await activeCertificate(db, pre.config.cnpj);
  if (!cert)
    throw new Error("Envie o certificado digital A1 da empresa em Fiscal > Certificado A1.");
  if (new Date(cert.valid_to) < new Date())
    throw new Error("O certificado digital A1 está vencido.");

  // 2) Número: reaproveita o de uma tentativa rejeitada/não transmitida deste pedido.
  const reusable = previous.find(
    (i) => i.status === "rejected" || (i.status === "error" && !i.provider_id),
  );
  const number = reusable ? Number(reusable.invoice_number) : await allocateNumber(db, pre.config);

  const { built } = await prepareNfe(db, type, id, number);
  if (!built.body) throw new Error("Falha ao montar a NF-e.");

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
      provider: "nuvem_fiscal",
      environment: pre.environment,
    })
    .select()
    .single();
  if (insErr) throw new Error(`Erro ao registrar a nota: ${insErr.message}`);

  built.body.referencia = invoice.id;
  try {
    const dfe = await nuvemFiscal.emitir(built.body);
    const saved = await applyDfe(db, invoice.id, dfe);
    return { invoice: saved, status: saved.status as string };
  } catch (e: any) {
    const msg = e instanceof NuvemFiscalError ? e.message : String(e?.message ?? e);
    // 4xx = recusado pela validação da API: não chegou à SEFAZ, o número pode ser reaproveitado.
    const notTransmitted = e instanceof NuvemFiscalError && e.status >= 400 && e.status < 500;
    await db
      .from("fiscal_invoices")
      .update({
        status: notTransmitted ? "rejected" : "error",
        error_message: msg,
        updated_at: new Date().toISOString(),
      })
      .eq("id", invoice.id);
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
  if (!data.provider_id) throw new Error("Esta nota não foi transmitida à Nuvem Fiscal.");
  return data;
}

export async function refreshNfe(invoiceId: string) {
  const db = await admin();
  const inv = await loadInvoice(db, invoiceId);
  if (inv.status === "error") {
    try {
      await nuvemFiscal.sincronizar(inv.provider_id);
    } catch {
      // Segue com a consulta normal.
    }
  }
  const dfe = await nuvemFiscal.consultar(inv.provider_id);
  return applyDfe(db, invoiceId, dfe);
}

export async function nfeFile(invoiceId: string, kind: "pdf" | "xml") {
  const db = await admin();
  const inv = await loadInvoice(db, invoiceId);
  if (inv.status !== "authorized" && inv.status !== "cancelled")
    throw new Error("Só há DANFE/XML de nota autorizada.");
  const base = `nfe-${inv.invoice_number}-${inv.access_key ?? inv.id}`;
  if (kind === "xml") {
    const xml = inv.xml_content || (await nuvemFiscal.xml(inv.provider_id));
    return {
      filename: `${base}.xml`,
      mime: "application/xml",
      base64: toBase64(new TextEncoder().encode(xml)),
    };
  }
  const bytes = await nuvemFiscal.pdf(inv.provider_id);
  return { filename: `${base}.pdf`, mime: "application/pdf", base64: toBase64(bytes) };
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function cancelNfe(invoiceId: string, justificativa: string) {
  const db = await admin();
  const inv = await loadInvoice(db, invoiceId);
  if (inv.status !== "authorized") throw new Error("Só é possível cancelar nota autorizada.");
  const r = await nuvemFiscal.cancelar(inv.provider_id, justificativa);
  if (r?.status && r.status !== "registrado") {
    throw new Error(`Cancelamento não registrado pela SEFAZ: ${r.motivo_status ?? r.status}`);
  }
  const dfe = await nuvemFiscal.consultar(inv.provider_id);
  return applyDfe(db, invoiceId, dfe);
}

export async function emailNfe(invoiceId: string) {
  const db = await admin();
  const inv = await loadInvoice(db, invoiceId);
  if (inv.status !== "authorized") throw new Error("Só é possível enviar nota autorizada.");
  await nuvemFiscal.enviarEmail(inv.provider_id);
  return { ok: true };
}
