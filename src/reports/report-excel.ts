import ExcelJS from 'exceljs';
import { type CellKind, reportScope, reportTables } from './report-tables';
import type { ReportSection } from './reports.dto';
import type { SalesReport } from './reports.service';

const FORMAT: Record<CellKind, string | undefined> = {
  text: undefined,
  int: '#,##0',
  money: '#,##0.00',
  percent: '0.0%',
};
const HEADER_ROW = 5;

/** Una hoja por cuadro; los montos son números, listos para sumar o filtrar */
export async function buildReportExcel(r: SalesReport, section: ReportSection) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SAGY';
  const scope = reportScope(r);
  for (const t of reportTables(r, section)) {
    const sheet = wb.addWorksheet(t.title, {
      views: [{ state: 'frozen', ySplit: HEADER_ROW }],
    });
    t.columns.forEach((c, i) => {
      const column = sheet.getColumn(i + 1);
      column.width = i === 0 ? 32 : 17;
    });
    sheet.addRow([t.title]).font = { bold: true, size: 14 };
    sheet.addRow([`Del ${scope.period}`]);
    sheet.addRow([`Sucursal: ${scope.location}   Vendedor: ${scope.seller}`]);
    sheet.addRow([]);
    sheet.addRow(t.columns.map((c) => c.title)).eachCell((cell) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FF1E3A8A' },
      };
      cell.alignment = { horizontal: 'center' };
    });
    const add = (values: (string | number)[]) => {
      const row = sheet.addRow(values);
      t.columns.forEach((c, i) => {
        const format = FORMAT[c.kind];
        if (format) row.getCell(i + 1).numFmt = format;
      });
      return row;
    };
    t.rows.forEach(add);
    if (t.total) {
      const row = add(t.total);
      row.font = { bold: true };
      row.eachCell((cell) => {
        cell.border = { top: { style: 'thin' } };
      });
    }
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
