import ExcelJS from 'exceljs';
import { breakdown, stockStatus, type PackInfo } from './stock-math';

const STATUS_LABEL = {
  OUT: 'SIN STOCK',
  LOW: 'BAJO STOCK',
  OK: 'OK',
  NO_MIN: 'SIN MÍNIMO',
} as const;

export interface ExportRow {
  product: PackInfo & {
    code: string;
    name: string;
    baseUnit: string;
    brand: { name: string };
    category: { name: string };
  };
  location: { name: string };
  quantity: number;
  minQty: number | null;
  minUnit: string | null;
  minBase: number | null;
}

/** Excel de existencias o bajo stock (una fila por producto y sede) */
export async function buildInventoryExcel(rows: ExportRow[], title: string) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SAGY';
  const sheet = wb.addWorksheet(title, {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheet.columns = [
    { header: 'CODIGO', width: 16 },
    { header: 'PRODUCTO', width: 38 },
    { header: 'MARCA', width: 16 },
    { header: 'CATEGORIA', width: 18 },
    { header: 'SEDE', width: 16 },
    { header: 'TOTAL', width: 10 },
    { header: 'UNIDAD', width: 10 },
    { header: 'CAJAS CERRADAS', width: 16 },
    { header: 'PAQUETES (TOTAL)', width: 17 },
    { header: 'SUELTAS', width: 10 },
    { header: 'MINIMO', width: 16 },
    { header: 'FALTAN', width: 10 },
    { header: 'ESTADO', width: 13 },
  ];
  const header = sheet.getRow(1);
  header.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E3A8A' },
    };
    cell.alignment = { horizontal: 'center' };
  });

  for (const r of rows) {
    const b = breakdown(r.quantity, r.product);
    const status = stockStatus(r.quantity, r.minBase);
    const row = sheet.addRow([
      r.product.code,
      r.product.name,
      r.product.brand.name,
      r.product.category.name,
      r.location.name,
      r.quantity,
      r.product.baseUnit,
      r.product.unitsPerBox ? b.boxes : '',
      r.product.unitsPerPackage ? b.packages : '',
      b.loose,
      r.minQty ? `${r.minQty} ${r.minUnit}` : '',
      r.minBase ? Math.max(0, r.minBase - r.quantity) || '' : '',
      STATUS_LABEL[status],
    ]);
    if (status === 'OUT' || status === 'LOW') {
      row.getCell(13).font = {
        bold: true,
        color: { argb: status === 'OUT' ? 'FFB91C1C' : 'FFB45309' },
      };
    }
  }
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: 13 },
  };
  return Buffer.from(await wb.xlsx.writeBuffer());
}
