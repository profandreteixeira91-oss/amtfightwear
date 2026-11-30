/**
 * nfe-sefaz — assina e transmite NF-e da AMT Fight Wear direto à SEFAZ (SVRS).
 *
 * Por que aqui e não no Worker da loja: os webservices da SVRS exigem TLS mútuo
 * com o certificado A1 e usam certificado de servidor da ICP-Brasil; o fetch da
 * Cloudflare não aceita autoridade própria. O Deno do Supabase aceita
 * (`Deno.createHttpClient` com `caCerts`, `cert` e `key`).
 *
 * Segurança:
 *  - O certificado A1 e a chave privada só existem nos segredos desta função
 *    (NFE_CERT_PEM, NFE_CERT_KEY_PEM). A loja nunca os vê.
 *  - Só aceita chamadas com `x-nfe-relay-secret` = NFE_RELAY_SECRET (servidor da loja).
 *  - Só assina mensagens fiscais do próprio CNPJ do certificado.
 *
 * Deploy: npx supabase functions deploy nfe-sefaz --project-ref gudjmkiyprgwgxmzbgji --use-api --no-verify-jwt
 */
import { X509Certificate } from "node:crypto";
import { ICP_BRASIL_ROOTS } from "./icp-brasil.ts";
import { signElement } from "./xmldsig.ts";

const NFE_NS = "http://www.portalfiscal.inf.br/nfe";

type Ambiente = "homologacao" | "producao";
type Autorizador = "SVRS" | "SVCAN";
type Action =
  | "status"
  | "consulta"
  | "autorizacao"
  | "retAutorizacao"
  | "evento"
  | "inutilizacao"
  | "certificado";

const URLS: Record<Autorizador, Record<Ambiente, Record<string, string>>> = {
  SVRS: {
    homologacao: {
      NFeStatusServico4:
        "https://nfe-homologacao.svrs.rs.gov.br/ws/NfeStatusServico/NfeStatusServico4.asmx",
      NFeAutorizacao4:
        "https://nfe-homologacao.svrs.rs.gov.br/ws/NfeAutorizacao/NFeAutorizacao4.asmx",
      NFeRetAutorizacao4:
        "https://nfe-homologacao.svrs.rs.gov.br/ws/NfeRetAutorizacao/NFeRetAutorizacao4.asmx",
      NFeConsultaProtocolo4:
        "https://nfe-homologacao.svrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx",
      NFeRecepcaoEvento4:
        "https://nfe-homologacao.svrs.rs.gov.br/ws/recepcaoevento/recepcaoevento4.asmx",
      NFeInutilizacao4:
        "https://nfe-homologacao.svrs.rs.gov.br/ws/nfeinutilizacao/nfeinutilizacao4.asmx",
    },
    producao: {
      NFeStatusServico4: "https://nfe.svrs.rs.gov.br/ws/NfeStatusServico/NfeStatusServico4.asmx",
      NFeAutorizacao4: "https://nfe.svrs.rs.gov.br/ws/NfeAutorizacao/NFeAutorizacao4.asmx",
      NFeRetAutorizacao4: "https://nfe.svrs.rs.gov.br/ws/NfeRetAutorizacao/NFeRetAutorizacao4.asmx",
      NFeConsultaProtocolo4: "https://nfe.svrs.rs.gov.br/ws/NfeConsulta/NfeConsulta4.asmx",
      NFeRecepcaoEvento4: "https://nfe.svrs.rs.gov.br/ws/recepcaoevento/recepcaoevento4.asmx",
      NFeInutilizacao4: "https://nfe.svrs.rs.gov.br/ws/nfeinutilizacao/nfeinutilizacao4.asmx",
    },
  },
  // Contingência de AL (SVC-AN). Só autorização, consulta, status e eventos.
  SVCAN: {
    homologacao: {
      NFeStatusServico4:
        "https://hom.sefazvirtual.fazenda.gov.br/NFeStatusServico4/NFeStatusServico4.asmx",
      NFeAutorizacao4:
        "https://hom.sefazvirtual.fazenda.gov.br/NFeAutorizacao4/NFeAutorizacao4.asmx",
      NFeRetAutorizacao4:
        "https://hom.sefazvirtual.fazenda.gov.br/NFeRetAutorizacao4/NFeRetAutorizacao4.asmx",
      NFeConsultaProtocolo4:
        "https://hom.sefazvirtual.fazenda.gov.br/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx",
      NFeRecepcaoEvento4:
        "https://hom.sefazvirtual.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx",
    },
    producao: {
      NFeStatusServico4:
        "https://www.sefazvirtual.fazenda.gov.br/NFeStatusServico4/NFeStatusServico4.asmx",
      NFeAutorizacao4:
        "https://www.sefazvirtual.fazenda.gov.br/NFeAutorizacao4/NFeAutorizacao4.asmx",
      NFeRetAutorizacao4:
        "https://www.sefazvirtual.fazenda.gov.br/NFeRetAutorizacao4/NFeRetAutorizacao4.asmx",
      NFeConsultaProtocolo4:
        "https://www.sefazvirtual.fazenda.gov.br/NFeConsultaProtocolo4/NFeConsultaProtocolo4.asmx",
      NFeRecepcaoEvento4:
        "https://www.sefazvirtual.fazenda.gov.br/NFeRecepcaoEvento4/NFeRecepcaoEvento4.asmx",
    },
  },
};

const SERVICE: Record<Exclude<Action, "certificado">, { ws: string; op: string }> = {
  status: { ws: "NFeStatusServico4", op: "nfeStatusServicoNF" },
  consulta: { ws: "NFeConsultaProtocolo4", op: "nfeConsultaNF" },
  autorizacao: { ws: "NFeAutorizacao4", op: "nfeAutorizacaoLote" },
  retAutorizacao: { ws: "NFeRetAutorizacao4", op: "nfeRetAutorizacaoLote" },
  evento: { ws: "NFeRecepcaoEvento4", op: "nfeRecepcaoEvento" },
  inutilizacao: { ws: "NFeInutilizacao4", op: "nfeInutilizacaoNF" },
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

function certificateInfo(certPem: string) {
  const x = new X509Certificate(certPem);
  // Certificado e-CNPJ: o CNPJ vem no CN ("RAZAO SOCIAL:12345678000190").
  const cnpj =
    x.subject.match(/CN=[^\n]*?:(\d{14})/)?.[1] ?? x.subject.match(/(\d{14})/)?.[1] ?? null;
  return {
    subject: x.subject.match(/CN=([^\n]+)/)?.[1] ?? x.subject,
    issuer: x.issuer.match(/CN=([^\n]+)/)?.[1] ?? x.issuer,
    serial: x.serialNumber,
    validFrom: new Date(x.validFrom).toISOString(),
    validTo: new Date(x.validTo).toISOString(),
    cnpj,
  };
}

let client: Deno.HttpClient | null = null;
function httpClient(certPem: string, keyPem: string): Deno.HttpClient {
  if (!client)
    client = Deno.createHttpClient({
      caCerts: ICP_BRASIL_ROOTS,
      cert: certPem,
      key: keyPem,
    } as any);
  return client;
}

function envelope(ws: string, msg: string) {
  return (
    `<?xml version="1.0" encoding="utf-8"?>` +
    `<soap12:Envelope xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:soap12="http://www.w3.org/2003/05/soap-envelope">` +
    `<soap12:Body><nfeDadosMsg xmlns="http://www.portalfiscal.inf.br/nfe/wsdl/${ws}">${msg}</nfeDadosMsg></soap12:Body></soap12:Envelope>`
  );
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return json(405, { error: "Use POST." });
  const secret = Deno.env.get("NFE_RELAY_SECRET");
  const given = req.headers.get("x-nfe-relay-secret") ?? "";
  if (!secret || !safeEqual(given, secret)) return json(401, { error: "Não autorizado." });

  const certPem = Deno.env.get("NFE_CERT_PEM");
  const keyPem = Deno.env.get("NFE_CERT_KEY_PEM");
  if (!certPem || !keyPem)
    return json(503, {
      error: "Certificado A1 não configurado (NFE_CERT_PEM / NFE_CERT_KEY_PEM).",
    });

  let body: {
    action: Action;
    ambiente?: Ambiente;
    autorizador?: Autorizador;
    xml?: string;
    idLote?: string;
  };
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "JSON inválido." });
  }

  let cert;
  try {
    cert = certificateInfo(certPem);
  } catch (e) {
    return json(503, { error: `Certificado A1 ilegível: ${String(e)}` });
  }
  if (body.action === "certificado") return json(200, { certificate: cert });

  const service = SERVICE[body.action as Exclude<Action, "certificado">];
  if (!service) return json(400, { error: `Ação desconhecida: ${body.action}` });
  const ambiente: Ambiente = body.ambiente === "producao" ? "producao" : "homologacao";
  const autorizador: Autorizador = body.autorizador === "SVCAN" ? "SVCAN" : "SVRS";
  const url = URLS[autorizador][ambiente][service.ws];
  if (!url) return json(400, { error: `${service.ws} não existe no autorizador ${autorizador}.` });

  const xml = String(body.xml ?? "");
  if (!xml || xml.length > 2_000_000) return json(400, { error: "XML ausente ou grande demais." });
  const tpAmb = ambiente === "producao" ? "1" : "2";
  if (!xml.includes(`<tpAmb>${tpAmb}</tpAmb>`))
    return json(400, { error: "tpAmb do XML não confere com o ambiente." });

  // Só assina documentos do CNPJ do próprio certificado.
  const ownCnpj = (needle: string) =>
    !!cert.cnpj && xml.includes(needle.replace("{cnpj}", cert.cnpj));
  let signed: string | null = null;
  let msg = xml;
  try {
    if (body.action === "autorizacao") {
      if (!xml.startsWith(`<NFe xmlns="${NFE_NS}"><infNFe Id="NFe`))
        return json(400, { error: "Esperado <NFe>." });
      if (!ownCnpj("<emit><CNPJ>{cnpj}</CNPJ>"))
        return json(403, { error: "NF-e de CNPJ diferente do certificado." });
      signed = await signElement(xml, "infNFe", keyPem, certPem);
      const idLote =
        String(body.idLote ?? Date.now())
          .replace(/\D/g, "")
          .slice(0, 15) || "1";
      msg = `<enviNFe xmlns="${NFE_NS}" versao="4.00"><idLote>${idLote}</idLote><indSinc>1</indSinc>${signed}</enviNFe>`;
    } else if (body.action === "evento") {
      if (!xml.startsWith(`<evento xmlns="${NFE_NS}" versao="1.00"><infEvento Id="ID`))
        return json(400, { error: "Esperado <evento>." });
      if (!ownCnpj("<CNPJ>{cnpj}</CNPJ>"))
        return json(403, { error: "Evento de CNPJ diferente do certificado." });
      signed = await signElement(xml, "infEvento", keyPem, certPem);
      const idLote =
        String(body.idLote ?? Date.now())
          .replace(/\D/g, "")
          .slice(0, 15) || "1";
      msg = `<envEvento xmlns="${NFE_NS}" versao="1.00"><idLote>${idLote}</idLote>${signed}</envEvento>`;
    } else if (body.action === "inutilizacao") {
      if (!xml.startsWith(`<inutNFe xmlns="${NFE_NS}" versao="4.00"><infInut Id="ID`))
        return json(400, { error: "Esperado <inutNFe>." });
      if (!ownCnpj("<CNPJ>{cnpj}</CNPJ>"))
        return json(403, { error: "Inutilização de CNPJ diferente do certificado." });
      signed = await signElement(xml, "infInut", keyPem, certPem);
      msg = signed;
    } else if (
      !/^<(consStatServ|consSitNFe|consReciNFe) xmlns="http:\/\/www\.portalfiscal\.inf\.br\/nfe" versao="4\.00">/.test(
        xml,
      )
    ) {
      return json(400, { error: "Mensagem de consulta inválida." });
    }
  } catch (e) {
    return json(500, { error: `Falha ao assinar: ${String(e)}` });
  }

  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": `application/soap+xml; charset=utf-8; action="http://www.portalfiscal.inf.br/nfe/wsdl/${service.ws}/${service.op}"`,
      },
      body: envelope(service.ws, msg),
      client: httpClient(certPem, keyPem),
      signal: AbortSignal.timeout(60_000),
    } as RequestInit & { client: Deno.HttpClient });
    const text = await res.text();
    const result =
      text.match(/<(?:\w+:)?nfeResultMsg[^>]*>([\s\S]*?)<\/(?:\w+:)?nfeResultMsg>/)?.[1] ?? null;
    return json(200, {
      httpStatus: res.status,
      ms: Date.now() - started,
      url,
      signed,
      result,
      raw: result ? undefined : text.slice(0, 4000),
    });
  } catch (e) {
    // Falha de rede/timeout: a nota PODE ter chegado; quem chama deve consultar pela chave.
    return json(502, {
      error: `Sem resposta da SEFAZ (${autorizador}): ${String(e)}`,
      signed,
      ms: Date.now() - started,
    });
  }
});
