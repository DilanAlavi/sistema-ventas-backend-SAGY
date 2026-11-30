/** Quita espacios extra y pasa a MAYÚSCULAS (conserva acentos y Ñ) */
export function upperClean(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}

/** MAYÚSCULAS sin acentos: sirve para comparar ("Plomeria" = "PLOMERÍA") */
export function normalizeKey(value: string): string {
  return (
    upperClean(value)
      .normalize('NFD')
      // La Ñ se conserva (es una letra distinta, no una N con tilde)
      .replace(/Ñ/g, 'Ñ')
      // \p{M} = marcas diacríticas (tildes) separadas por NFD
      .replace(/\p{M}/gu, '')
  );
}
