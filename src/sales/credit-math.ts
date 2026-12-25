/** Cálculos de crédito, en centavos enteros */

/** Reparte un abono entre deudas, en el orden recibido (la más antigua primero) */
export function allocate<T extends { balance: number }>(
  amount: number,
  debts: T[],
): { debt: T; amount: number }[] {
  const out: { debt: T; amount: number }[] = [];
  let left = amount;
  for (const debt of debts) {
    if (left <= 0) break;
    const part = Math.min(left, debt.balance);
    if (part > 0) out.push({ debt, amount: part });
    left -= part;
  }
  return out;
}

/** Una devolución baja primero la deuda de esa venta; el resto sale en efectivo */
export function splitReturn(total: number, saleDebt: number) {
  const credit = Math.min(total, Math.max(0, saleDebt));
  return { credit, cash: total - credit };
}

/** Por qué no se le puede vender a crédito (null: sí se puede) */
export function creditBlock(c: {
  limit: number;
  debt: number;
  overdue: number;
  requested: number;
}): string | null {
  const bs = (v: number) => `Bs ${(v / 100).toFixed(2)}`;
  if (c.overdue > 0) return `Tiene deudas vencidas por ${bs(c.overdue)}`;
  if (c.debt + c.requested > c.limit)
    return `Supera su límite de crédito: debe ${bs(c.debt)} de ${bs(c.limit)}, disponible ${bs(Math.max(0, c.limit - c.debt))}`;
  return null;
}
