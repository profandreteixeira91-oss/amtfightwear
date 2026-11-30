/**
 * Cliente da API da Nuvem Fiscal (NF-e modelo 55).
 *
 * Segredos do servidor (`.env.local` ou segredos da Cloudflare, nunca `VITE_`):
 *   NUVEM_FISCAL_CLIENT_ID, NUVEM_FISCAL_CLIENT_SECRET
 *   NUVEM_FISCAL_API_URL (opcional) — padrão https://api.nuvemfiscal.com.br;
 *     use https://api.sandbox.nuvemfiscal.com.br com credenciais de sandbox.
 *
 * O ambiente da SEFAZ (homologação/produção) vai em cada documento (`ambiente`),
 * vindo da configuração do emitente.
 */

const AUTH_URL = "https://auth.nuvemfiscal.com.br/oauth/token";
const SCOPES = "empresa nfe cep";

export type NuvemDfe = {
  id: string;
  ambiente: "homologacao" | "producao";
  status: "pendente" | "autorizado" | "rejeitado" | "denegado" | "encerrado" | "cancelado" | "erro";
  referencia?: string | null;
  numero?: number | null;
  serie?: number | null;
  chave?: string | null;
  valor_total?: number | null;
  autorizacao?: {
    codigo_status?: number | null;
    motivo_status?: string | null;
    numero_protocolo?: string | null;
    mensagem?: string | null;
  } | null;
};

export class NuvemFiscalError extends Error {
  constructor(
    message: string,
    public status: number,
    public details?: unknown,
  ) {
    super(message);
  }
}

export function nuvemFiscalConfigured(): boolean {
  return !!(process.env.NUVEM_FISCAL_CLIENT_ID && process.env.NUVEM_FISCAL_CLIENT_SECRET);
}

const apiUrl = () =>
  (process.env.NUVEM_FISCAL_API_URL || "https://api.nuvemfiscal.com.br").replace(/\/+$/, "");

let cachedToken: { value: string; expiresAt: number } | null = null;

async function token(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) return cachedToken.value;
  const id = process.env.NUVEM_FISCAL_CLIENT_ID;
  const secret = process.env.NUVEM_FISCAL_CLIENT_SECRET;
  if (!id || !secret) {
    throw new NuvemFiscalError(
      "Nuvem Fiscal não configurada: defina NUVEM_FISCAL_CLIENT_ID e NUVEM_FISCAL_CLIENT_SECRET nos segredos do servidor.",
      0,
    );
  }
  const res = await fetch(AUTH_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: id,
      client_secret: secret,
      scope: SCOPES,
    }),
  });
  const body: any = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    throw new NuvemFiscalError(
      `Falha ao autenticar na Nuvem Fiscal (${res.status}): ${body.error_description || body.error || "credenciais recusadas"}`,
      res.status,
      body,
    );
  }
  cachedToken = {
    value: body.access_token,
    expiresAt: Date.now() + Number(body.expires_in || 3600) * 1000,
  };
  return cachedToken.value;
}

/** Mensagem legível de um erro da API (formato `{ error: { message, errors[] } }`). */
function errorMessage(status: number, body: any): string {
  const e = body?.error ?? body;
  const parts: string[] = [];
  if (e?.message) parts.push(String(e.message));
  if (Array.isArray(e?.errors)) {
    for (const it of e.errors.slice(0, 8)) {
      const msg = it?.message || it?.description || JSON.stringify(it);
      parts.push(it?.field ? `${it.field}: ${msg}` : msg);
    }
  }
  return parts.length ? parts.join(" · ") : `Erro ${status} na Nuvem Fiscal`;
}

async function call<T = any>(
  method: "GET" | "POST" | "PUT",
  path: string,
  opts: { json?: unknown; accept?: "json" | "binary" | "text" } = {},
): Promise<T> {
  const res = await fetch(`${apiUrl()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await token()}`,
      ...(opts.json !== undefined ? { "Content-Type": "application/json" } : {}),
      Accept:
        opts.accept === "binary"
          ? "*/*"
          : opts.accept === "text"
            ? "text/plain, application/xml, */*"
            : "application/json",
    },
    body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
  });
  if (!res.ok) {
    const body = await res
      .json()
      .catch(async () => ({ message: await res.text().catch(() => "") }));
    throw new NuvemFiscalError(errorMessage(res.status, body), res.status, body);
  }
  if (opts.accept === "binary") return new Uint8Array(await res.arrayBuffer()) as T;
  if (opts.accept === "text") return (await res.text()) as T;
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const enc = encodeURIComponent;

export const nuvemFiscal = {
  // ---------- empresa ----------
  getEmpresa: (cnpj: string) => call("GET", `/empresas/${enc(cnpj)}`),
  createEmpresa: (body: unknown) => call("POST", "/empresas", { json: body }),
  updateEmpresa: (cnpj: string, body: unknown) =>
    call("PUT", `/empresas/${enc(cnpj)}`, { json: body }),
  setNfeConfig: (cnpj: string, body: { CRT: number; ambiente: "homologacao" | "producao" }) =>
    call("PUT", `/empresas/${enc(cnpj)}/nfe`, { json: body }),
  uploadCertificado: (cnpj: string, certificadoBase64: string, password: string) =>
    call<{
      serial_number?: string;
      issuer_name?: string;
      subject_name?: string;
      not_valid_before?: string;
      not_valid_after?: string;
      cpf_cnpj?: string;
      thumbprint?: string;
    }>("PUT", `/empresas/${enc(cnpj)}/certificado`, {
      json: { certificado: certificadoBase64, password },
    }),
  getCertificado: (cnpj: string) => call("GET", `/empresas/${enc(cnpj)}/certificado`),

  // ---------- NF-e ----------
  emitir: (body: unknown) => call<NuvemDfe>("POST", "/nfe", { json: body }),
  consultar: (id: string) => call<NuvemDfe>("GET", `/nfe/${enc(id)}`),
  sincronizar: (id: string) => call("POST", `/nfe/${enc(id)}/sincronizar`, { json: {} }),
  pdf: (id: string) =>
    call<Uint8Array>("GET", `/nfe/${enc(id)}/pdf?logotipo=true`, { accept: "binary" }),
  xml: (id: string) => call<string>("GET", `/nfe/${enc(id)}/xml`, { accept: "text" }),
  cancelar: (id: string, justificativa: string) =>
    call<{ status?: string; motivo_status?: string; numero_protocolo?: string }>(
      "POST",
      `/nfe/${enc(id)}/cancelamento`,
      { json: { justificativa } },
    ),
  enviarEmail: (id: string) => call("POST", `/nfe/${enc(id)}/email`, { json: {} }),
  previaXml: (body: unknown) =>
    call<string>("POST", "/nfe/previa/xml", { json: body, accept: "text" }),
  statusSefaz: (cnpj: string) =>
    call<{
      codigo_status?: number;
      motivo_status?: string;
      ambiente?: string;
      autorizador?: string;
    }>("GET", `/nfe/sefaz/status?cpf_cnpj=${enc(cnpj)}`),

  // ---------- CEP ----------
  cep: (cep: string) =>
    call<{
      codigo_ibge?: string;
      municipio?: string;
      uf?: string;
      bairro?: string;
      logradouro?: string;
    }>("GET", `/cep/${enc(cep.replace(/\D/g, ""))}`),
};

/** Status do documento na Nuvem Fiscal → `invoice_status` do banco. */
export function mapDfeStatus(
  s: NuvemDfe["status"] | string | null | undefined,
): "pending" | "authorized" | "rejected" | "denied" | "cancelled" | "error" {
  switch (s) {
    case "autorizado":
      return "authorized";
    case "rejeitado":
      return "rejected";
    case "denegado":
      return "denied";
    case "cancelado":
      return "cancelled";
    case "erro":
      return "error";
    default:
      return "pending";
  }
}
