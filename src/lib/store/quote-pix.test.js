import { describe, expect, test } from 'bun:test';
import { parseQuotePixReference, quotePixAllowed, quotePixAmount, quotePixReference } from './quote-pix.ts';
import { addBusinessDays, businessDaysBetween, forecastReady } from './production-forecast.ts';

const ID = '3f2a9c1e-0b7d-4e5f-9a1b-2c3d4e5f6a7b';

describe('Pix do orçamento', () => {
  test('sinal + saldo somam o total, centavos ficam no saldo', () => {
    expect(quotePixAmount(1000.01, 'sinal')).toBe(500.01);
    expect(quotePixAmount(1000.01, 'saldo')).toBe(500);
    expect(quotePixAmount(1000.01, 'sinal') + quotePixAmount(1000.01, 'saldo')).toBeCloseTo(1000.01, 2);
    expect(quotePixAmount(1000.01, 'total')).toBe(1000.01);
  });

  test('referência vai e volta; pedido comum não é orçamento', () => {
    expect(parseQuotePixReference(quotePixReference(ID, 'saldo'))).toEqual({ quoteId: ID, kind: 'saldo' });
    expect(parseQuotePixReference(ID)).toBeNull();
    expect(parseQuotePixReference(null)).toBeNull();
    expect(parseQuotePixReference(`quote:${ID}:outro`)).toBeNull();
  });

  test('saldo só depois do sinal; pago não gera cobrança nova', () => {
    expect(quotePixAllowed('sent', 'sinal')).toBe(true);
    expect(quotePixAllowed('sent', 'saldo')).toBe(false);
    expect(quotePixAllowed('paid_50', 'saldo')).toBe(true);
    expect(quotePixAllowed('paid_50', 'sinal')).toBe(false);
    expect(quotePixAllowed('paid_100', 'total')).toBe(false);
  });
});

describe('Previsão de prazo da produção', () => {
  test('pula fim de semana', () => {
    const fri = new Date(2026, 11, 4); // sexta
    expect(addBusinessDays(fri, 1).getDate()).toBe(7); // segunda
    expect(businessDaysBetween(fri, new Date(2026, 11, 11))).toBe(5);
  });

  test('fila + peças novas no ritmo medido; sem ritmo não há previsão', () => {
    const mon = new Date(2026, 11, 7);
    const f = forecastReady({ queuePieces: 40, dailyRate: 10 }, 20, mon);
    expect(f.businessDays).toBe(6);
    expect(f.date.getDate()).toBe(15);
    expect(forecastReady({ queuePieces: 40, dailyRate: 0 }, 20, mon)).toBeNull();
  });
});
