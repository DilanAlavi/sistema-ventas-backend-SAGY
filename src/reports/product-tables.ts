import type { ExcelColumn } from '../common/excel-table';
import { normalizeKey } from '../common/text';
import type {
  Figures,
  ProductDetail,
  ProductsReport,
} from './product-reports.service';
import { dmy } from './report-tables';
import type { ProductSort, ProductView } from './reports.dto';

type Column = ExcelColumn & {
  /** Solo en el Excel: en la hoja del PDF no cabe */
  excelOnly?: boolean;
};
export interface ProductTable {
  title: string;
  columns: Column[];
  rows: (string | number | null)[][];
}

export const SORT_LABEL: Record<ProductSort, string> = {
  units: 'piezas',
  net: 'monto (Bs)',
  sales: 'número de ventas',
};
const KIND = { units: 'int', net: 'money', sales: 'int' } as const;
const TIES: ProductSort[] = ['units', 'net', 'sales'];

/** De mayor a menor; los empates se deciden con los otros dos datos */
export const bySort =
  (sort: ProductSort) =>
  (a: Figures & { code: string }, b: Figures & { code: string }) =>
    [sort, ...TIES].reduce((d, k) => d || Number(b[k]) - Number(a[k]), 0) ||
    a.code.localeCompare(b.code);

/** Con movimiento en el periodo, aunque todo se haya devuelto: así suma igual que Reportes */
export const moved = (p: Figures) =>
  p.sales > 0 || p.units !== 0 || Number(p.net) !== 0;

/** Lo que no se mueve: sin ventas, o todo lo vendido se devolvió */
export const unsold = (p: Figures & { active: boolean }) =>
  p.active && p.units <= 0;

export function matches(search: string | undefined) {
  const terms = normalizeKey(search ?? '')
    .split(' ')
    .filter(Boolean);
  return (p: { search: string }) => terms.every((t) => p.search.includes(t));
}

const sum = (rows: Figures[], key: 'units' | 'net') =>
  rows.reduce((s, r) => s + Math.round(Number(r[key]) * 100), 0) / 100;

const PRODUCT_COLUMNS: Column[] = [
  { title: 'Puesto', width: 17, kind: 'int', excelOnly: true },
  { title: 'Código', width: 18, excelOnly: true },
  { title: 'Producto', width: 46 },
  { title: 'Categoría', width: 20, excelOnly: true },
  { title: 'Marca', width: 18, excelOnly: true },
];

export function productTable(
  r: ProductsReport,
  view: ProductView,
  sort: ProductSort,
  search?: string,
): ProductTable {
  const found = matches(search);
  if (view === 'unsold')
    return {
      title: 'Productos sin ventas',
      columns: [
        ...PRODUCT_COLUMNS.slice(1),
        { title: 'Stock (piezas)', width: 14, kind: 'int', sum: true },
        { title: 'Última venta', width: 15 },
        { title: 'Días sin venderse', width: 14, kind: 'int' },
      ],
      rows: r.products
        .filter((p) => unsold(p) && found(p))
        .sort(byStillness)
        .map((p) => [
          p.code,
          p.name,
          p.category,
          p.brand,
          p.stock,
          p.lastSale ? dmy(p.lastSale) : 'Nunca',
          p.daysSince,
        ]),
    };

  // El puesto es el del ranking completo. Al buscar salen también los que no se vendieron
  const searching = !!search?.trim();
  const rows = [...r.products]
    .sort((a, b) => Number(moved(b)) - Number(moved(a)) || bySort(sort)(a, b))
    .map((p, i) => ({ ...p, rank: moved(p) ? i + 1 : null }))
    .filter((p) => (p.rank !== null || searching) && found(p));
  const total = (key: ProductSort, all: Figures, of: Figures[]) =>
    // Una venta lleva varios productos: su cantidad no se puede sumar por filas
    key === 'sales' ? (searching ? undefined : all.sales) : sum(of, key);
  const start = (p: (typeof rows)[number]) => [
    p.rank,
    p.code,
    p.name,
    p.category,
    p.brand,
  ];

  if (view === 'locations' || view === 'customer-locations')
    return {
      title: `${view === 'locations' ? 'Productos más vendidos' : 'Lo que lleva'} por sucursal, en ${SORT_LABEL[sort]}`,
      columns: [
        ...PRODUCT_COLUMNS,
        ...r.locations.map((l) => ({
          title: l.name,
          width: 17,
          kind: KIND[sort],
          total: total(
            sort,
            l,
            rows.flatMap((p) => p.byLocation[l.id] ?? []),
          ),
        })),
        {
          title: 'Total',
          width: 15,
          kind: KIND[sort],
          total: total(sort, r.totals, rows),
        },
      ],
      rows: rows.map((p) => [
        ...start(p),
        ...r.locations.map((l) => Number(p.byLocation[l.id]?.[sort] ?? 0)),
        Number(p[sort]),
      ]),
    };

  return {
    title:
      view === 'customer' ? 'Productos que lleva' : 'Productos más vendidos',
    columns: [
      ...PRODUCT_COLUMNS,
      {
        title: 'Piezas',
        width: 13,
        kind: 'int',
        total: total('units', r.totals, rows),
      },
      {
        title: 'Monto (Bs)',
        width: 16,
        kind: 'money',
        total: total('net', r.totals, rows),
      },
      {
        title: 'Ventas',
        width: 12,
        kind: 'int',
        total: total('sales', r.totals, rows),
      },
    ],
    rows: rows.map((p) => [...start(p), p.units, Number(p.net), p.sales]),
  };
}

/** Primero lo que tiene más stock parado; entre iguales, lo que lleva más sin venderse */
export const byStillness = (
  a: { stock: number; lastSale: string | null; code: string },
  b: typeof a,
) =>
  b.stock - a.stock ||
  (a.lastSale ?? '').localeCompare(b.lastSale ?? '') ||
  a.code.localeCompare(b.code);

const MONTH_NAMES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];
export const monthLabel = (month: string) =>
  `${MONTH_NAMES[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;

/** Los cuadros de la ficha de un producto */
export function detailTables(d: ProductDetail): ProductTable[] {
  const table = (
    title: string,
    first: string,
    rows: (Figures & { name: string })[],
    /** Los meses no son del periodo elegido: sin total de ventas del periodo */
    totals?: Figures,
  ): ProductTable => ({
    title,
    columns: [
      { title: first, width: 34 },
      { title: 'Piezas', width: 24, kind: 'int', total: sum(rows, 'units') },
      {
        title: 'Monto (Bs)',
        width: 17,
        kind: 'money',
        total: sum(rows, 'net'),
      },
      {
        title: 'Ventas',
        width: 13,
        kind: 'int',
        total: totals?.sales ?? rows.reduce((s, r) => s + r.sales, 0),
      },
    ],
    rows: rows.map((r) => [r.name, r.units, Number(r.net), r.sales]),
  });
  const presentations = table(
    'Presentaciones',
    'Presentación',
    d.presentations.map((p) => ({
      ...p,
      name: `${p.name}${p.pieces > 1 ? ` (${p.pieces} piezas)` : ''}`,
    })),
    d.totals,
  );
  presentations.columns.splice(1, 0, {
    title: 'Cantidad',
    width: 24,
    kind: 'int',
  });
  presentations.rows.forEach((row, i) =>
    row.splice(1, 0, d.presentations[i].quantity),
  );
  return [
    table(
      'Ventas por mes',
      'Mes',
      d.months.map((m) => ({ ...m, name: monthLabel(m.month) })),
    ),
    table('Por sucursal', 'Sucursal', d.locations, d.totals),
    presentations,
    table('Clientes que más lo compran', 'Cliente', d.customers, d.totals),
  ];
}
