// Produtos "Bordada Personalizada": o cliente informa o nome a ser bordado.
// Usado no client (página do produto, carrinho) e no servidor (createStoreOrder).

export const EMBROIDERY_MAX_LENGTH = 30;

const PERSONALIZED_RE = /BORDAD[AO] PERSONALIZAD[AO]/i;

export function requiresEmbroideryName(productName: string | null | undefined): boolean {
  return !!productName && PERSONALIZED_RE.test(productName);
}

/** Faixas bordadas (kanji) e bordadas personalizadas: são produzidas sob encomenda. */
export const EMBROIDERED_BELT_PRODUCTION_DAYS = 10;
const BELT_RE = /^\s*FAIXA\b/i; // o produto é a faixa (não um chaveiro "estilo faixa")
const EMBROIDERED_RE = /\bBORDAD[AO]\b/i;

export function isEmbroideredBelt(productName: string | null | undefined): boolean {
  return !!productName && BELT_RE.test(productName) && EMBROIDERED_RE.test(productName);
}

/** Normaliza o texto digitado: sem quebras de linha nem espaços duplicados. */
export function normalizeEmbroideryName(value: string | null | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, EMBROIDERY_MAX_LENGTH);
}
