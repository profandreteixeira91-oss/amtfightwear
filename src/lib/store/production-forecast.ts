/**
 * Previsão de prazo da produção: quanto tempo a fila atual + as peças novas levam no ritmo real da oficina.
 * Ritmo = peças finalizadas nos últimos 30 dias ÷ dias úteis do período. Conta só dias úteis (seg–sex),
 * sem feriados. Sem histórico de ritmo, não há previsão (a tela mostra só o tamanho da fila).
 */

export type ProductionLoad = {
  /** Peças em aberto na fila (etapa diferente de finalizado, sem cancelados). */
  queuePieces: number;
  /** Peças finalizadas por dia útil, nos últimos 30 dias. */
  dailyRate: number;
};

export function isBusinessDay(d: Date): boolean {
  const w = d.getDay();
  return w !== 0 && w !== 6;
}

export function businessDaysBetween(from: Date, to: Date): number {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const end = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  let n = 0;
  while (d < end) {
    d.setDate(d.getDate() + 1);
    if (isBusinessDay(d)) n += 1;
  }
  return n;
}

export function addBusinessDays(from: Date, days: number): Date {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  let left = Math.max(0, Math.ceil(days));
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    if (isBusinessDay(d)) left -= 1;
  }
  return d;
}

/** Dias úteis e data em que as peças novas ficam prontas entrando no fim da fila; null sem ritmo medido. */
export function forecastReady(
  load: ProductionLoad,
  newPieces: number,
  today: Date = new Date(),
): { businessDays: number; date: Date } | null {
  if (!(load.dailyRate > 0)) return null;
  const businessDays = Math.max(
    1,
    Math.ceil((load.queuePieces + Math.max(0, newPieces)) / load.dailyRate),
  );
  return { businessDays, date: addBusinessDays(today, businessDays) };
}
