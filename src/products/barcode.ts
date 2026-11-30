/**
 * Códigos de barras EAN-13 internos.
 *
 * Formato: 20 + número de secuencia (10 dígitos) + dígito verificador.
 * El prefijo 20–29 está reservado por GS1 para uso interno de cada empresa,
 * así que nunca choca con códigos reales de fabricantes.
 * Capacidad: 10.000.000.000 de productos.
 */
const INTERNAL_PREFIX = '20';

/** Dígito verificador EAN-13 para los primeros 12 dígitos */
export function ean13CheckDigit(first12: string): number {
  if (!/^\d{12}$/.test(first12)) {
    throw new Error('Se necesitan exactamente 12 dígitos');
  }
  const sum = first12
    .split('')
    .reduce((acc, d, i) => acc + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10;
}

export function buildInternalEan13(sequence: number | bigint): string {
  const body = INTERNAL_PREFIX + String(sequence).padStart(10, '0');
  if (body.length !== 12)
    throw new Error('Secuencia de código de barras agotada');
  return body + ean13CheckDigit(body);
}

export function isValidEan13(code: string): boolean {
  return (
    /^\d{13}$/.test(code) &&
    ean13CheckDigit(code.slice(0, 12)) === Number(code[12])
  );
}
