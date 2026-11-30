/**
 * Reglas del empaque (3 niveles: CAJA → PAQUETE → PIEZA/UNIDAD).
 * Se usan igual al crear/editar un producto y al importar desde Excel.
 */
export interface PackagingInput {
  unitsPerPackage?: number | null;
  packagesPerBox?: number | null;
  unitsPerBox?: number | null;
}

export interface Packaging {
  unitsPerPackage: number | null;
  packagesPerBox: number | null;
  unitsPerBox: number | null;
}

export type PackagingResult =
  { ok: true; value: Packaging } | { ok: false; error: string };

const MAX_QTY = 1_000_000;

function isPositiveInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= MAX_QTY;
}

/**
 * Valida y completa el empaque:
 *  - CAJA con PAQUETES: unidades por caja = paquetes × unidades por paquete
 *  - Si se dan unidades por paquete y por caja (sin paquetes por caja) y son
 *    divisibles, se calcula cuántos paquetes trae la caja.
 */
export function resolvePackaging(input: PackagingInput): PackagingResult {
  const upp = input.unitsPerPackage ?? null;
  let ppb = input.packagesPerBox ?? null;
  let upb = input.unitsPerBox ?? null;

  for (const [label, v] of [
    ['Unidades por paquete', upp],
    ['Paquetes por caja', ppb],
    ['Unidades por caja', upb],
  ] as const) {
    if (v !== null && !isPositiveInt(v)) {
      return {
        ok: false,
        error: `${label} debe ser un número entero mayor a 0`,
      };
    }
  }

  if (ppb !== null && upp === null) {
    return {
      ok: false,
      error:
        'Si la caja trae paquetes, indica cuántas unidades trae cada paquete',
    };
  }

  if (ppb !== null && upp !== null) {
    const computed = ppb * upp;
    if (upb !== null && upb !== computed) {
      return {
        ok: false,
        error: `Unidades por caja (${upb}) no coincide con ${ppb} paquetes × ${upp} = ${computed}`,
      };
    }
    upb = computed;
  } else if (upp !== null && upb !== null) {
    if (upb % upp !== 0) {
      return {
        ok: false,
        error: `Unidades por caja (${upb}) debe ser múltiplo de unidades por paquete (${upp})`,
      };
    }
    ppb = upb / upp;
  }

  if (upb !== null && upb > MAX_QTY) {
    return { ok: false, error: 'La caja tiene demasiadas unidades' };
  }

  return {
    ok: true,
    value: { unitsPerPackage: upp, packagesPerBox: ppb, unitsPerBox: upb },
  };
}

/** Texto legible: "CAJA (17 PAQ. × 50 PZAS = 850 PZAS)" */
export function describePackaging(p: Packaging, baseUnit: 'PIEZA' | 'UNIDAD') {
  const unit = (n: number) =>
    baseUnit === 'PIEZA' ? (n === 1 ? 'PZA' : 'PZAS') : 'UNID.';
  const q = (n: number) => `${n} ${unit(n)}`;
  if (p.packagesPerBox && p.unitsPerPackage && p.unitsPerBox) {
    return `CAJA (${p.packagesPerBox} PAQ. × ${q(p.unitsPerPackage)} = ${q(p.unitsPerBox)})`;
  }
  if (p.unitsPerBox) return `CAJA (${q(p.unitsPerBox)})`;
  if (p.unitsPerPackage) return `PAQUETE (${q(p.unitsPerPackage)})`;
  return baseUnit === 'PIEZA' ? 'PIEZA SUELTA' : 'UNIDAD SUELTA';
}
