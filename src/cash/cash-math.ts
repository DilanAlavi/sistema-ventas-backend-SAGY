/** Cálculo del arqueo, en centavos enteros para no perder decimales */
export interface CashTotals {
  opening: number;
  /** Ventas completadas del turno (las anuladas no suman) */
  sales: number;
  refunds: number;
  creditPayments: number;
  income: number;
  withdrawals: number;
}

/** esperado = inicial + ventas − devoluciones + cobros de crédito + entradas − retiros */
export function expectedCents(t: CashTotals): number {
  return (
    t.opening +
    t.sales -
    t.refunds +
    t.creditPayments +
    t.income -
    t.withdrawals
  );
}

/** Positivo: sobra efectivo. Negativo: falta. */
export const differenceCents = (counted: number, expected: number) =>
  counted - expected;

export const cashNumber = (n: number) => `CAJA-${String(n).padStart(6, '0')}`;
