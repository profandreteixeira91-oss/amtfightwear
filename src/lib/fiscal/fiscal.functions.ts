import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireStoreOwner } from "@/lib/auth/owner-middleware";

/**
 * Emitente, certificado e situação do módulo fiscal (NF-e direto na SEFAZ).
 *
 * A loja tem um só emitente: as tabelas fiscais são lidas/escritas com o
 * cliente admin depois de `requireStoreOwner` (o RLS delas é por `owner_id`).
 * O certificado A1 fica só na Edge Function `nfe-sefaz` (segredos do Supabase);
 * aqui só se leem os dados públicos dele.
 */

const admin = async () =>
  (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
const relay = () => import("./sefaz-relay.server");

const onlyDigits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");

async function loadConfig(db: any) {
  const { data } = await db
    .from("fiscal_issuer_config")
    .select("*")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ?? null;
}

async function relayCertificate() {
  const { relayConfigured, sefaz } = await relay();
  if (!relayConfigured()) return { configured: false as const, certificate: null, error: null };
  try {
    return { configured: true as const, certificate: await sefaz.certificado(), error: null };
  } catch (e: any) {
    return { configured: true as const, certificate: null, error: String(e?.message ?? e) };
  }
}

export const getFiscalStatus = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async () => {
    const db = await admin();
    const config = await loadConfig(db);
    const cert = await relayCertificate();

    const { count: pendingCount } = await db
      .from("fiscal_invoices")
      .select("*", { count: "exact", head: true })
      .in("status", ["pending", "rejected", "error"]);

    const monthStart = new Date();
    monthStart.setUTCDate(1);
    monthStart.setUTCHours(3, 0, 0, 0);
    const { count: totalMonth } = await db
      .from("fiscal_invoices")
      .select("*", { count: "exact", head: true })
      .gte("issue_date", monthStart.toISOString())
      .eq("status", "authorized");

    const validTo = cert.certificate?.validTo ?? null;
    const daysRemaining = validTo
      ? Math.ceil((new Date(validTo).getTime() - Date.now()) / 86_400_000)
      : 0;
    const cnpjMatches =
      !!cert.certificate?.cnpj && cert.certificate.cnpj === onlyDigits(config?.cnpj);

    return {
      provider_configured: cert.configured,
      certificate_valid: !!cert.certificate && daysRemaining > 0 && cnpjMatches,
      certificate: cert.certificate,
      certificate_error:
        cert.error ??
        (cert.certificate && !cnpjMatches
          ? `O certificado é do CNPJ ${cert.certificate.cnpj ?? "?"}, diferente do emitente.`
          : null),
      expires_at: validTo,
      environment: (config?.environment as string) || "homologacao",
      pending_notes: pendingCount || 0,
      total_issued_month: totalMonth || 0,
      days_remaining: daysRemaining,
      issuer_name: (config?.razao_social as string) || "Não configurado",
      config: config || null,
    };
  });

export const getFiscalInvoices = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async () => {
    const db = await admin();
    const { data } = await db
      .from("fiscal_invoices")
      .select(
        "id, invoice_number, series, status, access_key, protocol, total_amount, recipient_name, recipient_document, issue_date, error_message, order_id, quote_id, provider, provider_id, environment, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(100);
    return (data || []) as any[];
  });

export const saveFiscalConfig = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((data: unknown) =>
    z
      .object({
        razao_social: z.string().trim().min(2),
        nome_fantasia: z.string().trim().optional().nullable(),
        cnpj: z.string().refine((v) => v.replace(/\D/g, "").length === 14, "CNPJ inválido."),
        inscricao_estadual: z.string().trim().min(2, "Informe a inscrição estadual."),
        regime_tributario: z.coerce
          .number()
          .int()
          .refine((v) => [1, 2, 3, 4].includes(v), "Escolha o regime tributário (CRT)."),
        environment: z.enum(["homologacao", "producao"]),
        address: z.object({
          street: z.string().trim().min(2),
          number: z.string().trim().min(1),
          complement: z.string().trim().optional().nullable(),
          neighborhood: z.string().trim().min(2),
          city: z.string().trim().min(2),
          state: z.string().trim().length(2),
          zip: z.string().refine((v) => v.replace(/\D/g, "").length === 8, "CEP inválido."),
          city_code: z
            .string()
            .refine((v) => v.replace(/\D/g, "").length === 7, "Código IBGE do município inválido."),
        }),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const db = await admin();
    const current = await loadConfig(db);
    const row = {
      owner_id: current?.owner_id ?? context.userId,
      razao_social: data.razao_social,
      nome_fantasia: data.nome_fantasia || null,
      cnpj: data.cnpj.replace(/\D/g, ""),
      inscricao_estadual: data.inscricao_estadual.replace(/\D/g, ""),
      regime_tributario: data.regime_tributario,
      environment: data.environment,
      address_street: data.address.street,
      address_number: data.address.number,
      address_complement: data.address.complement || null,
      address_neighborhood: data.address.neighborhood,
      address_city_name: data.address.city,
      address_state: data.address.state.toUpperCase(),
      address_zip: data.address.zip.replace(/\D/g, ""),
      address_city_code: data.address.city_code.replace(/\D/g, ""),
      updated_at: new Date().toISOString(),
    };
    const { error } = current
      ? await db.from("fiscal_issuer_config").update(row).eq("id", current.id)
      : await db.from("fiscal_issuer_config").insert(row);
    if (error) throw new Error(error.message);
    return { success: true, provider: null as string | null };
  });

/**
 * Diagnóstico do fluxo: emitente, relay, certificado e SEFAZ (status do serviço).
 * Não emite nada.
 */
export const checkFiscalSetup = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .handler(async () => {
    const db = await admin();
    const { relayConfigured } = await relay();
    const steps: { label: string; ok: boolean; detail: string }[] = [];
    const config = await loadConfig(db);
    const crtOk = !!config && [1, 2, 3, 4].includes(Number(config.regime_tributario));

    steps.push({
      label: "Emitente cadastrado",
      ok: crtOk,
      detail: !config
        ? "Cadastre o emitente."
        : crtOk
          ? `${config.razao_social} · ${config.address_city_name}/${config.address_state}`
          : "Escolha o regime tributário (CRT) do emitente.",
    });
    steps.push({
      label: "Serviço fiscal (relay)",
      ok: relayConfigured(),
      detail: relayConfigured()
        ? "Configurado no servidor."
        : "Defina NFE_RELAY_SECRET nos segredos do servidor (e na função nfe-sefaz).",
    });

    if (config && relayConfigured()) {
      const cert = await relayCertificate();
      const c = cert.certificate;
      const valid = !!c && new Date(c.validTo) > new Date();
      const sameCnpj = !!c && c.cnpj === onlyDigits(config.cnpj);
      steps.push({
        label: "Certificado A1",
        ok: valid && sameCnpj,
        detail: !c
          ? `Não configurado na função nfe-sefaz${cert.error ? ` (${cert.error})` : ""}.`
          : !sameCnpj
            ? `É do CNPJ ${c.cnpj ?? "?"}, diferente do emitente.`
            : `${c.subject} · válido até ${new Date(c.validTo).toLocaleDateString("pt-BR")}`,
      });
      if (c) {
        try {
          const { sefazHealth } = await import("./nfe-service.server");
          const h = await sefazHealth();
          steps.push({
            label: "SEFAZ (SVRS)",
            ok: h.cStat === "107",
            detail:
              `${h.cStat ?? ""} ${h.xMotivo ?? ""} (${h.environment === "producao" ? "produção" : "homologação"})`.trim(),
          });
        } catch (e: any) {
          steps.push({ label: "SEFAZ (SVRS)", ok: false, detail: e.message });
        }
      }
    }
    return { ok: steps.every((s) => s.ok), steps };
  });

export const fetchCompanyByCnpj = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .validator((data: unknown) => z.object({ cnpj: z.string() }).parse(data))
  .handler(async ({ data }) => {
    const cleanCnpj = data.cnpj.replace(/\D/g, "");
    if (cleanCnpj.length !== 14) throw new Error("CNPJ inválido");

    try {
      const response = await fetch(`https://publica.cnpj.ws/cnpj/${cleanCnpj}`);
      if (!response.ok) {
        if (response.status === 429)
          throw new Error("Muitas requisições. Tente novamente em alguns segundos.");
        throw new Error("Não foi possível encontrar dados para este CNPJ.");
      }

      const body = await response.json();

      return {
        razao_social: body.razao_social,
        cnpj: body.cnpj,
        inscricao_estadual:
          body.estabelecimento?.inscricoes_estaduais?.[0]?.inscricao_estadual || "",
        address: {
          street: `${body.estabelecimento.tipo_logradouro} ${body.estabelecimento.logradouro}`,
          number: body.estabelecimento.numero,
          neighborhood: body.estabelecimento.bairro,
          city: body.estabelecimento.cidade.nome,
          state: body.estabelecimento.estado.sigla,
          zip: body.estabelecimento.cep,
          city_code: body.estabelecimento.cidade.ibge_id?.toString() || "",
        },
      };
    } catch (err: any) {
      console.error("CNPJ Lookup Error:", err);
      throw new Error(err.message || "Erro ao buscar dados do CNPJ");
    }
  });
