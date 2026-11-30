import { StockUnit } from '@prisma/client';

/** Empaque del producto (unidades base por paquete / caja) */
export interface PackInfo {
  unitsPerPackage: number | null;
  packagesPerBox: number | null;
  unitsPerBox: number | null;
}

export interface Breakdown {
  total: number;
  /** Cajas cerradas */
  boxes: number;
  /** Paquetes en total (incluye los que están dentro de las cajas) */
  packages: number;
  /** Paquetes fuera de las cajas */
  packagesOutsideBoxes: number;
  /** Piezas/unidades sueltas (que no completan un paquete o una caja) */
  loose: number;
}

/**
 * Desglose calculado a partir del total en unidad base.
 * Ej: CODO (caja 850, paquete 50), 1055 pzas →
 *   1 caja cerrada · 21 paquetes (4 fuera de caja) · 5 pzas sueltas
 */
export function breakdown(total: number, p: PackInfo): Breakdown {
  const boxes = p.unitsPerBox ? Math.floor(total / p.unitsPerBox) : 0;
  const packages = p.unitsPerPackage
    ? Math.floor(total / p.unitsPerPackage)
    : 0;
  const packagesOutsideBoxes = p.unitsPerPackage
    ? Math.floor((total - boxes * (p.unitsPerBox ?? 0)) / p.unitsPerPackage)
    : 0;
  const loose = p.unitsPerPackage
    ? total % p.unitsPerPackage
    : p.unitsPerBox
      ? total % p.unitsPerBox
      : total;
  return { total, boxes, packages, packagesOutsideBoxes, loose };
}

export type QtyResult =
  { ok: true; value: number } | { ok: false; error: string };

/** Convierte cajas + paquetes + piezas a unidad base */
export function toBaseUnits(
  input: { boxes?: number; packages?: number; pieces?: number },
  p: PackInfo,
): QtyResult {
  const boxes = input.boxes ?? 0;
  const packages = input.packages ?? 0;
  const pieces = input.pieces ?? 0;
  if (boxes > 0 && !p.unitsPerBox) {
    return { ok: false, error: 'Este producto no viene en cajas' };
  }
  if (packages > 0 && !p.unitsPerPackage) {
    return { ok: false, error: 'Este producto no viene en paquetes' };
  }
  const value =
    boxes * (p.unitsPerBox ?? 0) + packages * (p.unitsPerPackage ?? 0) + pieces;
  if (value > 10_000_000) {
    return { ok: false, error: 'La cantidad es demasiado grande' };
  }
  return { ok: true, value };
}

/** Stock mínimo en unidad base (ej: 1 PAQUETE de 50 → 50) */
export function minToBase(
  qty: number,
  unit: StockUnit,
  p: PackInfo,
): QtyResult {
  if (unit === StockUnit.PIEZA) return { ok: true, value: qty };
  if (unit === StockUnit.PAQUETE) {
    if (!p.unitsPerPackage) {
      return { ok: false, error: 'Este producto no viene en paquetes' };
    }
    return { ok: true, value: qty * p.unitsPerPackage };
  }
  if (!p.unitsPerBox)
    return { ok: false, error: 'Este producto no viene en cajas' };
  return { ok: true, value: qty * p.unitsPerBox };
}

export type StockStatus = 'OUT' | 'LOW' | 'OK' | 'NO_MIN';

/** OUT = sin stock · LOW = debajo del mínimo · OK · NO_MIN = sin mínimo y con stock */
export function stockStatus(
  quantity: number,
  minBase: number | null,
): StockStatus {
  if (quantity === 0) return 'OUT';
  if (minBase === null) return 'NO_MIN';
  return quantity < minBase ? 'LOW' : 'OK';
}
