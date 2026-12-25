import {
  type PdfCompany,
  PDF_BLUE,
  dateTime,
  drawHeader,
  money,
} from '../common/pdf';
import { buildDocument, type documentTools } from '../common/pdf-document';
import { type CellKind, dmy, reportScope, reportTables } from './report-tables';
import type { ReportSection } from './reports.dto';
import type { SalesReport } from './reports.service';

const format = (value: string | number, kind: CellKind) => {
  if (value === '' || kind === 'text') return String(value);
  if (kind === 'money') return money(value);
  if (kind === 'percent')
    return `${(Number(value) * 100)
      .toFixed(1)
      .replace(/^-(0\.0)$/, '$1')
      .replace('.', ',')} %`;
  return Number(value).toLocaleString('es-BO');
};

/** Tope del eje: 1, 2 o 5 por una potencia de 10 */
export function niceMax(value: number) {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((n) => n * power).find((n) => n >= value)!;
}

/** Barras del neto de cada día. Un día con más devuelto que vendido queda en cero */
function drawBars(
  p: ReturnType<typeof documentTools>,
  days: SalesReport['days'],
) {
  const { doc, left, right } = p;
  const height = 130;
  const axis = 58;
  const x0 = left + axis;
  const width = right - x0;
  p.ensure(height + 40);
  const top = p.y + 6;
  const base = top + height;
  const max = niceMax(Math.max(...days.map((d) => Number(d.net))));
  doc.font('Helvetica').fontSize(7.5);
  for (const step of [0, 0.5, 1]) {
    const y = base - height * step;
    doc.moveTo(x0, y).lineTo(right, y).lineWidth(0.5);
    doc.strokeColor(step ? '#e2e8f0' : '#94a3b8').stroke();
    doc.fillColor('#64748b').text(money(max * step), left, y - 4, {
      width: axis - 6,
      align: 'right',
    });
  }
  const slot = width / days.length;
  const bar = Math.min(26, Math.max(0.8, slot - Math.min(2, slot * 0.3)));
  const every = Math.ceil(days.length / 12);
  days.forEach((d, i) => {
    const h = (height * Math.max(0, Number(d.net))) / max;
    const x = x0 + slot * i + (slot - bar) / 2;
    if (h > 0) doc.rect(x, base - h, bar, h).fill(PDF_BLUE);
    if (i % every === 0)
      doc
        .fillColor('#64748b')
        .text(dmy(d.key).slice(0, 5), x + bar / 2 - 20, base + 5, {
          width: 40,
          align: 'center',
          lineBreak: false,
        });
  });
  p.y = base + 26;
}

export function buildReportPdf(
  r: SalesReport,
  section: ReportSection,
  company: PdfCompany,
) {
  const scope = reportScope(r);
  return buildDocument('Reporte de ventas', (p) => {
    drawHeader(p.doc, company, {
      title: 'REPORTE DE VENTAS',
      number: `Neto Bs ${money(r.summary.net)}`,
      subtitle: `Generado el ${dateTime(new Date())}`,
    });
    p.box([
      { label: 'PERIODO', value: scope.period },
      { label: 'SUCURSAL', value: scope.location },
      { label: 'VENDEDOR', value: scope.seller },
    ]);
    for (const t of reportTables(r, section)) {
      // El título no queda solo al pie de la hoja
      p.ensure(100);
      p.title(t.title);
      if (t.title === 'Ventas por día' && r.days.length > 1)
        drawBars(p, r.days);
      const w = t.columns.length > 4 ? 78 : 95;
      p.table(
        t.columns.map((c, i) => ({
          title: c.title,
          w: i === 0 ? p.width - w * (t.columns.length - 1) : w,
          align: i === 0 ? ('left' as const) : ('right' as const),
        })),
        [
          ...t.rows.map((cells) => ({ cells, bold: false })),
          ...(t.total ? [{ cells: t.total, bold: true }] : []),
        ].map(({ cells, bold }) => ({
          cells: cells.map((v, i) => format(v, t.columns[i].kind)),
          bold,
        })),
      );
    }
    p.ensure(40);
    p.doc.font('Helvetica').fontSize(8).fillColor('#64748b');
    p.doc.text(
      'Neto = vendido menos devoluciones, sin ventas anuladas. La devolución resta el día en que se hizo.',
      p.left,
      p.y,
      { width: p.width },
    );
  });
}
