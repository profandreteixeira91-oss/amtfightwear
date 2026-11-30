/**
 * DANFE (retrato, A4) a partir do XML autorizado (`nfeProc`), com jsPDF.
 *
 * Segue os blocos do Anexo II do MOC: canhoto, identificação do emitente e da
 * NF-e com código de barras CODE-128C da chave, protocolo, destinatário,
 * cálculo do imposto, transportador, produtos e dados adicionais. Notas de
 * homologação saem com "SEM VALOR FISCAL"; canceladas, com "CANCELADA".
 *
 * Roda no navegador; recebe o DOMParser por parâmetro para poder ser testado no Node.
 */
import { jsPDF } from "jspdf";

// Tabela CODE-128 (larguras barra/espaço), índices 0..106.
const C128 = (
  "212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 " +
  "123122 123221 223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 " +
  "232121 111323 131123 131321 112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 " +
  "313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 " +
  "111422 121124 121421 141122 141221 112214 112412 122114 122411 142112 142211 241211 221114 413111 241112 134111 " +
  "111242 121142 121241 114212 124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 " +
  "114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112"
).split(" ");

/** Módulos (larguras alternadas barra/espaço) do CODE-128C para um número com quantidade par de dígitos. */
export function code128C(digits: string): number[] {
  if (!/^(\d\d)+$/.test(digits)) throw new Error("CODE-128C exige dígitos em pares.");
  const values = [105];
  for (let i = 0; i < digits.length; i += 2) values.push(Number(digits.slice(i, i + 2)));
  const check = values.reduce((sum, v, i) => sum + v * (i === 0 ? 1 : i), 0) % 103;
  values.push(check, 106);
  return values.flatMap((v) => C128[v].split("").map(Number));
}

type Q = (path: string, root?: Element | Document) => string;

const fmtMoney = (v: string | number) =>
  Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtQty = (v: string) =>
  Number(v || 0).toLocaleString("pt-BR", { minimumFractionDigits: 0, maximumFractionDigits: 4 });
const fmtDoc = (d: string) =>
  d.length === 14
    ? d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5")
    : d.length === 11
      ? d.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4")
      : d;
const fmtDate = (iso: string) => {
  if (!iso) return "";
  const [d, t] = iso.split("T");
  const [y, m, day] = d.split("-");
  return t ? `${day}/${m}/${y} ${t.slice(0, 8)}` : `${day}/${m}/${y}`;
};
const fmtKey = (k: string) => k.replace(/(\d{4})/g, "$1 ").trim();
const fmtCep = (c: string) => c.replace(/^(\d{5})(\d{3})$/, "$1-$2");

const MOD_FRETE: Record<string, string> = {
  "0": "0 - Por conta do Remetente",
  "1": "1 - Por conta do Destinatário",
  "2": "2 - Por conta de Terceiros",
  "3": "3 - Próprio por conta do Remetente",
  "4": "4 - Próprio por conta do Destinatário",
  "9": "9 - Sem Ocorrência de Transporte",
};

export function generateDanfe(
  xml: string,
  opts: { cancelled?: boolean; parser?: { parseFromString(s: string, t: string): Document } } = {},
): jsPDF {
  const parser = opts.parser ?? new DOMParser();
  const doc = parser.parseFromString(xml, "text/xml");
  const q: Q = (path, root = doc) => {
    let cur: Element | Document | null = root;
    for (const name of path.split("/")) {
      if (!cur) return "";
      const list: HTMLCollectionOf<Element> = (cur as any).getElementsByTagName(name);
      cur = list.length ? list[0] : null;
    }
    return (cur as Element | null)?.textContent?.trim() ?? "";
  };
  const all = (name: string, root: Element | Document = doc): Element[] =>
    Array.from((root as any).getElementsByTagName(name) as ArrayLike<Element>);

  const infNFe = all("infNFe")[0];
  if (!infNFe) throw new Error("XML sem <infNFe>.");
  const chave = (infNFe.getAttribute("Id") ?? "").replace(/^NFe/, "");
  const homolog = q("ide/tpAmb") === "2";
  const nNF = q("ide/nNF")
    .padStart(9, "0")
    .replace(/^(\d{3})(\d{3})(\d{3})$/, "$1.$2.$3");
  const serie = q("ide/serie").padStart(3, "0");
  const emit = all("emit")[0];
  const dest = all("dest")[0];
  const tot = all("ICMSTot")[0];
  const prot = all("infProt")[0];

  const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
  const W = 210;
  const M = 6;
  const IW = W - 2 * M;

  const box = (
    x: number,
    y: number,
    w: number,
    h: number,
    label: string,
    value = "",
    o: { size?: number; bold?: boolean; align?: "left" | "right" | "center" } = {},
  ) => {
    pdf.setLineWidth(0.2);
    pdf.rect(x, y, w, h);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(5.5);
    pdf.text(label.toUpperCase(), x + 1, y + 2.3);
    pdf.setFont("helvetica", o.bold ? "bold" : "normal");
    pdf.setFontSize(o.size ?? 8);
    const tx = o.align === "right" ? x + w - 1 : o.align === "center" ? x + w / 2 : x + 1;
    const fitted = pdf.splitTextToSize(value, w - 2)[0] ?? "";
    pdf.text(fitted, tx, y + h - 1.4, { align: o.align ?? "left" });
  };
  const section = (y: number, title: string) => {
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(6.5);
    pdf.text(title, M, y + 2.5);
    return y + 3.2;
  };

  const watermark = () => {
    const marks = [homolog ? "SEM VALOR FISCAL" : "", opts.cancelled ? "CANCELADA" : ""].filter(
      Boolean,
    );
    if (!marks.length) return;
    pdf.saveGraphicsState();
    pdf.setGState(new (pdf as any).GState({ opacity: 0.12 }));
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(46);
    marks.forEach((t, i) => pdf.text(t, W / 2, 150 + i * 22, { align: "center", angle: 30 }));
    pdf.restoreGraphicsState();
  };

  // "FOLHA x/y" é escrita no fim, quando o total de páginas já é conhecido.
  let folhaY = 0;
  const header = (): number => {
    let y = M;
    // Canhoto
    pdf.setLineWidth(0.2);
    pdf.rect(M, y, IW - 40, 8);
    pdf.setFontSize(6);
    pdf.setFont("helvetica", "normal");
    pdf.text(
      pdf.splitTextToSize(
        `RECEBEMOS DE ${q("xNome", emit).toUpperCase()} OS PRODUTOS E/OU SERVIÇOS CONSTANTES DA NOTA FISCAL ELETRÔNICA INDICADA AO LADO. EMISSÃO: ${fmtDate(q("ide/dhEmi")).slice(0, 10)} VALOR TOTAL: R$ ${fmtMoney(q("vNF", tot))} DESTINATÁRIO: ${q("xNome", dest)}`,
        IW - 42,
      ),
      M + 1,
      y + 2.5,
    );
    box(M + IW - 40, y, 40, 16, "NF-e", `Nº ${nNF}  SÉRIE ${serie}`, {
      bold: true,
      size: 8,
      align: "center",
    });
    box(M, y + 8, 40, 8, "Data de recebimento");
    box(M + 40, y + 8, IW - 80, 8, "Identificação e assinatura do recebedor");
    y += 18;
    pdf.setLineDashPattern([1, 1], 0);
    pdf.line(M, y - 1, W - M, y - 1);
    pdf.setLineDashPattern([], 0);

    // Emitente | DANFE | Chave
    const h = 32;
    pdf.rect(M, y, 80, h);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(9);
    pdf.text(pdf.splitTextToSize(q("xNome", emit), 76), M + 40, y + 6, { align: "center" });
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(7);
    const ender = all("enderEmit")[0];
    const lines = [
      `${q("xLgr", ender)}, ${q("nro", ender)}${q("xCpl", ender) ? ` - ${q("xCpl", ender)}` : ""}`,
      `${q("xBairro", ender)} - ${q("xMun", ender)}/${q("UF", ender)}`,
      `CEP ${fmtCep(q("CEP", ender))}${q("fone", ender) ? ` - Fone ${q("fone", ender)}` : ""}`,
    ];
    pdf.text(
      lines.flatMap((l) => pdf.splitTextToSize(l, 76)),
      M + 40,
      y + 17,
      { align: "center" },
    );

    pdf.rect(M + 80, y, 34, h);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(12);
    pdf.text("DANFE", M + 97, y + 5.5, { align: "center" });
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(6);
    pdf.text(["Documento Auxiliar da", "Nota Fiscal Eletrônica"], M + 97, y + 9, {
      align: "center",
    });
    pdf.text(["0 - ENTRADA", "1 - SAÍDA"], M + 83, y + 15.5);
    pdf.rect(M + 104, y + 13, 6, 5);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(10);
    pdf.text(q("ide/tpNF"), M + 107, y + 17, { align: "center" });
    pdf.setFontSize(8);
    pdf.text([`Nº ${nNF}`, `SÉRIE ${serie}`, ""], M + 97, y + 23, { align: "center" });
    folhaY = y + 23;

    const kx = M + 114;
    const kw = IW - 114;
    pdf.rect(kx, y, kw, 14);
    const mods = code128C(chave);
    const total = mods.reduce((a, b) => a + b, 0);
    const unit = (kw - 6) / total;
    let bx = kx + 3;
    pdf.setFillColor(0, 0, 0);
    mods.forEach((m, i) => {
      if (i % 2 === 0) pdf.rect(bx, y + 1.5, m * unit, 11, "F");
      bx += m * unit;
    });
    box(kx, y + 14, kw, 8, "Chave de acesso", fmtKey(chave), {
      size: 7.5,
      bold: true,
      align: "center",
    });
    pdf.rect(kx, y + 22, kw, 10);
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(7);
    pdf.text(
      [
        "Consulta de autenticidade no portal nacional da NF-e",
        "www.nfe.fazenda.gov.br/portal ou no site da Sefaz Autorizadora",
      ],
      kx + kw / 2,
      y + 26,
      { align: "center" },
    );
    y += h;

    box(M, y, 114, 8, "Natureza da operação", q("ide/natOp"));
    box(
      M + 114,
      y,
      IW - 114,
      8,
      "Protocolo de autorização de uso",
      prot ? `${q("nProt", prot)} - ${fmtDate(q("dhRecbto", prot))}` : homolog ? "" : "—",
      { align: "center" },
    );
    y += 8;
    box(M, y, 66, 8, "Inscrição estadual", q("IE", emit));
    box(M + 66, y, 66, 8, "Insc. estadual do subst. trib.", q("IEST", emit));
    box(M + 132, y, IW - 132, 8, "CNPJ", fmtDoc(q("CNPJ", emit) || q("CPF", emit)));
    return y + 9;
  };

  const ITEM_H = 4;
  const items = all("det");

  const columns: [string, number, "left" | "right" | "center"][] = [
    ["Código", 18, "left"],
    ["Descrição do produto / serviço", 62, "left"],
    ["NCM/SH", 13, "center"],
    ["O/CSOSN", 10, "center"],
    ["CFOP", 8, "center"],
    ["UN", 7, "center"],
    ["Quant.", 13, "right"],
    ["V. unit.", 15, "right"],
    ["V. total", 15, "right"],
    ["BC ICMS", 12, "right"],
    ["V. ICMS", 10, "right"],
    ["Alíq.", 15, "right"],
  ];

  /** Altura da linha do item: a descrição longa quebra em várias linhas. */
  const rowHeight = (det: Element) => {
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(6.5);
    const lines = Math.max(
      pdf.splitTextToSize(q("prod/xProd", det), 61).length,
      pdf.splitTextToSize(q("prod/cProd", det), 17).length,
    );
    return Math.max(ITEM_H, lines * 2.6 + 1.4);
  };
  const TABLE_HEAD = 5;
  /** Quantos itens (a partir de `start`) cabem entre `top` e `bottom`, pela altura real. */
  const fit = (start: number, top: number, bottom: number) => {
    let y = top + TABLE_HEAD;
    let n = 0;
    while (start + n < items.length) {
      const h = rowHeight(items[start + n]);
      if (n > 0 && y + h > bottom) break;
      y += h;
      n++;
    }
    return n;
  };

  const productsTable = (y: number, slice: Element[]) => {
    let x = M;
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(5.5);
    for (const [label, w, align] of columns) {
      pdf.rect(x, y, w, 5);
      pdf.text(
        label.toUpperCase(),
        align === "right" ? x + w - 0.8 : align === "center" ? x + w / 2 : x + 0.8,
        y + 3.3,
        { align },
      );
      x += w;
    }
    y += 5;
    pdf.setFont("helvetica", "normal");
    pdf.setFontSize(6.5);
    for (const det of slice) {
      const icms = det.getElementsByTagName("ICMS")[0];
      const icmsGroup =
        (icms
          ? (Array.from(icms.childNodes as ArrayLike<Node>).find((n) => n.nodeType === 1) as
              Element | undefined)
          : undefined) ?? null;
      const cst = icmsGroup
        ? `${q("orig", icmsGroup)}/${q("CSOSN", icmsGroup) || q("CST", icmsGroup)}`
        : "";
      const desc = pdf.splitTextToSize(q("prod/xProd", det), 61);
      const rowH = rowHeight(det);
      const values: string[] = [
        q("prod/cProd", det),
        "",
        q("prod/NCM", det),
        cst,
        q("prod/CFOP", det),
        q("prod/uCom", det),
        fmtQty(q("prod/qCom", det)),
        fmtMoney(q("prod/vUnCom", det)),
        fmtMoney(q("prod/vProd", det)),
        fmtMoney(icmsGroup ? q("vBC", icmsGroup) : "0"),
        fmtMoney(icmsGroup ? q("vICMS", icmsGroup) : "0"),
        icmsGroup && q("pICMS", icmsGroup) ? fmtMoney(q("pICMS", icmsGroup)) : "0,00",
      ];
      x = M;
      columns.forEach(([, w, align], i) => {
        pdf.rect(x, y, w, rowH);
        if (i === 1) pdf.text(desc, x + 0.8, y + 2.8);
        else if (i === 0) pdf.text(pdf.splitTextToSize(values[0], 17), x + 0.8, y + 2.8);
        else
          pdf.text(
            pdf.splitTextToSize(values[i], w - 1)[0] ?? "",
            align === "right" ? x + w - 0.8 : align === "center" ? x + w / 2 : x + 0.8,
            y + 2.8,
            { align },
          );
        x += w;
      });
      y += rowH;
    }
    return y;
  };

  // ---------------- página 1 ----------------
  let y = header();
  y = section(y, "DESTINATÁRIO / REMETENTE");
  const ed = all("enderDest")[0];
  box(M, y, 120, 8, "Nome / razão social", q("xNome", dest));
  box(M + 120, y, 44, 8, "CNPJ / CPF", fmtDoc(q("CNPJ", dest) || q("CPF", dest)));
  box(M + 164, y, IW - 164, 8, "Data da emissão", fmtDate(q("ide/dhEmi")).slice(0, 10), {
    align: "center",
  });
  y += 8;
  box(
    M,
    y,
    100,
    8,
    "Endereço",
    ed ? `${q("xLgr", ed)}, ${q("nro", ed)}${q("xCpl", ed) ? ` - ${q("xCpl", ed)}` : ""}` : "",
  );
  box(M + 100, y, 44, 8, "Bairro / distrito", ed ? q("xBairro", ed) : "");
  box(M + 144, y, 20, 8, "CEP", ed ? fmtCep(q("CEP", ed)) : "", { align: "center" });
  box(M + 164, y, IW - 164, 8, "Data da saída/entrada", fmtDate(q("ide/dhSaiEnt")).slice(0, 10), {
    align: "center",
  });
  y += 8;
  box(M, y, 80, 8, "Município", ed ? q("xMun", ed) : "");
  box(M + 80, y, 40, 8, "Fone / fax", ed ? q("fone", ed) : "");
  box(M + 120, y, 12, 8, "UF", ed ? q("UF", ed) : "", { align: "center" });
  box(M + 132, y, IW - 132, 8, "Inscrição estadual", q("IE", dest));
  y += 9;

  y = section(y, "CÁLCULO DO IMPOSTO");
  const cw = IW / 5;
  const row1: [string, string][] = [
    ["Base de cálc. do ICMS", q("vBC", tot)],
    ["Valor do ICMS", q("vICMS", tot)],
    ["Base de cálc. ICMS S.T.", q("vBCST", tot)],
    ["Valor do ICMS subst.", q("vST", tot)],
    ["Valor total dos produtos", q("vProd", tot)],
  ];
  const row2: [string, string][] = [
    ["Valor do frete", q("vFrete", tot)],
    ["Valor do seguro", q("vSeg", tot)],
    ["Desconto", q("vDesc", tot)],
    ["Outras despesas", q("vOutro", tot)],
    ["Valor total da nota", q("vNF", tot)],
  ];
  row1.forEach(([l, v], i) => box(M + i * cw, y, cw, 8, l, fmtMoney(v), { align: "right" }));
  y += 8;
  row2.forEach(([l, v], i) =>
    box(M + i * cw, y, cw, 8, l, fmtMoney(v), { align: "right", bold: i === 4 }),
  );
  y += 9;

  y = section(y, "TRANSPORTADOR / VOLUMES TRANSPORTADOS");
  box(M, y, 90, 8, "Razão social", q("transp/transporta/xNome"));
  box(M + 90, y, 52, 8, "Frete", MOD_FRETE[q("transp/modFrete")] ?? q("transp/modFrete"));
  box(
    M + 142,
    y,
    IW - 142,
    8,
    "CNPJ / CPF",
    fmtDoc(q("transp/transporta/CNPJ") || q("transp/transporta/CPF")),
  );
  y += 9;

  y = section(y, "DADOS DOS PRODUTOS / SERVIÇOS");
  // Dados adicionais (rodapé da página 1): a tabela termina antes do título do bloco.
  const addY = 297 - M - 30;
  const firstCount = fit(0, y, addY - 4);
  productsTable(y, items.slice(0, firstCount));

  pdf.setFont("helvetica", "bold");
  pdf.setFontSize(6.5);
  pdf.text("DADOS ADICIONAIS", M, addY - 0.8);
  pdf.rect(M, addY, 130, 30);
  pdf.rect(M + 130, addY, IW - 130, 30);
  pdf.setFont("helvetica", "normal");
  pdf.setFontSize(5.5);
  pdf.text("INFORMAÇÕES COMPLEMENTARES", M + 1, addY + 2.3);
  pdf.text("RESERVADO AO FISCO", M + 131, addY + 2.3);
  pdf.setFontSize(6.5);
  const info = [q("infAdic/infCpl"), q("infAdic/infAdFisco")].filter(Boolean).join(" ");
  pdf.text(pdf.splitTextToSize(info, 127).slice(0, 9), M + 1, addY + 5.5);
  watermark();

  // ---------------- páginas seguintes ----------------
  for (let start = firstCount; start < items.length;) {
    pdf.addPage();
    const top = section(header(), "DADOS DOS PRODUTOS / SERVIÇOS (CONTINUAÇÃO)");
    const count = fit(start, top, 297 - M);
    productsTable(top, items.slice(start, start + count));
    watermark();
    start += count;
  }

  const pages = pdf.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    pdf.setPage(p);
    pdf.setFont("helvetica", "bold");
    pdf.setFontSize(8);
    pdf.text(["", "", `FOLHA ${p}/${pages}`], M + 97, folhaY, { align: "center" });
  }
  return pdf;
}
