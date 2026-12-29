/**
 * Regras comerciais de preço da loja AMT Fight Wear — fonte única (vitrine, carrinho, checkout, servidor e a
 * cobrança na AMT Pagamentos).
 *
 *  - Parcelamento: faixas sem juros pelo total (padrão 3x acima de R$ 200 · 5x acima de R$ 600 · 10x acima de
 *    R$ 1.000) e, acima da faixa, parcelas com juros ao mês (Tabela Price) até o máximo, se a taxa for maior que 0.
 *  - Pix varejo: desconto sobre os produtos (padrão 5%).
 *  - Frete grátis: pedidos a partir de R$ 399, na opção de envio mais barata, com a
 *    loja pagando no máximo R$ 40 (acima disso, ou em outra opção, o cliente paga a diferença)
 *
 * Parcelamento e desconto do Pix são do admin (Configurações › Pagamentos, `app_settings.store_payment_rules`,
 * decisão do dono de 28/12/2026): cada função recebe as regras e, sem elas, usa as padrão (as de antes).
 */

export const FREE_SHIPPING_THRESHOLD = 399;
/** O máximo de frete que a loja paga num pedido com frete grátis. */
export const FREE_SHIPPING_CAP = 40;
/** Desconto padrão do Pix (o admin pode mudar). */
export const PIX_DISCOUNT_RATE = 0.05;

export type InstallmentTier = { min: number; installments: number };

/** Regras de pagamento da loja que o admin define. */
export type StorePaymentRules = {
  /** Desconto do Pix sobre os produtos (0,05 = 5%). */
  pixDiscountRate: number;
  /** Faixas sem juros pelo total da compra (com frete). */
  freeTiers: InstallmentTier[];
  /** Máximo de parcelas no cartão (até 12). */
  maxInstallments: number;
  /** Juros ao mês das parcelas acima da faixa sem juros (0,0299 = 2,99%). 0 = sem parcelas com juros. */
  monthlyInterestRate: number;
  /** Menor valor de parcela aceito. */
  minInstallmentValue: number;
};

/** Faixas do parcelamento sem juros padrão, pelo valor total da compra (com frete). */
export const INSTALLMENT_TIERS: readonly InstallmentTier[] = [
  { min: 200, installments: 3 },
  { min: 600, installments: 5 },
  { min: 1000, installments: 10 },
];

/** As regras de antes do admin: nada muda para quem não configurar. */
export const DEFAULT_PAYMENT_RULES: StorePaymentRules = {
  pixDiscountRate: PIX_DISCOUNT_RATE,
  freeTiers: [...INSTALLMENT_TIERS],
  maxInstallments: 10,
  monthlyInterestRate: 0,
  minInstallmentValue: 5,
};

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
const num = (v: unknown, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** Lê o que veio do banco (ou do admin) e devolve regras válidas; o que faltar vale o padrão. */
export function normalizePaymentRules(raw: unknown): StorePaymentRules {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_PAYMENT_RULES;
  const maxInstallments = Math.round(clamp(num(o.maxInstallments, d.maxInstallments), 1, 12));
  const tiers = Array.isArray(o.freeTiers)
    ? (o.freeTiers as unknown[])
        .map((t) => (t && typeof t === "object" ? (t as Record<string, unknown>) : {}))
        .map((t) => ({ min: num(t.min, NaN), installments: Math.round(num(t.installments, NaN)) }))
        .filter((t) => t.min >= 0 && t.installments >= 2 && t.installments <= maxInstallments)
    : d.freeTiers;
  return {
    pixDiscountRate: clamp(num(o.pixDiscountRate, d.pixDiscountRate), 0, 0.5),
    freeTiers: [...tiers].sort((a, b) => a.min - b.min).slice(0, 12),
    maxInstallments,
    monthlyInterestRate: clamp(num(o.monthlyInterestRate, d.monthlyInterestRate), 0, 0.1),
    minInstallmentValue: clamp(num(o.minInstallmentValue, d.minInstallmentValue), 0, 10000),
  };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Número máximo de parcelas SEM JUROS para um determinado total. */
export function maxInstallmentsFor(total: number, rules: StorePaymentRules = DEFAULT_PAYMENT_RULES): number {
  let n = 1;
  for (const t of rules.freeTiers) if (total >= t.min) n = Math.max(n, t.installments);
  return Math.min(n, rules.maxInstallments);
}

/** Uma parcela do total, no número máximo de parcelas sem juros (ou no número pedido). */
export function installmentValueFor(
  total: number,
  installments?: number,
  rules: StorePaymentRules = DEFAULT_PAYMENT_RULES,
): number {
  const n = installments ?? maxInstallmentsFor(total, rules);
  return n > 0 ? total / n : total;
}

export type CardInstallmentOption = {
  installments: number;
  /** Total pago nessa opção (com juros, se houver). */
  total: number;
  /** Valor de cada parcela. */
  installmentValue: number;
  interest: boolean;
};

/**
 * Opções do cartão para um total: 1x, as parcelas sem juros da faixa e, se houver juros, as de cima até o
 * máximo (Tabela Price, juros compostos ao mês), sem parcela abaixo do mínimo. É o que vai para a AMT Pagamentos.
 */
export function cardInstallmentOptions(
  total: number,
  rules: StorePaymentRules = DEFAULT_PAYMENT_RULES,
): CardInstallmentOption[] {
  const base = round2(total);
  const free = maxInstallmentsFor(base, rules);
  const out: CardInstallmentOption[] = [{ installments: 1, total: base, installmentValue: base, interest: false }];
  for (let n = 2; n <= rules.maxInstallments; n++) {
    let optionTotal: number;
    let interest = false;
    if (n <= free) {
      optionTotal = base;
    } else if (rules.monthlyInterestRate > 0) {
      const i = rules.monthlyInterestRate;
      const pmt = round2((base * i) / (1 - Math.pow(1 + i, -n)));
      optionTotal = round2(pmt * n);
      interest = true;
    } else {
      break;
    }
    const each = optionTotal / n;
    if (each < rules.minInstallmentValue) break;
    out.push({ installments: n, total: optionTotal, installmentValue: round2(each), interest });
  }
  return out;
}

/** Preço à vista no PIX. */
export function pixPriceFor(total: number, rules: StorePaymentRules = DEFAULT_PAYMENT_RULES): number {
  return total * (1 - rules.pixDiscountRate);
}

/** Economia em reais ao pagar no PIX. */
export function pixSavingsFor(total: number, rules: StorePaymentRules = DEFAULT_PAYMENT_RULES): number {
  return total * rules.pixDiscountRate;
}

/** Desconto do Pix em reais sobre os produtos de um pedido (a mesma conta no checkout e no servidor). */
export function pixDiscountFor(subtotal: number, rules: StorePaymentRules = DEFAULT_PAYMENT_RULES): number {
  return round2(subtotal * rules.pixDiscountRate);
}

/** Primeira e última faixa sem juros, para as frases da vitrine ("3x a partir de R$ 200 · 10x a partir de R$ 1.000"). */
export function freeTiersSummary(rules: StorePaymentRules = DEFAULT_PAYMENT_RULES): {
  first: InstallmentTier | null;
  last: InstallmentTier | null;
} {
  const tiers = rules.freeTiers;
  return { first: tiers[0] ?? null, last: tiers[tiers.length - 1] ?? null };
}

/** "5%" para os textos. */
export function pixDiscountLabel(rules: StorePaymentRules = DEFAULT_PAYMENT_RULES): string {
  return `${String(Math.round(rules.pixDiscountRate * 1000) / 10).replace(".", ",")}%`;
}

/** Quanto falta para o frete grátis (0 quando já atingiu). */
export function missingForFreeShipping(subtotal: number): number {
  return Math.max(0, FREE_SHIPPING_THRESHOLD - subtotal);
}

/**
 * Quanto do frete a loja paga: nada abaixo de R$ 399; acima, o preço da opção mais
 * barata da cotação, limitado ao teto. Escolher outra opção (SEDEX, aéreo) não aumenta
 * o abatimento: o cliente paga a diferença. É a mesma conta no carrinho e no servidor.
 */
export function freeShippingDiscountFor(subtotal: number, optionPrice: number, cheapestPrice?: number | null): number {
  if (subtotal < FREE_SHIPPING_THRESHOLD || !(optionPrice > 0)) return 0;
  const covered = Math.min(cheapestPrice != null && cheapestPrice > 0 ? cheapestPrice : optionPrice, FREE_SHIPPING_CAP);
  return Math.round(Math.min(optionPrice, covered) * 100) / 100;
}

export function formatMoney(value: number): string {
  return value.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Valor redondo sem centavos ("R$ 399"), para textos de regra. */
export function formatMoneyShort(value: number): string {
  return formatMoney(value).replace(/,00$/, "");
}

/** Texto pronto: "10x de R$ 99,90 sem juros" / "à vista". */
export function installmentLabel(total: number, rules: StorePaymentRules = DEFAULT_PAYMENT_RULES): string {
  const n = maxInstallmentsFor(total, rules);
  if (n <= 1) return "à vista";
  return `${n}x de ${formatMoney(total / n)} sem juros`;
}
