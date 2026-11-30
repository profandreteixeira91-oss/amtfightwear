import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireStoreOwner } from "@/lib/auth/owner-middleware";

/**
 * Emitente, certificado e situação do módulo fiscal.
 *
 * A loja tem um só emitente: as tabelas fiscais são lidas/escritas com o
 * cliente admin depois de `requireStoreOwner` (o RLS delas é por `owner_id`,
 * o que escondia o emitente de outro dono logado).
 */

const admin = async () =>
  (await import("@/integrations/supabase/client.server")).supabaseAdmin as any;
const nf = () => import("./nuvem-fiscal.server");

/**
 * Interface para os dados do certificado digital
 */
export interface CertificateInfo {
  id: string;
  subject_name: string;
  issuer_name: string;
  serial_number: string;
  valid_from: string;
  valid_to: string;
  cnpj: string;
  status: "active" | "expired" | "revoked";
  days_remaining: number;
}

async function loadConfig(db: any) {
  const { data } = await db
    .from("fiscal_issuer_config")
    .select("*")
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  return data ?? null;
}

const onlyDigits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");

async function activeCertificate(db: any, cnpj: string | null) {
  const { data } = await db
    .from("fiscal_certificates")
    .select("*")
    .eq("status", "active")
    .order("valid_to", { ascending: false });
  const list = (data as any[]) || [];
  return list.find((c) => onlyDigits(c.cnpj) === onlyDigits(cnpj)) ?? null;
}

export const getFiscalStatus = createServerFn({ method: "GET" })
  .middleware([requireStoreOwner])
  .handler(async () => {
    const db = await admin();
    const { nuvemFiscalConfigured } = await nf();
    const config = await loadConfig(db);
    const certificate = config ? await activeCertificate(db, config.cnpj) : null;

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

    const daysRemaining = certificate
      ? Math.ceil((new Date(certificate.valid_to).getTime() - Date.now()) / 86_400_000)
      : 0;

    return {
      provider_configured: nuvemFiscalConfigured(),
      certificate_valid: !!certificate && daysRemaining > 0,
      certificate: certificate
        ? {
            subject_name: certificate.subject_name,
            issuer_name: certificate.issuer_name,
            valid_to: certificate.valid_to,
          }
        : null,
      expires_at: certificate?.valid_to || null,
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

/**
 * Envia o certificado A1 (.pfx/.p12) para a Nuvem Fiscal, que o guarda e assina
 * as notas. Aqui ficam só os metadados devolvidos (titular, emissor, validade);
 * o arquivo e a senha não são gravados no banco.
 */
export const uploadCertificate = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .validator((data: unknown) =>
    z
      .object({
        file_base64: z.string().min(100, "Arquivo do certificado inválido."),
        password: z.string().min(1, "Informe a senha do certificado."),
      })
      .parse(data),
  )
  .handler(async ({ data, context }) => {
    const db = await admin();
    const { nuvemFiscal, nuvemFiscalConfigured } = await nf();
    if (!nuvemFiscalConfigured()) {
      throw new Error(
        "Configure a Nuvem Fiscal nos segredos do servidor antes de enviar o certificado.",
      );
    }
    const config = await loadConfig(db);
    if (!config) throw new Error("Salve os dados do emitente antes de enviar o certificado.");
    const cnpj = onlyDigits(config.cnpj);

    await syncEmpresa(config, context);
    const cert = await nuvemFiscal.uploadCertificado(cnpj, data.file_base64, data.password);
    if (cert.cpf_cnpj && onlyDigits(cert.cpf_cnpj) !== cnpj) {
      throw new Error(
        `O certificado é do CNPJ ${cert.cpf_cnpj}, diferente do emitente (${config.cnpj}).`,
      );
    }

    await db.from("fiscal_certificates").update({ status: "revoked" }).eq("status", "active");
    const { error } = await db.from("fiscal_certificates").insert({
      owner_id: context.userId,
      subject_name: cert.subject_name ?? config.razao_social,
      issuer_name: cert.issuer_name ?? "",
      serial_number: cert.serial_number ?? cert.thumbprint ?? "",
      valid_from: cert.not_valid_before ?? new Date().toISOString(),
      valid_to: cert.not_valid_after,
      cnpj,
      status: "active",
    });
    if (error) throw new Error(error.message);

    return {
      success: true,
      message: `Certificado de ${cert.subject_name ?? config.razao_social} válido até ${
        cert.not_valid_after ? new Date(cert.not_valid_after).toLocaleDateString("pt-BR") : "—"
      }.`,
    };
  });

/** Cadastra/atualiza a empresa e a configuração de NF-e na Nuvem Fiscal. */
async function syncEmpresa(config: any, context: { userId: string; claims?: any }) {
  const { nuvemFiscal, NuvemFiscalError } = await nf();
  const cnpj = onlyDigits(config.cnpj);
  const empresa = {
    cpf_cnpj: cnpj,
    nome_razao_social: config.razao_social,
    ...(config.nome_fantasia ? { nome_fantasia: config.nome_fantasia } : {}),
    inscricao_estadual: onlyDigits(config.inscricao_estadual),
    email:
      (context.claims?.email as string) ||
      process.env.FISCAL_CONTACT_EMAIL ||
      "contato@amtfightwear.com.br",
    endereco: {
      logradouro: config.address_street,
      numero: config.address_number || "S/N",
      ...(config.address_complement ? { complemento: config.address_complement } : {}),
      bairro: config.address_neighborhood,
      codigo_municipio: onlyDigits(config.address_city_code),
      cidade: config.address_city_name,
      uf: config.address_state,
      cep: onlyDigits(config.address_zip),
    },
  };
  try {
    await nuvemFiscal.getEmpresa(cnpj);
    await nuvemFiscal.updateEmpresa(cnpj, empresa);
  } catch (e: any) {
    if (e instanceof NuvemFiscalError && e.status === 404) await nuvemFiscal.createEmpresa(empresa);
    else throw e;
  }
  const crt = Number(config.regime_tributario);
  if ([1, 2, 3, 4].includes(crt)) {
    await nuvemFiscal.setNfeConfig(cnpj, {
      CRT: crt,
      ambiente: config.environment === "producao" ? "producao" : "homologacao",
    });
  }
}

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
    const { data: saved, error } = current
      ? await db.from("fiscal_issuer_config").update(row).eq("id", current.id).select().single()
      : await db.from("fiscal_issuer_config").insert(row).select().single();
    if (error) throw new Error(error.message);

    const { nuvemFiscalConfigured } = await nf();
    let provider: string | null = null;
    if (nuvemFiscalConfigured()) {
      try {
        await syncEmpresa(saved, context as any);
        provider = "Empresa sincronizada com a Nuvem Fiscal.";
      } catch (e: any) {
        provider = `Dados salvos, mas a Nuvem Fiscal recusou a empresa: ${e.message}`;
      }
    }
    return { success: true, provider };
  });

/**
 * Diagnóstico do fluxo: credenciais, empresa, certificado e SEFAZ. Não emite nada.
 */
export const checkFiscalSetup = createServerFn({ method: "POST" })
  .middleware([requireStoreOwner])
  .handler(async () => {
    const db = await admin();
    const { nuvemFiscal, nuvemFiscalConfigured } = await nf();
    const steps: { label: string; ok: boolean; detail: string }[] = [];
    const config = await loadConfig(db);

    steps.push({
      label: "Emitente cadastrado",
      ok: !!config && [1, 2, 3, 4].includes(Number(config.regime_tributario)),
      detail: !config
        ? "Cadastre o emitente."
        : [1, 2, 3, 4].includes(Number(config.regime_tributario))
          ? `${config.razao_social} · ${config.address_city_name}/${config.address_state}`
          : "Escolha o regime tributário (CRT) do emitente.",
    });
    steps.push({
      label: "Credenciais da Nuvem Fiscal",
      ok: nuvemFiscalConfigured(),
      detail: nuvemFiscalConfigured()
        ? "Configuradas no servidor."
        : "Defina NUVEM_FISCAL_CLIENT_ID e NUVEM_FISCAL_CLIENT_SECRET nos segredos do servidor.",
    });

    if (config && nuvemFiscalConfigured()) {
      const cnpj = onlyDigits(config.cnpj);
      try {
        await nuvemFiscal.getEmpresa(cnpj);
        steps.push({ label: "Empresa na Nuvem Fiscal", ok: true, detail: "Cadastrada." });
      } catch (e: any) {
        steps.push({
          label: "Empresa na Nuvem Fiscal",
          ok: false,
          detail: `${e.message} — salve o emitente para cadastrar.`,
        });
      }
      try {
        const c: any = await nuvemFiscal.getCertificado(cnpj);
        const until = c?.not_valid_after ? new Date(c.not_valid_after) : null;
        steps.push({
          label: "Certificado A1",
          ok: !!until && until > new Date(),
          detail: until
            ? `${c.subject_name ?? ""} · válido até ${until.toLocaleDateString("pt-BR")}`
            : "Não enviado.",
        });
      } catch (e: any) {
        steps.push({ label: "Certificado A1", ok: false, detail: `Não enviado (${e.message}).` });
      }
      try {
        const s = await nuvemFiscal.statusSefaz(cnpj);
        steps.push({
          label: "SEFAZ",
          ok: s.codigo_status === 107,
          detail:
            `${s.codigo_status ?? ""} ${s.motivo_status ?? ""} (${config.environment === "producao" ? "produção" : "homologação"})`.trim(),
        });
      } catch (e: any) {
        steps.push({ label: "SEFAZ", ok: false, detail: e.message });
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
