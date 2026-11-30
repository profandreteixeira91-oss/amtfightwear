/**
 * XML da NF-e 4.00 (e das mensagens à SEFAZ) a partir do JSON montado por
 * `nfe-payload.ts`, que já segue a hierarquia do MOC.
 *
 * Função pura. O XML sai na forma canônica (C14N inclusiva) — sem tags
 * auto-fechadas, atributos em ordem, escapes do C14N — porque a assinatura
 * (`supabase/functions/nfe-sefaz/xmldsig.ts`) calcula o digest sobre o próprio
 * texto. A ordem dos elementos segue o XSD oficial (PL_010h, leiaute 4.00).
 */

export const NFE_NS = "http://www.portalfiscal.inf.br/nfe";

/** Ordem dos filhos por elemento, conforme leiauteNFe_v4.00.xsd. */
const ORDER: Record<string, string[]> = {
  infNFe: ["ide", "emit", "dest", "det", "total", "transp", "pag", "infAdic", "infRespTec"],
  ide: [
    "cUF", "cNF", "natOp", "mod", "serie", "nNF", "dhEmi", "dhSaiEnt", "tpNF", "idDest", "cMunFG",
    "tpImp", "tpEmis", "cDV", "tpAmb", "finNFe", "indFinal", "indPres", "indIntermed", "procEmi", "verProc",
  ],
  emit: ["CNPJ", "CPF", "xNome", "xFant", "enderEmit", "IE", "IEST", "IM", "CNAE", "CRT"],
  enderEmit: ["xLgr", "nro", "xCpl", "xBairro", "cMun", "xMun", "UF", "CEP", "cPais", "xPais", "fone"],
  dest: ["CNPJ", "CPF", "idEstrangeiro", "xNome", "enderDest", "indIEDest", "IE", "ISUF", "IM", "email"],
  enderDest: ["xLgr", "nro", "xCpl", "xBairro", "cMun", "xMun", "UF", "CEP", "cPais", "xPais", "fone"],
  det: ["prod", "imposto", "infAdProd"],
  prod: [
    "cProd", "cEAN", "xProd", "NCM", "CEST", "CFOP", "uCom", "qCom", "vUnCom", "vProd", "cEANTrib", "uTrib",
    "qTrib", "vUnTrib", "vFrete", "vSeg", "vDesc", "vOutro", "indTot", "xPed", "nItemPed",
  ],
  imposto: ["vTotTrib", "ICMS", "PIS", "COFINS"],
  ICMS: ["ICMSSN102"],
  ICMSSN102: ["orig", "CSOSN"],
  PIS: ["PISOutr"],
  PISOutr: ["CST", "vBC", "pPIS", "vPIS"],
  COFINS: ["COFINSOutr"],
  COFINSOutr: ["CST", "vBC", "pCOFINS", "vCOFINS"],
  total: ["ICMSTot"],
  ICMSTot: [
    "vBC", "vICMS", "vICMSDeson", "vFCP", "vBCST", "vST", "vFCPST", "vFCPSTRet", "vProd", "vFrete", "vSeg",
    "vDesc", "vII", "vIPI", "vIPIDevol", "vPIS", "vCOFINS", "vOutro", "vNF", "vTotTrib",
  ],
  transp: ["modFrete"],
  pag: ["detPag", "vTroco"],
  detPag: ["indPag", "tPag", "xPag", "vPag", "card"],
  card: ["tpIntegra", "CNPJ", "tBand", "cAut"],
  infAdic: ["infAdFisco", "infCpl"],
  infRespTec: ["CNPJ", "xContato", "email", "fone"],
};

/** Campos com casas decimais fixas; demais números de valor usam 2 casas. */
const DECIMALS: Record<string, number> = { qCom: 4, qTrib: 4, vUnCom: 10, vUnTrib: 10 };
/** Campos numéricos inteiros (sem casas decimais). */
const INTEGER = new Set([
  "cUF", "mod", "serie", "nNF", "tpNF", "idDest", "tpImp", "tpEmis", "cDV", "tpAmb", "finNFe", "indFinal",
  "indPres", "indIntermed", "procEmi", "CRT", "indIEDest", "indTot", "orig", "modFrete", "indPag", "tpIntegra",
]);
/** Atributos (e não filhos) por elemento. */
const ATTRIBUTES: Record<string, string[]> = { det: ["nItem"] };

const TYPOGRAPHIC: [RegExp, string][] = [
  [/[‐-―−]/g, "-"], // hífens e travessões (–, —)
  [/[‘’‚‛′]/g, "'"],
  [/[“-‟″]/g, '"'],
  [/…/g, "..."],
  [/[•‣⁃]/g, "-"],
  [/™/g, "TM"],
  [/€/g, "EUR"],
];

/**
 * Texto aceito pelo schema da NF-e (TString: só Latin-1, sem quebra de linha,
 * sem espaço no início/fim). Troca travessão, aspas curvas etc. pelo equivalente,
 * tira acento de letra fora do Latin-1 e descarta o resto (emoji, símbolos).
 */
export function nfeText(s: string): string {
  let out = s;
  for (const [re, to] of TYPOGRAPHIC) out = out.replace(re, to);
  out = Array.from(out)
    .map((c) => {
      if (c.charCodeAt(0) <= 0xff) return c;
      const base = c.normalize("NFKD").replace(/[̀-ͯ]/g, "");
      return /^[ -ÿ]+$/.test(base) ? base : "";
    })
    .join("");
  // eslint-disable-next-line no-control-regex -- quebras de linha/tab e controles viram espaço
  return out.replace(/[\u0000-\u001F\u007F-\u009F ]+/g, " ").replace(/ {2,}/g, " ").trim();
}

/** Escape de texto do C14N (&, <, >), depois de ajustar o texto ao schema da NF-e. */
export function escText(s: string): string {
  return (
    nfeText(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/\r/g, "&#xD;")
  );
}

function escAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");
}

function formatValue(name: string, v: unknown): string {
  if (typeof v === "number") {
    if (INTEGER.has(name)) return String(Math.trunc(v));
    return v.toFixed(DECIMALS[name] ?? 2);
  }
  return String(v);
}

function isEmpty(v: unknown) {
  return v === undefined || v === null || v === "";
}

function node(name: string, value: unknown): string {
  if (isEmpty(value)) return "";
  if (Array.isArray(value)) return value.map((item) => node(name, item)).join("");
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const attrs = (ATTRIBUTES[name] ?? [])
      .filter((a) => !isEmpty(obj[a]))
      .sort()
      .map((a) => ` ${a}="${escAttr(String(obj[a]))}"`)
      .join("");
    const order = ORDER[name] ?? Object.keys(obj);
    const known = new Set([...(ORDER[name] ?? []), ...(ATTRIBUTES[name] ?? [])]);
    const extra = Object.keys(obj).filter((k) => !known.has(k));
    if (ORDER[name] && extra.length) {
      throw new Error(`Campo fora do leiaute em <${name}>: ${extra.join(", ")}`);
    }
    const children = order.map((k) => node(k, obj[k])).join("");
    return `<${name}${attrs}>${children}</${name}>`;
  }
  return `<${name}>${escText(formatValue(name, value))}</${name}>`;
}

/** Dígito verificador da chave de acesso (módulo 11, pesos 2 a 9). */
export function mod11(digits43: string): number {
  let sum = 0;
  let weight = 2;
  for (let i = digits43.length - 1; i >= 0; i--) {
    sum += Number(digits43[i]) * weight;
    weight = weight === 9 ? 2 : weight + 1;
  }
  const r = sum % 11;
  return r < 2 ? 0 : 11 - r;
}

/** Código numérico aleatório (cNF) de 8 dígitos, diferente do número da nota. */
export function randomCNF(nNF: number): string {
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    const c = String(buf[0] % 100_000_000).padStart(8, "0");
    if (c !== String(nNF).padStart(8, "0") && !/^(\d)\1{7}$/.test(c)) return c;
  }
}

export function accessKey(p: {
  cUF: number;
  dhEmi: string;
  cnpj: string;
  mod: number;
  serie: number;
  nNF: number;
  tpEmis: number;
  cNF: string;
}): { chave: string; cDV: number } {
  const aamm = p.dhEmi.slice(2, 4) + p.dhEmi.slice(5, 7);
  const base =
    String(p.cUF).padStart(2, "0") +
    aamm +
    p.cnpj.replace(/\D/g, "").padStart(14, "0") +
    String(p.mod).padStart(2, "0") +
    String(p.serie).padStart(3, "0") +
    String(p.nNF).padStart(9, "0") +
    String(p.tpEmis) +
    p.cNF;
  if (base.length !== 43) throw new Error(`Chave de acesso com ${base.length} dígitos (esperado 43).`);
  const cDV = mod11(base);
  return { chave: base + cDV, cDV };
}

/**
 * `<NFe>` ainda sem assinatura. Gera cNF, cDV e o Id da chave de acesso.
 * O elemento `<infNFe>` não declara namespace (herda do `<NFe>`); quem assina
 * acrescenta o xmlns na forma canônica.
 */
export function buildNFeXml(infNFe: any): { xml: string; chave: string } {
  const ide = { ...infNFe.ide };
  ide.cNF = ide.cNF ?? randomCNF(ide.nNF);
  const { chave, cDV } = accessKey({
    cUF: ide.cUF,
    dhEmi: ide.dhEmi,
    cnpj: infNFe.emit.CNPJ,
    mod: ide.mod ?? 55,
    serie: ide.serie,
    nNF: ide.nNF,
    tpEmis: ide.tpEmis,
    cNF: ide.cNF,
  });
  ide.cDV = cDV;
  const body = { ...infNFe, ide };
  delete body.versao;
  delete body.Id;
  const inner = (ORDER.infNFe as string[]).map((k) => node(k, body[k])).join("");
  const extra = Object.keys(body).filter((k) => !ORDER.infNFe.includes(k));
  if (extra.length) throw new Error(`Grupo fora do leiaute em <infNFe>: ${extra.join(", ")}`);
  return {
    chave,
    xml: `<NFe xmlns="${NFE_NS}"><infNFe Id="NFe${chave}" versao="4.00">${inner}</infNFe></NFe>`,
  };
}

// ---------------------------------------------------------------------------
// Mensagens auxiliares (sem assinatura) — consulta, status, eventos, inutilização
// ---------------------------------------------------------------------------

export function consStatServXml(tpAmb: 1 | 2, cUF: number): string {
  return `<consStatServ xmlns="${NFE_NS}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><cUF>${cUF}</cUF><xServ>STATUS</xServ></consStatServ>`;
}

export function consSitNFeXml(tpAmb: 1 | 2, chave: string): string {
  return `<consSitNFe xmlns="${NFE_NS}" versao="4.00"><tpAmb>${tpAmb}</tpAmb><xServ>CONSULTAR</xServ><chNFe>${chave}</chNFe></consSitNFe>`;
}

/** Texto fixo exigido no evento de Carta de Correção (MOC, sem acentos). */
export const CCE_COND_USO =
  "A Carta de Correcao e disciplinada pelo paragrafo 1o-A do art. 7o do Convenio S/N, de 15 de dezembro de 1970 e pode ser utilizada para regularizacao de erro ocorrido na emissao de documento fiscal, desde que o erro nao esteja relacionado com: I - as variaveis que determinam o valor do imposto tais como: base de calculo, aliquota, diferenca de preco, quantidade, valor da operacao ou da prestacao; II - a correcao de dados cadastrais que implique mudanca do remetente ou do destinatario; III - a data de emissao ou de saida.";

/** `<evento>` de cancelamento (110111) ou carta de correção (110110), sem assinatura. */
export function eventoXml(p: {
  tpAmb: 1 | 2;
  cOrgao: number;
  cnpj: string;
  chave: string;
  dhEvento: string;
  nSeqEvento: number;
  tipo: "cancelamento" | "cce";
  nProt?: string;
  texto: string;
}): { xml: string; id: string } {
  const tpEvento = p.tipo === "cancelamento" ? "110111" : "110110";
  const id = `ID${tpEvento}${p.chave}${String(p.nSeqEvento).padStart(2, "0")}`;
  const det =
    p.tipo === "cancelamento"
      ? `<descEvento>Cancelamento</descEvento><nProt>${escText(p.nProt ?? "")}</nProt><xJust>${escText(p.texto)}</xJust>`
      : `<descEvento>Carta de Correcao</descEvento><xCorrecao>${escText(p.texto)}</xCorrecao><xCondUso>${CCE_COND_USO}</xCondUso>`;
  const xml =
    `<evento xmlns="${NFE_NS}" versao="1.00"><infEvento Id="${id}">` +
    `<cOrgao>${p.cOrgao}</cOrgao><tpAmb>${p.tpAmb}</tpAmb><CNPJ>${p.cnpj.replace(/\D/g, "")}</CNPJ>` +
    `<chNFe>${p.chave}</chNFe><dhEvento>${p.dhEvento}</dhEvento><tpEvento>${tpEvento}</tpEvento>` +
    `<nSeqEvento>${p.nSeqEvento}</nSeqEvento><verEvento>1.00</verEvento>` +
    `<detEvento versao="1.00">${det}</detEvento></infEvento></evento>`;
  return { xml, id };
}

/** `<inutNFe>` (inutilização de faixa de números), sem assinatura. */
export function inutNFeXml(p: {
  tpAmb: 1 | 2;
  cUF: number;
  ano: number;
  cnpj: string;
  serie: number;
  nIni: number;
  nFin: number;
  xJust: string;
}): string {
  const aa = String(p.ano % 100).padStart(2, "0");
  const cnpj = p.cnpj.replace(/\D/g, "");
  const id = `ID${p.cUF}${aa}${cnpj}55${String(p.serie).padStart(3, "0")}${String(p.nIni).padStart(9, "0")}${String(p.nFin).padStart(9, "0")}`;
  return (
    `<inutNFe xmlns="${NFE_NS}" versao="4.00"><infInut Id="${id}"><tpAmb>${p.tpAmb}</tpAmb><xServ>INUTILIZAR</xServ>` +
    `<cUF>${p.cUF}</cUF><ano>${aa}</ano><CNPJ>${cnpj}</CNPJ><mod>55</mod><serie>${p.serie}</serie>` +
    `<nNFIni>${p.nIni}</nNFIni><nNFFin>${p.nFin}</nNFFin><xJust>${escText(p.xJust)}</xJust></infInut></inutNFe>`
  );
}

// ---------------------------------------------------------------------------
// Leitura das respostas da SEFAZ
// ---------------------------------------------------------------------------

/** Texto do primeiro `<tag>` (ignora prefixo de namespace). */
export function xmlTag(xml: string, tag: string): string | null {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?${tag}>`));
  return m ? decodeEntities(m[1].trim()) : null;
}

/** Elemento completo (com tags) do primeiro `<tag>`. */
export function xmlElement(xml: string, tag: string): string | null {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${tag}(?:\\s[^>]*)?>[\\s\\S]*?</(?:\\w+:)?${tag}>`));
  return m ? m[0] : null;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#xD;/gi, "\r")
    .replace(/&amp;/g, "&");
}

/** `<nfeProc>`: NF-e assinada + protocolo de autorização (arquivo legal da nota). */
export function nfeProcXml(signedNFe: string, protNFe: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><nfeProc xmlns="${NFE_NS}" versao="4.00">${signedNFe}${protNFe}</nfeProc>`;
}

/** `<procEventoNFe>`: evento assinado + retorno da SEFAZ. */
export function procEventoXml(signedEvento: string, retEvento: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><procEventoNFe xmlns="${NFE_NS}" versao="1.00">${signedEvento}${retEvento}</procEventoNFe>`;
}
