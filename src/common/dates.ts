/** Fechas de calendario (YYYY-MM-DD) en hora de Bolivia (UTC-4, sin horario de verano) */
export const boliviaToday = () =>
  new Date(Date.now() - 4 * 3600_000).toISOString().slice(0, 10);

export function addDays(day: string, days: number) {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Columna DATE → YYYY-MM-DD */
export const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/** Días de `from` a `to` (negativo si `to` es anterior) */
export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
