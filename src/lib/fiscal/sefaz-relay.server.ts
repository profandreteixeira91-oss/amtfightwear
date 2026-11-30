/**
 * Cliente da Edge Function `nfe-sefaz` (Supabase), que guarda o certificado A1,
 * assina e transmite à SEFAZ. Ver `supabase/functions/nfe-sefaz/index.ts`.
 *
 * Segredo do servidor (Cloudflare e `.env.local`, nunca `VITE_`):
 *   NFE_RELAY_SECRET — o mesmo valor configurado na função.
 * Opcional: NFE_RELAY_URL (padrão: `${SUPABASE_URL}/functions/v1/nfe-sefaz`).
 */
import type { NfeEnvironment } from "./nfe-payload";

export class SefazRelayError extends Error {
  constructor(
    message: string,
    /** true = a mensagem pode ter chegado à SEFAZ (consultar antes de repetir). */
    public maybeDelivered: boolean,
    public signed: string | null = null,
  ) {
    super(message);
  }
}

export type RelayResult = {
  httpStatus: number;
  result: string | null;
  signed: string | null;
  raw?: string;
  ms?: number;
};

export function relayConfigured(): boolean {
  return (
    !!process.env.NFE_RELAY_SECRET && !!(process.env.NFE_RELAY_URL || process.env.SUPABASE_URL)
  );
}

function relayUrl(): string {
  if (process.env.NFE_RELAY_URL) return process.env.NFE_RELAY_URL;
  return `${String(process.env.SUPABASE_URL).replace(/\/+$/, "")}/functions/v1/nfe-sefaz`;
}

async function call(body: Record<string, unknown>): Promise<any> {
  if (!relayConfigured()) {
    throw new SefazRelayError(
      "Integração com a SEFAZ não configurada: defina NFE_RELAY_SECRET no servidor.",
      false,
    );
  }
  let res: Response;
  try {
    res = await fetch(relayUrl(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-nfe-relay-secret": String(process.env.NFE_RELAY_SECRET),
      },
      body: JSON.stringify(body),
    });
  } catch (e: any) {
    const sending =
      body.action === "autorizacao" || body.action === "evento" || body.action === "inutilizacao";
    throw new SefazRelayError(`Sem conexão com o serviço fiscal: ${e?.message ?? e}`, sending);
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new SefazRelayError(
      data.error || `Serviço fiscal respondeu ${res.status}`,
      res.status === 502,
      data.signed ?? null,
    );
  }
  return data;
}

const RESULT_ERROR = (r: RelayResult) =>
  new SefazRelayError(
    `SEFAZ respondeu HTTP ${r.httpStatus} sem retorno da NF-e${
      r.raw
        ? `: ${r.raw
            .replace(/<[^>]+>/g, " ")
            .replace(/\s+/g, " ")
            .slice(0, 300)}`
        : ""
    }`,
    true,
    r.signed,
  );

async function send(
  action: string,
  ambiente: NfeEnvironment,
  xml: string,
  extra: Record<string, unknown> = {},
) {
  const r: RelayResult = await call({ action, ambiente, xml, ...extra });
  if (!r.result) throw RESULT_ERROR(r);
  return r;
}

export const sefaz = {
  certificado: async () =>
    (await call({ action: "certificado" })).certificate as {
      subject: string;
      issuer: string;
      serial: string;
      validFrom: string;
      validTo: string;
      cnpj: string | null;
    },
  status: (ambiente: NfeEnvironment, xml: string) => send("status", ambiente, xml),
  consulta: (ambiente: NfeEnvironment, xml: string) => send("consulta", ambiente, xml),
  retAutorizacao: (ambiente: NfeEnvironment, xml: string) => send("retAutorizacao", ambiente, xml),
  autorizar: (ambiente: NfeEnvironment, nfeXml: string, idLote: string) =>
    send("autorizacao", ambiente, nfeXml, { idLote }),
  evento: (ambiente: NfeEnvironment, eventoXml: string, idLote: string) =>
    send("evento", ambiente, eventoXml, { idLote }),
  inutilizar: (ambiente: NfeEnvironment, inutXml: string) =>
    send("inutilizacao", ambiente, inutXml),
};
