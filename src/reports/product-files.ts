import ExcelJS from 'exceljs';
import { writeTable } from '../common/excel-table';
import { type PdfCompany, dateTime, drawHeader, money } from '../common/pdf';
import { buildDocument } from '../common/pdf-document';
import type { ProductTable } from './product-tables';

export interface ProductFile {
  title: string;
  /** Filtros aplicados, para el encabezado */
  info: [string, string][];
  tables: ProductTable[];
  note: string;
}

/** Una hoja por cuadro; los montos son números, listos para sumar o filtrar */
export async function buildProductExcel(f: ProductFile) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SAGY';
  for (const t of f.tables)
    writeTable(
      wb,
      t.title.slice(0, 31),
      f.tables.length > 1 ? `${t.title} — ${f.title}` : t.title,
      f.info,
      t.columns,
      t.rows.map((values, group) => ({ values, group })),
    );
  return Buffer.from(await wb.xlsx.writeBuffer());
}

const NUMBER_WIDTH = 84;
const NAME_WIDTH = 140;

export function buildProductPdf(f: ProductFile, company: PdfCompany) {
  return buildDocument(f.title, (p) => {
    drawHeader(p.doc, company, {
      title: f.tables.length > 1 ? 'FICHA DE VENTAS' : 'PRODUCTOS',
      number: `${f.tables[0].rows.length && f.tables.length === 1 ? `${f.tables[0].rows.length} productos` : ''}`,
      subtitle: `Generado el ${dateTime(new Date())}`,
    });
    if (f.tables.length > 1) p.title(f.title);
    // Cuatro datos por recuadro: más no caben a lo ancho
    for (let i = 0; i < f.info.length; i += 4)
      p.box(
        f.info
          .slice(i, i + 4)
          .map(([label, value]) => ({ label: label.toUpperCase(), value })),
      );
    for (const t of f.tables) {
      // El título no queda solo al pie de la hoja
      p.ensure(100);
      p.title(t.title);
      if (!t.rows.length) {
        p.doc.font('Helvetica').fontSize(9).fillColor('#64748b');
        p.doc.text('No hay datos con estos filtros', p.left, p.y);
        p.y += 24;
        continue;
      }
      const code = t.columns.findIndex((c) => c.title === 'Código');
      const shown = t.columns
        .map((c, index) => ({ ...c, index }))
        .filter((c) => !c.excelOnly);
      const w = Math.min(
        NUMBER_WIDTH,
        (p.width - NAME_WIDTH) / (shown.length - 1),
      );
      const format = (value: string | number | null, kind?: string) => {
        if (value === null) return '—';
        if (typeof value === 'string') return value;
        return kind === 'money' ? money(value) : value.toLocaleString('es-BO');
      };
      const totals = shown.map((c, i) => {
        if (!i) return 'TOTAL';
        const value = c.sum
          ? t.rows.reduce((s, r) => s + Number(r[c.index]), 0)
          : c.total;
        return value === undefined ? '' : format(value, c.kind);
      });
      p.table(
        shown.map((c, i) => ({
          title: c.title.toUpperCase(),
          w: i ? w : p.width - w * (shown.length - 1),
          align: i ? ('right' as const) : ('left' as const),
        })),
        [
          ...t.rows.map((r) => ({
            cells: shown.map((c, i) =>
              i || code < 0
                ? format(r[c.index], c.kind)
                : `${r[code]}  ${r[c.index]}`,
            ),
          })),
          { cells: totals, bold: true },
        ],
      );
    }
    p.ensure(40);
    p.doc.font('Helvetica').fontSize(8).fillColor('#64748b');
    p.doc.text(f.note, p.left, p.y, { width: p.width });
  });
}
