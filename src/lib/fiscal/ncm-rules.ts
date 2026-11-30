/**
 * Classificação fiscal padrão dos produtos da AMT Fight Wear, por tipo.
 *
 * Definida com o dono em 2026-11-29 (revisar com o contador): todos os itens
 * são de produção própria (CFOP 5101 dentro do estado, 6101 para fora), origem
 * nacional (0), unidade UN e sem CEST (nenhum está em substituição tributária).
 *
 * Usada para preencher o catálogo e como último recurso na emissão, quando um
 * item do pedido não está ligado a nenhum produto (pedidos antigos sem
 * product_id) — nesse caso o tipo é reconhecido pelo nome.
 */

export type FiscalKind =
  | "faixa"
  | "kimono"
  | "rashguard"
  | "patch"
  | "chaveiro"
  | "bordado"
  | "bone"
  | "bermuda"
  | "calca"
  | "polo"
  | "camiseta";

export const FISCAL_RULES: Record<FiscalKind, { ncm: string; label: string }> = {
  faixa: { ncm: "6217.10.00", label: "Faixa de artes marciais (acessório de vestuário)" },
  kimono: { ncm: "6211.32.00", label: "Kimono / judogi (vestuário de algodão)" },
  rashguard: { ncm: "6109.90.00", label: "Rashguard (camiseta de malha sintética)" },
  patch: { ncm: "5807.90.00", label: "Patch / emblema têxtil não bordado" },
  chaveiro: { ncm: "6307.90.90", label: "Chaveiro têxtil (artefato confeccionado)" },
  // Itens de orçamento fora do catálogo (2026-11-30, revisar com o contador; a fibra
  // não consta no nome, então foi assumida a mais comum em cada peça):
  bordado: { ncm: "5810.92.00", label: "Bordado personalizado (motivo bordado, fibra sintética)" },
  bone: { ncm: "6505.00.90", label: "Boné de tecido" },
  bermuda: { ncm: "6203.43.00", label: "Bermuda/short (tecido de fibra sintética)" },
  calca: { ncm: "6103.43.00", label: "Calça de malha sintética (helanca, capoeira)" },
  polo: { ncm: "6105.10.00", label: "Camisa polo de malha de algodão" },
  camiseta: { ncm: "6109.10.00", label: "Camiseta de malha de algodão (DTF/personalizada)" },
};

export const DEFAULT_FISCAL = {
  origem: "0",
  unidade: "UN",
  cfopInternal: "5101",
  cfopInterstate: "6101",
} as const;

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Reconhece o tipo do produto pelo nome (ou nome da categoria). */
export function classifyProduct(name: string | null | undefined): FiscalKind | null {
  const n = norm(name ?? "");
  if (!n) return null;
  // Chaveiro "estilo faixa" é chaveiro, então vem antes de faixa.
  if (n.includes("chaveiro")) return "chaveiro";
  if (n.includes("rashguard") || n.includes("rash guard")) return "rashguard";
  if (n.includes("patch")) return "patch";
  if (n.includes("kimono") || n.includes("judogi") || n.includes("quimono")) return "kimono";
  if (n.includes("faixa")) return "faixa";
  if (n.includes("bordado")) return "bordado";
  if (/\bbones?\b/.test(n)) return "bone";
  if (n.includes("bermuda") || /\bshorts?\b/.test(n)) return "bermuda";
  if (n.includes("calca")) return "calca";
  if (n.includes("camis") && n.includes("polo")) return "polo";
  if (n.includes("camiseta") || n.includes("camisa")) return "camiseta";
  return null;
}

/** NCM só com os 8 dígitos (formato exigido no XML). */
export function ncmDigits(ncm: string | null | undefined): string | null {
  const d = (ncm ?? "").replace(/\D/g, "");
  return d.length === 8 ? d : null;
}

/** CFOP interestadual equivalente (5xxx → 6xxx). */
export function interstateCfop(cfop: string | null | undefined): string | null {
  const d = (cfop ?? "").replace(/\D/g, "");
  if (d.length !== 4) return null;
  return d.startsWith("5") ? `6${d.slice(1)}` : d;
}
