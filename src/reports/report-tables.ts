import type { ReportSection } from './reports.dto';
import type { SalesReport } from './reports.service';

/** Cómo se muestra cada columna */
export type CellKind = 'text' | 'int' | 'money' | 'percent';
export interface ReportTable {
  title: string;
  columns: { title: string; kind: CellKind }[];
  rows: (string | number)[][];
  total?: (string | number)[];
}

const WEEKDAYS = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
export const dmy = (day: string) => day.split('-').reverse().join('/');
export const dayLabel = (day: string) =>
  `${WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]} ${dmy(day)}`;

/** Parte del total neto (0 a 1) */
const share = (net: string, total: string) =>
  Number(total) > 0 ? Number(net) / Number(total) : 0;

/** Los mismos cuadros para Excel y PDF, con los totales al pie */
export function reportTables(
  r: SalesReport,
  section: ReportSection,
): ReportTable[] {
  const s = r.summary;
  const groups = (
    title: string,
    first: string,
    rows: SalesReport['days'],
    label = (name: string) => name,
  ): ReportTable => ({
    title,
    columns: [
      { title: first, kind: 'text' },
      { title: 'VENTAS', kind: 'int' },
      { title: 'VENDIDO (Bs)', kind: 'money' },
      { title: 'DEVUELTO (Bs)', kind: 'money' },
      { title: 'NETO (Bs)', kind: 'money' },
      { title: '% DEL NETO', kind: 'percent' },
    ],
    rows: rows.map((x) => [
      label(x.name),
      x.sales,
      Number(x.sold),
      Number(x.returned),
      Number(x.net),
      share(x.net, s.net),
    ]),
    total: [
      'TOTAL',
      s.sales,
      Number(s.sold),
      Number(s.returned),
      Number(s.net),
      Number(s.net) > 0 ? 1 : 0,
    ],
  });
  const products = (
    title: string,
    first: string,
    rows: SalesReport['brands'],
  ): ReportTable => ({
    title,
    columns: [
      { title: first, kind: 'text' },
      { title: 'PIEZAS', kind: 'int' },
      { title: 'NETO (Bs)', kind: 'money' },
      { title: '% DEL NETO', kind: 'percent' },
    ],
    rows: rows.map((x) => [
      x.name,
      x.units,
      Number(x.net),
      share(x.net, s.net),
    ]),
    total: [
      'TOTAL',
      rows.reduce((sum, x) => sum + x.units, 0),
      Number(s.net),
      Number(s.net) > 0 ? 1 : 0,
    ],
  });

  const tables: Record<Exclude<ReportSection, 'all'>, ReportTable[]> = {
    summary: [
      {
        title: 'Resumen',
        columns: [
          { title: 'CONCEPTO', kind: 'text' },
          { title: 'CANTIDAD', kind: 'int' },
          { title: 'MONTO (Bs)', kind: 'money' },
        ],
        rows: [
          ['Ventas', s.sales, Number(s.sold)],
          ['Devoluciones (restan)', s.returns, Number(s.returned)],
          ['Total vendido (neto)', '', Number(s.net)],
          ['Ticket promedio', '', Number(s.averageTicket)],
          ['Al contado (neto)', '', Number(s.cash)],
          ['A crédito (neto)', '', Number(s.credit)],
          ['Anuladas (no suman)', s.cancelled, Number(s.cancelledTotal)],
        ],
      },
    ],
    days: [groups('Ventas por día', 'DÍA', r.days, dayLabel)],
    locations: [groups('Por sucursal', 'SUCURSAL', r.locations)],
    sellers: [groups('Por vendedor', 'VENDEDOR', r.sellers)],
    products: [
      products('Por categoría', 'CATEGORÍA', r.categories),
      products('Por marca', 'MARCA', r.brands),
    ],
    types: [groups('Por tipo de cliente', 'TIPO DE CLIENTE', r.types)],
  };
  return section === 'all' ? Object.values(tables).flat() : tables[section];
}

/** Filtros aplicados, para el encabezado de los archivos */
export const reportScope = (r: SalesReport) => ({
  period: r.from === r.to ? dmy(r.from) : `${dmy(r.from)} al ${dmy(r.to)}`,
  location: r.location ?? 'Todas',
  seller: r.seller ?? 'Todos',
});
