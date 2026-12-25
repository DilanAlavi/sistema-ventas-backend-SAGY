import type { QuoteStatus } from '@prisma/client';
import { boliviaToday, dayOf } from '../common/dates';

export type QuoteState = QuoteStatus | 'EXPIRED';

/** Vale hasta el final de su último día (hora de Bolivia) */
export function quoteState(
  quote: { status: QuoteStatus; validUntil: Date },
  today = boliviaToday(),
): QuoteState {
  return quote.status === 'VALID' && dayOf(quote.validUntil) < today
    ? 'EXPIRED'
    : quote.status;
}

export interface MixItem {
  productId: string;
  presentationId: string;
  quantity: number;
}

export const lineKey = (i: MixItem) => `${i.productId}|${i.presentationId}`;

/** Qué se lleva de cada producto: presentaciones y cantidades, sin importar el orden */
function productMix(items: MixItem[]) {
  const quantities = new Map<string, number>();
  for (const i of items)
    quantities.set(lineKey(i), (quantities.get(lineKey(i)) ?? 0) + i.quantity);
  const mix = new Map<string, string[]>();
  for (const [key, quantity] of quantities) {
    const productId = key.split('|')[0];
    mix.set(productId, [...(mix.get(productId) ?? []), `${key}:${quantity}`]);
  }
  return new Map([...mix].map(([id, parts]) => [id, parts.sort().join()]));
}

/**
 * Precios cotizados que se respetan (en centavos, por línea). Si de un producto se
 * lleva otra cantidad o presentación, ese producto va al precio de hoy: el precio
 * por cantidad se ofreció para lo cotizado.
 */
export function keptPrices(
  quoted: (MixItem & { unitPrice: { toString(): string } })[],
  items: MixItem[],
) {
  const before = productMix(quoted);
  const now = productMix(items);
  return new Map(
    quoted
      .filter((q) => before.get(q.productId) === now.get(q.productId))
      .map((q) => [lineKey(q), Math.round(Number(q.unitPrice) * 100)]),
  );
}
