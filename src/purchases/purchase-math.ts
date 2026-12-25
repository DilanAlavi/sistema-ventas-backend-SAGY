/** Cálculos de compras, en centavos enteros */

export const number = (prefix: string) => (n: number) =>
  `${prefix}-${String(n).padStart(6, '0')}`;
export const purchaseNumber = number('COM');
export const paymentNumber = number('PAG');

export const cents = (v: { toString(): string } | number) =>
  Math.round(Number(v) * 100);
export const amount = (c: number) => (c / 100).toFixed(2);

/** Subtotal de una línea: unidades base × costo de la presentación ÷ lo que trae */
export const lineCents = (base: number, unitCost: number, unitsPer: number) =>
  Math.round((base * unitCost) / unitsPer);

export type PaymentState = 'PAID' | 'PARTIAL' | 'PENDING';

/** Total, pagado, por pagar y estado (null: todavía no tiene costos) */
export function paymentStatus(total: number | null, paid: number) {
  if (total === null) return { due: null, over: 0, state: null };
  const due = Math.max(0, total - paid);
  const state: PaymentState =
    due === 0 ? 'PAID' : paid > 0 ? 'PARTIAL' : 'PENDING';
  return { due, over: Math.max(0, paid - total), state };
}

/**
 * Costo por presentación según lo que llegó de un producto. Si vino en varias
 * presentaciones a distinto costo, es el promedio ponderado.
 */
export function costFor(
  lines: { base: number; subtotal: number }[],
  units: number,
) {
  const base = lines.reduce((s, l) => s + l.base, 0);
  if (base <= 0) return null;
  const total = lines.reduce((s, l) => s + l.subtotal, 0);
  return Math.round((total * units) / base);
}
