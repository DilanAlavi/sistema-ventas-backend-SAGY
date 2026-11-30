/**
 * Cálculo de precios (lógica pura, sin base de datos).
 *
 * Reglas:
 *  - Cada precio es de una PRESENTACIÓN (pieza, par, juego, docena, paquete, caja…)
 *    en una ZONA (Cancha, Barrientos…) para un TIPO DE CLIENTE (MENOR 1, MAYOR 1…).
 *  - FIXED: monto escrito.
 *  - DERIVED: se calcula desde otra presentación, proporcional a las unidades,
 *    y SIEMPRE se redondea hacia arriba al Bs entero (ej: docena 55 → pieza 4.58 → 5).
 *  - Si un tipo de cliente no tiene precio, se usa el de su lista de respaldo
 *    (ej: CARPINTERO → MAYOR 1).
 *  - Si no hay precio en ninguna lista de la cadena, esa presentación no se vende ahí.
 */

export type Kind =
  | 'PIEZA'
  | 'PAR'
  | 'JUEGO'
  | 'DOCENA'
  | 'MEDIA_DOCENA'
  | 'PAQUETE'
  | 'CAJA'
  | 'OTRO';

export interface PackInfo {
  unitsPerPackage: number | null;
  unitsPerBox: number | null;
}

export interface PresentationLike {
  id: string;
  kind: Kind;
  name: string;
  units: number | null;
}

export interface PriceRowLike {
  presentationId: string;
  priceListId: string;
  mode: 'FIXED' | 'DERIVED';
  /** En centavos (entero) para evitar errores de redondeo */
  amountCents: number | null;
  sourcePresentationId: string | null;
}

export interface ListLike {
  id: string;
  name: string;
  fallbackListId: string | null;
}

export interface EffectivePrice {
  cents: number;
  mode: 'FIXED' | 'DERIVED';
  /** Lista de donde salió el precio (distinta si vino del respaldo) */
  fromListId: string;
  /** Presentación desde la que se calculó (si es DERIVED) */
  derivedFromId: string | null;
}

/** Unidades fijas por tipo; PAQUETE y CAJA salen del empaque del producto */
export const KIND_UNITS: Partial<Record<Kind, number>> = {
  PIEZA: 1,
  PAR: 2,
  DOCENA: 12,
  MEDIA_DOCENA: 6,
};

export const KIND_LABEL: Record<Kind, string> = {
  PIEZA: 'PIEZA',
  PAR: 'PAR',
  JUEGO: 'JUEGO',
  DOCENA: 'DOCENA',
  MEDIA_DOCENA: 'MEDIA DOCENA',
  PAQUETE: 'PAQUETE',
  CAJA: 'CAJA',
  OTRO: 'OTRO',
};

export function presentationUnits(
  p: PresentationLike,
  pack: PackInfo,
): number | null {
  if (p.kind === 'PAQUETE') return pack.unitsPerPackage;
  if (p.kind === 'CAJA') return pack.unitsPerBox;
  return KIND_UNITS[p.kind] ?? p.units;
}

/** Redondeo hacia arriba al Bs entero (en centavos) */
export function ceilToBs(cents: number) {
  return Math.ceil(cents / 100 - 1e-9) * 100;
}

/** Cadena de listas: la pedida y sus respaldos (sin ciclos) */
export function listChain(listId: string, lists: Map<string, ListLike>) {
  const chain: string[] = [];
  let current: string | null = listId;
  while (current && !chain.includes(current) && chain.length < 6) {
    chain.push(current);
    current = lists.get(current)?.fallbackListId ?? null;
  }
  return chain;
}

/**
 * Precio efectivo de una presentación para un tipo de cliente en una zona.
 * `rows` son los precios de UNA zona.
 */
export function resolvePrice(
  presentationId: string,
  listId: string,
  ctx: {
    presentations: Map<string, PresentationLike>;
    rows: PriceRowLike[];
    lists: Map<string, ListLike>;
    pack: PackInfo;
  },
  depth = 0,
): EffectivePrice | null {
  if (depth > 6) return null; // protección contra ciclos
  for (const lid of listChain(listId, ctx.lists)) {
    const row = ctx.rows.find(
      (r) => r.presentationId === presentationId && r.priceListId === lid,
    );
    if (!row) continue;
    if (row.mode === 'FIXED' && row.amountCents !== null) {
      return {
        cents: row.amountCents,
        mode: 'FIXED',
        fromListId: lid,
        derivedFromId: null,
      };
    }
    if (row.mode === 'DERIVED' && row.sourcePresentationId) {
      const target = ctx.presentations.get(presentationId);
      const source = ctx.presentations.get(row.sourcePresentationId);
      if (!target || !source) return null;
      const tu = presentationUnits(target, ctx.pack);
      const su = presentationUnits(source, ctx.pack);
      if (!tu || !su) return null;
      const src = resolvePrice(source.id, lid, ctx, depth + 1);
      if (!src) return null;
      return {
        cents: ceilToBs((src.cents * tu) / su),
        mode: 'DERIVED',
        fromListId: lid,
        derivedFromId: source.id,
      };
    }
  }
  return null;
}

export const toCents = (
  v: { toString(): string } | number | null | undefined,
) =>
  v === null || v === undefined ? null : Math.round(Number(v.toString()) * 100);

export const fromCents = (c: number | null) =>
  c === null ? null : (c / 100).toFixed(2);
