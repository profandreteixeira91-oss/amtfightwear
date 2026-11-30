/**
 * Monta o pedido de emissão de NF-e (modelo 55) no formato da Nuvem Fiscal
 * (`POST /nfe`, mesma hierarquia do MOC) a partir de dados já resolvidos.
 *
 * Função pura: não lê banco nem rede, para poder ser validada com pedidos reais
 * sem transmitir nada. `problems` lista em português tudo que impediria a
 * emissão; com qualquer problema, o pedido não deve ser enviado.
 *
 * Tributação suportada: Simples Nacional e MEI (CRT 1, 2 e 4) com CSOSN 102 e
 * PIS/COFINS CST 49 sem valor. Regime normal (CRT 3) exige parametrização de
 * ICMS/PIS/COFINS com o contador e fica bloqueado.
 */

export type NfeEnvironment = "homologacao" | "producao";

export type NfeAddress = {
  street: string | null;
  number: string | null;
  complement?: string | null;
  neighborhood: string | null;
  cityCode: string | null;
  cityName: string | null;
  uf: string | null;
  zip: string | null;
};

export type NfeIssuer = NfeAddress & {
  cnpj: string;
  name: string;
  tradeName?: string | null;
  ie: string | null;
  crt: number | null;
  phone?: string | null;
};

export type NfeRecipient = {
  name: string | null;
  document: string | null;
  email?: string | null;
  phone?: string | null;
  address: NfeAddress;
  /** Inscrição Estadual ativa na UF de destino (só CNPJ): vai como contribuinte. */
  ie?: string | null;
};

export type NfeLine = {
  code: string;
  name: string;
  ncm: string | null;
  cest?: string | null;
  cfop: string;
  origem: string;
  unit: string;
  quantity: number;
  unitPrice: number;
  gtin?: string | null;
};

export type NfeInput = {
  environment: NfeEnvironment;
  reference: string;
  number: number;
  series: number;
  issuedAt: Date;
  channel: "online" | "quote";
  orderLabel: string;
  issuer: NfeIssuer;
  recipient: NfeRecipient;
  lines: NfeLine[];
  shipping: number;
  discount: number;
  payment: { method: string | null; terms?: string | null };
};

export const HOMOLOGATION_NAME = "NF-E EMITIDA EM AMBIENTE DE HOMOLOGACAO - SEM VALOR FISCAL";

export const UF_CODE: Record<string, number> = {
  RO: 11,
  AC: 12,
  AM: 13,
  RR: 14,
  PA: 15,
  AP: 16,
  TO: 17,
  MA: 21,
  PI: 22,
  CE: 23,
  RN: 24,
  PB: 25,
  PE: 26,
  AL: 27,
  SE: 28,
  BA: 29,
  MG: 31,
  ES: 32,
  RJ: 33,
  SP: 35,
  PR: 41,
  SC: 42,
  RS: 43,
  MS: 50,
  MT: 51,
  GO: 52,
  DF: 53,
};

export const CRT_LABEL: Record<number, string> = {
  1: "Simples Nacional",
  2: "Simples Nacional — excesso de sublimite",
  3: "Regime Normal",
  4: "Simples Nacional — MEI",
};

const digits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "");
const text = (v: string | null | undefined, max: number) =>
  (v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const cents = (n: number) => Math.round((Number(n) || 0) * 100);
const money = (c: number) => Math.round(c) / 100;

export function isValidCpf(v: string): boolean {
  const d = digits(v);
  if (d.length !== 11 || /^(\d)\1+$/.test(d)) return false;
  const calc = (len: number) => {
    let s = 0;
    for (let i = 0; i < len; i++) s += Number(d[i]) * (len + 1 - i);
    const r = (s * 10) % 11;
    return r === 10 ? 0 : r;
  };
  return calc(9) === Number(d[9]) && calc(10) === Number(d[10]);
}

export function isValidCnpj(v: string): boolean {
  const d = digits(v);
  if (d.length !== 14 || /^(\d)\1+$/.test(d)) return false;
  const calc = (len: number) => {
    const w =
      len === 12 ? [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2] : [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    let s = 0;
    for (let i = 0; i < len; i++) s += Number(d[i]) * w[i];
    const r = s % 11;
    return r < 2 ? 0 : 11 - r;
  };
  return calc(12) === Number(d[12]) && calc(13) === Number(d[13]);
}

/** Forma de pagamento da NF-e (tPag) a partir do que a loja grava no pedido. */
export function paymentCode(method: string | null | undefined): { tPag: string; xPag?: string } {
  const m = (method ?? "").toLowerCase();
  if (m.includes("pix")) return { tPag: "17" };
  if (m.includes("debit")) return { tPag: "04" };
  if (m.includes("credit") || m.includes("card") || m.includes("cart")) return { tPag: "03" };
  if (m.includes("boleto")) return { tPag: "15" };
  if (m.includes("cash") || m.includes("dinheiro")) return { tPag: "01" };
  if (m.includes("transf") || m.includes("ted")) return { tPag: "18" };
  return { tPag: "99", xPag: "Pagamento conforme orçamento" };
}

/** Data/hora no fuso de Brasília (-03:00), formato exigido pela SEFAZ. */
export function brasiliaDateTime(d: Date): string {
  const local = new Date(d.getTime() - 3 * 3600_000);
  return `${local.toISOString().slice(0, 19)}-03:00`;
}

/** Reparte `total` (centavos) proporcionalmente aos pesos; a sobra do arredondamento vai para o último. */
function allocate(totalCents: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (totalCents <= 0 || sum <= 0) return weights.map(() => 0);
  const out = weights.map((w) => Math.floor((totalCents * w) / sum));
  out[out.length - 1] += totalCents - out.reduce((a, b) => a + b, 0);
  return out;
}

function validGtin(v: string | null | undefined): string | null {
  const d = digits(v);
  return [8, 12, 13, 14].includes(d.length) ? d : null;
}

function addressProblems(a: NfeAddress, who: string): string[] {
  const p: string[] = [];
  if (!text(a.street, 60)) p.push(`${who}: falta o logradouro.`);
  if (!text(a.neighborhood, 60)) p.push(`${who}: falta o bairro.`);
  if (!text(a.cityName, 60)) p.push(`${who}: falta a cidade.`);
  if (!a.uf || !UF_CODE[a.uf.toUpperCase()]) p.push(`${who}: UF inválida ou ausente.`);
  if (digits(a.cityCode).length !== 7)
    p.push(`${who}: código IBGE do município ausente ou inválido.`);
  if (digits(a.zip).length !== 8) p.push(`${who}: CEP ausente ou inválido.`);
  return p;
}

function enderecoJson(a: NfeAddress) {
  const fone = digits((a as any).phone);
  return {
    xLgr: text(a.street, 60),
    nro: text(a.number, 60) || "S/N",
    ...(text(a.complement, 60) ? { xCpl: text(a.complement, 60) } : {}),
    xBairro: text(a.neighborhood, 60),
    cMun: digits(a.cityCode),
    xMun: text(a.cityName, 60),
    UF: (a.uf ?? "").toUpperCase(),
    CEP: digits(a.zip),
    cPais: "1058",
    xPais: "Brasil",
    ...(fone.length >= 6 && fone.length <= 14 ? { fone } : {}),
  };
}

export function buildNfePayload(input: NfeInput): {
  body: any | null;
  problems: string[];
  totals: { vProd: number; vFrete: number; vDesc: number; vNF: number };
} {
  const problems: string[] = [];
  const { issuer, recipient, lines } = input;

  // ---------- emitente ----------
  if (!isValidCnpj(issuer.cnpj)) problems.push("Emitente: CNPJ inválido.");
  if (!issuer.crt || ![1, 2, 3, 4].includes(issuer.crt)) {
    problems.push("Emitente: regime tributário (CRT) não definido. Escolha em Fiscal > Emitente.");
  } else if (issuer.crt === 3) {
    problems.push(
      "Emitente: Regime Normal (CRT 3) ainda não é suportado. A emissão está preparada para Simples Nacional e MEI.",
    );
  }
  if (!digits(issuer.ie)) problems.push("Emitente: falta a inscrição estadual.");
  problems.push(...addressProblems(issuer, "Emitente"));

  // ---------- destinatário ----------
  const doc = digits(recipient.document);
  if (!doc) problems.push("Cliente: falta o CPF ou CNPJ (obrigatório na NF-e).");
  else if (doc.length === 11 ? !isValidCpf(doc) : doc.length === 14 ? !isValidCnpj(doc) : true)
    problems.push(`Cliente: CPF/CNPJ inválido (${recipient.document}).`);
  if (!text(recipient.name, 60)) problems.push("Cliente: falta o nome.");
  problems.push(...addressProblems(recipient.address, "Endereço do cliente"));

  // ---------- itens ----------
  if (lines.length === 0) problems.push("O pedido não tem itens.");
  if (lines.length > 990) problems.push("A NF-e aceita no máximo 990 itens.");
  lines.forEach((l, i) => {
    const n = i + 1;
    if (digits(l.ncm).length !== 8)
      problems.push(
        `Item ${n} (${l.name}): sem NCM. Cadastre o item como produto do catálogo com NCM (Fiscal > Produtos) ou confirme a classificação com o contador.`,
      );
    if (digits(l.cfop).length !== 4) problems.push(`Item ${n} (${l.name}): CFOP inválido.`);
    if (!(l.quantity > 0)) problems.push(`Item ${n} (${l.name}): quantidade inválida.`);
    if (!(l.unitPrice > 0))
      problems.push(
        `Item ${n} (${l.name}): valor zero. Brinde não entra na nota de venda: precisa de nota própria de bonificação (CFOP 5910/6910).`,
      );
  });

  if (!(input.number > 0)) problems.push("Número da nota inválido.");

  // ---------- valores ----------
  const prodCents = lines.map((l) => cents(l.quantity * l.unitPrice));
  const vProdC = prodCents.reduce((a, b) => a + b, 0);
  const freteC = Math.max(0, cents(input.shipping));
  const descC = Math.min(Math.max(0, cents(input.discount)), vProdC);
  const freteItems = allocate(freteC, prodCents);
  const descItems = allocate(descC, prodCents);
  const vNFC = vProdC + freteC - descC;
  if (vNFC <= 0) problems.push("Valor total da nota precisa ser maior que zero.");

  const totals = {
    vProd: money(vProdC),
    vFrete: money(freteC),
    vDesc: money(descC),
    vNF: money(vNFC),
  };
  if (problems.length) return { body: null, problems, totals };

  const ufEmit = issuer.uf!.toUpperCase();
  const ufDest = recipient.address.uf!.toUpperCase();
  const interstate = ufEmit !== ufDest;
  const homolog = input.environment === "homologacao";
  const pay = paymentCode(
    input.channel === "quote" ? (input.payment.method ?? null) : input.payment.method,
  );
  // MEI (CRT 4) com CSOSN 102 só pode usar 5102/6102 (MOC, regra N12a-90 — NT 2024.001):
  // o CFOP do cadastro (ex.: 5101 produção própria) vale para Simples Nacional.
  const cfopOf = (l: NfeLine) =>
    issuer.crt === 4 ? (interstate ? "6102" : "5102") : digits(l.cfop);
  const allOwnProduction = lines.every((l) => /^[56]101$/.test(cfopOf(l)));

  const det = lines.map((l, i) => {
    const ean = validGtin(l.gtin) ?? "SEM GTIN";
    const cest = digits(l.cest);
    return {
      nItem: i + 1,
      prod: {
        cProd: text(l.code, 60) || String(i + 1),
        cEAN: ean,
        xProd: text(l.name, 120),
        NCM: digits(l.ncm),
        ...(cest.length === 7 ? { CEST: cest } : {}),
        CFOP: cfopOf(l),
        uCom: text(l.unit, 6) || "UN",
        qCom: l.quantity,
        vUnCom: l.unitPrice,
        vProd: money(prodCents[i]),
        cEANTrib: ean,
        uTrib: text(l.unit, 6) || "UN",
        qTrib: l.quantity,
        vUnTrib: l.unitPrice,
        ...(freteItems[i] ? { vFrete: money(freteItems[i]) } : {}),
        ...(descItems[i] ? { vDesc: money(descItems[i]) } : {}),
        indTot: 1,
      },
      imposto: {
        ICMS: { ICMSSN102: { orig: Number(l.origem) || 0, CSOSN: "102" } },
        // Simples/MEI recolhe PIS/COFINS no DAS: CST 49 (outras operações de saída), sem valor na nota.
        PIS: { PISOutr: { CST: "49", vBC: 0, pPIS: 0, vPIS: 0 } },
        COFINS: { COFINSOutr: { CST: "49", vBC: 0, pCOFINS: 0, vCOFINS: 0 } },
      },
    };
  });

  const simplesNote =
    issuer.crt === 4
      ? "Documento emitido por MEI optante pelo SIMEI. Não gera direito a crédito fiscal de ICMS e de IPI."
      : "Documento emitido por ME ou EPP optante pelo Simples Nacional. Não gera direito a crédito fiscal de IPI.";

  const body = {
    ambiente: input.environment,
    referencia: input.reference,
    infNFe: {
      versao: "4.00",
      ide: {
        cUF: UF_CODE[ufEmit],
        natOp: allOwnProduction ? "Venda de produção do estabelecimento" : "Venda de mercadoria",
        mod: 55,
        serie: input.series,
        nNF: input.number,
        dhEmi: brasiliaDateTime(input.issuedAt),
        tpNF: 1,
        idDest: interstate ? 2 : 1,
        cMunFG: digits(issuer.cityCode),
        tpImp: 1,
        tpEmis: 1,
        tpAmb: homolog ? 2 : 1,
        finNFe: 1,
        indFinal: 1,
        indPres: input.channel === "online" ? 2 : 9,
        indIntermed: 0,
        procEmi: 0,
        verProc: "AMT Fight Wear 1.0",
      },
      emit: {
        CNPJ: digits(issuer.cnpj),
        xNome: text(issuer.name, 60),
        ...(text(issuer.tradeName, 60) ? { xFant: text(issuer.tradeName, 60) } : {}),
        enderEmit: enderecoJson({
          ...issuer,
          ...(issuer.phone ? { phone: issuer.phone } : {}),
        } as any),
        IE: digits(issuer.ie),
        CRT: issuer.crt,
      },
      dest: {
        ...(doc.length === 14 ? { CNPJ: doc } : { CPF: doc }),
        xNome: homolog ? HOMOLOGATION_NAME : text(recipient.name, 60),
        enderDest: enderecoJson({ ...recipient.address, phone: recipient.phone } as any),
        // 1 = contribuinte com IE (obrigatório quando a empresa tem IE ativa na UF); 9 = não contribuinte
        ...(doc.length === 14 && digits(recipient.ie).length >= 2
          ? { indIEDest: 1, IE: digits(recipient.ie) }
          : { indIEDest: 9 }),
        ...(text(recipient.email, 60) ? { email: text(recipient.email, 60) } : {}),
      },
      det,
      total: {
        ICMSTot: {
          vBC: 0,
          vICMS: 0,
          vICMSDeson: 0,
          vFCP: 0,
          vBCST: 0,
          vST: 0,
          vFCPST: 0,
          vFCPSTRet: 0,
          vProd: totals.vProd,
          vFrete: totals.vFrete,
          vSeg: 0,
          vDesc: totals.vDesc,
          vII: 0,
          vIPI: 0,
          vIPIDevol: 0,
          vPIS: 0,
          vCOFINS: 0,
          vOutro: 0,
          vNF: totals.vNF,
        },
      },
      transp: { modFrete: freteC > 0 ? 0 : 9 },
      pag: {
        detPag: [
          {
            indPag: 0,
            tPag: pay.tPag,
            ...(pay.xPag ? { xPag: pay.xPag } : {}),
            vPag: totals.vNF,
            ...(pay.tPag === "03" || pay.tPag === "04" ? { card: { tpIntegra: 2 } } : {}),
          },
        ],
      },
      infAdic: {
        infCpl: text(`${simplesNote} ${input.orderLabel}.`, 2000),
      },
    },
  };

  return { body, problems, totals };
}
