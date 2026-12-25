import { SaleStatus } from '@prisma/client';
import ExcelJS from 'exceljs';
import {
  FORMAT,
  THIN,
  type ExcelRow,
  headerCell,
  setupPrint,
  writeHeading,
  writeTable,
} from '../common/excel-table';
import type { CustomerHistory } from './customer-history.service';
import { saleNumber } from './numbers';

const dmy = (day: string) => day.split('-').reverse().join('/');
const MINUTE = 60_000;
/**
 * Excel no guarda zona horaria: se escribe la hora de Bolivia. Sin segundos,
 * porque los redondea: 23:59:59.999 saldría como el día siguiente
 */
const bolivia = (d: Date) =>
  new Date(Math.floor(d.getTime() / MINUTE) * MINUTE - 4 * 60 * MINUTE);
const person = (u: { firstName: string; lastName: string }) =>
  `${u.firstName} ${u.lastName}`;

function period(h: CustomerHistory) {
  if (!h.from && !h.to) return 'Todas las fechas';
  return `Del ${h.from ? dmy(h.from) : 'inicio'} al ${h.to ? dmy(h.to) : 'día de hoy'}`;
}

const info = (h: CustomerHistory): [string, string][] => [
  ['CI / NIT', h.customer.documentNumber ?? '—'],
  ['Tipo de cliente', h.customer.type],
  ['Fechas', period(h)],
  ['Sucursal', h.location ?? 'Todas'],
];

function writeSummary(wb: ExcelJS.Workbook, h: CustomerHistory) {
  const sheet = wb.addWorksheet('Resumen');
  const start = writeHeading(sheet, `Resumen — ${h.customer.name}`, info(h));
  const s = h.summary;
  headerCell(sheet.getCell(start, 1), 'Concepto');
  headerCell(sheet.getCell(start, 2), 'Valor');
  const rows: [string, string | number, string?][] = [
    ['Total comprado (Bs)', Number(s.net), FORMAT.money],
    ['Número de compras', s.purchases, FORMAT.int],
    ['Ticket promedio (Bs)', Number(s.averageTicket), FORMAT.money],
    [
      'Viene cada (días)',
      s.everyDays ?? 'Hacen falta compras en dos días distintos',
      '0.0',
    ],
    ['Primera compra', s.firstPurchase ? dmy(s.firstPurchase) : '—'],
    ['Última compra', s.lastPurchase ? dmy(s.lastPurchase) : '—'],
    ['Días desde la última compra', s.daysSinceLast ?? '—', FORMAT.int],
    ['Devuelto, ya restado (Bs)', Number(s.returned), FORMAT.money],
  ];
  rows.forEach(([label, value, format], i) => {
    const a = sheet.getCell(start + 1 + i, 1);
    const b = sheet.getCell(start + 1 + i, 2);
    a.value = label;
    b.value = value;
    b.alignment = { horizontal: 'right' };
    if (format) b.numFmt = format;
    for (const c of [a, b])
      c.border = { left: THIN, right: THIN, top: THIN, bottom: THIN };
  });

  let row = start + rows.length + 2;
  sheet.getCell(row, 1).value = 'Por sucursal';
  sheet.getCell(row, 1).font = { bold: true };
  row++;
  ['Sucursal', 'Compras', 'Comprado (Bs)', 'Última compra'].forEach((t, i) =>
    headerCell(sheet.getCell(row, i + 1), t),
  );
  const branches = new Map<
    string,
    { count: number; cents: number; last: Date }
  >();
  for (const x of h.sales) {
    if (x.status !== SaleStatus.COMPLETED) continue;
    // Vienen de la más reciente a la más antigua: la primera es la última compra
    const b = branches.get(x.location.name) ?? {
      count: 0,
      cents: 0,
      last: x.createdAt,
    };
    b.count++;
    b.cents += Math.round((Number(x.total) - Number(x.returnedTotal)) * 100);
    branches.set(x.location.name, b);
  }
  for (const [name, b] of [...branches].sort(
    (x, y) => y[1].cents - x[1].cents,
  )) {
    row++;
    [name, b.count, b.cents / 100, bolivia(b.last)].forEach((value, i) => {
      const cell = sheet.getCell(row, i + 1);
      cell.value = value;
      cell.border = { left: THIN, right: THIN, top: THIN, bottom: THIN };
      cell.numFmt = ['General', FORMAT.int, FORMAT.money, FORMAT.date][i];
    });
  }
  [32, 24, 18, 18].forEach((w, i) => (sheet.getColumn(i + 1).width = w));
  setupPrint(sheet);
}

/** Hojas: Compras, Detalle (una fila por producto), Productos por sucursal y Resumen */
export async function buildCustomerHistoryExcel(
  h: CustomerHistory,
  stoppedDays: number,
) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SAGY';

  writeTable(
    wb,
    'Compras',
    `Compras — ${h.customer.name}`,
    info(h),
    [
      { title: 'N.º de venta', width: 15 },
      { title: 'Fecha', width: 17, kind: 'datetime' },
      { title: 'Sucursal', width: 24 },
      { title: 'Vendedor', width: 24 },
      { title: 'Productos', width: 11, kind: 'int' },
      { title: 'Total (Bs)', width: 13, kind: 'money' },
      { title: 'Devuelto (Bs)', width: 13, kind: 'money' },
      { title: 'Neto (Bs)', width: 13, kind: 'money', sum: true },
      { title: 'A crédito (Bs)', width: 13, kind: 'money' },
      { title: 'Estado', width: 14 },
    ],
    h.sales.map((s, i) => {
      const ok = s.status === SaleStatus.COMPLETED;
      const total = Number(s.total);
      const returned = Number(s.returnedTotal);
      return {
        group: i,
        tone: ok ? 'green' : 'red',
        values: [
          saleNumber(s.number),
          bolivia(s.createdAt),
          s.location.name,
          person(s.seller),
          s._count.items,
          total,
          returned,
          // Las anuladas se listan, pero no suman
          ok ? Math.round((total - returned) * 100) / 100 : 0,
          Number(s.creditAmount),
          ok ? 'Completada' : 'Anulada',
        ],
      };
    }),
  );

  const itemsOf = new Map<string, CustomerHistory['items']>();
  for (const i of h.items) {
    const list = itemsOf.get(i.saleId);
    if (list) list.push(i);
    else itemsOf.set(i.saleId, [i]);
  }
  // Los datos de la compra se repiten en cada fila para poder filtrar y copiar
  writeTable(
    wb,
    'Detalle',
    `Detalle de compras — ${h.customer.name}`,
    info(h),
    [
      { title: 'N.º de venta', width: 15 },
      { title: 'Fecha', width: 17, kind: 'datetime' },
      { title: 'Sucursal', width: 24 },
      { title: 'Código', width: 16 },
      { title: 'Producto', width: 38 },
      { title: 'Presentación', width: 20 },
      { title: 'Cantidad', width: 10, kind: 'int' },
      { title: 'Devuelto', width: 10, kind: 'int' },
      { title: 'Piezas netas', width: 10, kind: 'int', sum: true },
      { title: 'Precio (Bs)', width: 12, kind: 'money' },
      { title: 'Neto (Bs)', width: 13, kind: 'money', sum: true },
    ],
    h.sales
      .filter((s) => itemsOf.has(s.id))
      .flatMap((s, group) =>
        itemsOf.get(s.id)!.map((i) => {
          const back = i.returnItems.reduce((n, r) => n + r.quantity, 0);
          const refunded = i.returnItems.reduce(
            (n, r) => n + Number(r.subtotal),
            0,
          );
          return {
            group,
            values: [
              saleNumber(s.number),
              bolivia(s.createdAt),
              s.location.name,
              i.productCode,
              i.productName,
              i.units > 1
                ? `${i.presentationName} (${i.units})`
                : i.presentationName,
              i.quantity,
              back,
              (i.quantity - back) * i.units,
              Number(i.unitPrice),
              Math.round((Number(i.subtotal) - refunded) * 100) / 100,
            ],
          };
        }),
      ),
  );

  writeTable(
    wb,
    'Productos',
    `Productos que más lleva — ${h.customer.name}`,
    info(h),
    [
      { title: 'Sucursal', width: 24 },
      { title: 'Puesto por cantidad', width: 12, kind: 'int' },
      { title: 'Puesto por monto', width: 12, kind: 'int' },
      { title: 'Código', width: 16 },
      { title: 'Producto', width: 38 },
      { title: 'Piezas', width: 11, kind: 'int', sum: true },
      { title: 'Comprado (Bs)', width: 14, kind: 'money', sum: true },
      { title: 'Veces que lo llevó', width: 12, kind: 'int' },
      { title: 'Última compra', width: 14, kind: 'date' },
      { title: 'Días sin llevarlo', width: 12, kind: 'int' },
      { title: 'Estado', width: 20 },
    ],
    h.products.flatMap((l, group) => {
      const rank = new Map(
        [...l.products]
          .sort((a, b) => b.units - a.units || Number(b.net) - Number(a.net))
          .map((p, i) => [p.id, i + 1]),
      );
      return l.products.map((p, i): ExcelRow => {
        const stopped = p.daysSince >= stoppedDays;
        return {
          group,
          tone: stopped ? 'amber' : 'green',
          values: [
            l.name,
            rank.get(p.id)!,
            i + 1,
            p.code,
            p.name,
            p.units,
            Number(p.net),
            p.purchases,
            new Date(`${p.lastPurchase}T00:00:00Z`),
            p.daysSince,
            stopped ? 'Dejó de comprar' : 'Lo sigue llevando',
          ],
        };
      });
    }),
  );

  writeSummary(wb, h);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
