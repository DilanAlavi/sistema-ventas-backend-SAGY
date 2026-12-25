import type ExcelJS from 'exceljs';

const BLUE = 'FF1E3A8A';
const STRIPE = 'FFF1F5F9';
export const THIN = { style: 'thin', color: { argb: 'FFCBD5E1' } } as const;
const SEPARATOR = { style: 'medium', color: { argb: 'FF64748B' } } as const;
const TONES = {
  green: ['FFD1FAE5', 'FF065F46'],
  amber: ['FFFEF3C7', 'FF92400E'],
  red: ['FFFEE2E2', 'FF991B1B'],
} as const;
type Tone = keyof typeof TONES;

export const FORMAT = {
  text: undefined,
  int: '#,##0',
  money: '#,##0.00',
  datetime: 'dd/mm/yyyy hh:mm',
  date: 'dd/mm/yyyy',
  percent: '0.0%',
} as const;

export interface ExcelColumn {
  title: string;
  width: number;
  kind?: keyof typeof FORMAT;
  /** Suma al pie, solo de lo que quede a la vista al filtrar */
  sum?: boolean;
  /** Total fijo al pie, cuando no es la suma de la columna */
  total?: number;
}
export interface ExcelRow {
  values: (string | number | Date | null)[];
  /** Las filas de una misma compra comparten fondo; una línea más gruesa las separa */
  group: number;
  /** Color de la última columna (estado) */
  tone?: Tone;
}

const letter = (sheet: ExcelJS.Worksheet, column: number) =>
  sheet.getColumn(column).letter;

/** Título y filtros aplicados. Devuelve la fila donde empieza la tabla */
export function writeHeading(
  sheet: ExcelJS.Worksheet,
  title: string,
  info: [string, string][],
) {
  sheet.getCell(1, 1).value = title;
  sheet.getCell(1, 1).font = { bold: true, size: 16, color: { argb: BLUE } };
  info.forEach(([label, value], i) => {
    sheet.getCell(i + 2, 1).value = label;
    sheet.getCell(i + 2, 1).font = { bold: true, color: { argb: 'FF475569' } };
    sheet.getCell(i + 2, 2).value = value;
  });
  return info.length + 3;
}

export function headerCell(cell: ExcelJS.Cell, title: string) {
  cell.value = title;
  cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  cell.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: BLUE },
  };
  cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
  cell.border = { left: THIN, right: THIN, top: THIN, bottom: THIN };
}

/** A4 horizontal ajustada al ancho; el encabezado se repite en cada página */
export function setupPrint(sheet: ExcelJS.Worksheet, headerRow?: number) {
  sheet.pageSetup = {
    ...sheet.pageSetup,
    orientation: 'landscape',
    paperSize: 9,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: {
      left: 0.25,
      right: 0.25,
      top: 0.5,
      bottom: 0.5,
      header: 0.3,
      footer: 0.3,
    },
    ...(headerRow ? { printTitlesRow: `${headerRow}:${headerRow}` } : {}),
  };
}

export function writeTable(
  wb: ExcelJS.Workbook,
  name: string,
  title: string,
  info: [string, string][],
  columns: ExcelColumn[],
  rows: ExcelRow[],
) {
  const sheet = wb.addWorksheet(name);
  const headerRow = writeHeading(sheet, title, info);
  columns.forEach((c, i) => {
    sheet.getColumn(i + 1).width = c.width;
    headerCell(sheet.getCell(headerRow, i + 1), c.title);
  });
  sheet.getRow(headerRow).height = 32;

  // Con una sola fila por grupo, la línea gruesa solo estorba
  const grouped = rows.some((r, i) => i > 0 && rows[i - 1].group === r.group);
  rows.forEach((r, index) => {
    const row = sheet.getRow(headerRow + 1 + index);
    const starts = grouped && index > 0 && rows[index - 1].group !== r.group;
    r.values.forEach((value, i) => {
      const cell = row.getCell(i + 1);
      const kind = columns[i].kind ?? 'text';
      cell.value = value;
      cell.border = {
        left: THIN,
        right: THIN,
        bottom: THIN,
        top: starts ? SEPARATOR : THIN,
      };
      cell.alignment = { vertical: 'top', wrapText: kind === 'text' };
      if (FORMAT[kind]) cell.numFmt = FORMAT[kind];
      if (r.group % 2)
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: STRIPE },
        };
    });
    if (r.tone) {
      const [background, text] = TONES[r.tone];
      const cell = row.getCell(columns.length);
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: background },
      };
      cell.font = { bold: true, color: { argb: text } };
    }
  });

  const last = headerRow + rows.length;
  if (rows.length) {
    const total = sheet.getRow(last + 1);
    total.getCell(1).value = 'TOTAL';
    columns.forEach((c, i) => {
      const cell = total.getCell(i + 1);
      cell.font = { bold: true };
      cell.border = { top: SEPARATOR };
      if (c.total !== undefined) {
        cell.value = c.total;
        cell.numFmt = FORMAT[c.kind ?? 'text'] ?? 'General';
      }
      if (!c.sum) return;
      const col = letter(sheet, i + 1);
      const cents = rows.reduce(
        (s, r) => s + Math.round(Number(r.values[i] ?? 0) * 100),
        0,
      );
      cell.value = {
        formula: `SUBTOTAL(109,${col}${headerRow + 1}:${col}${last})`,
        result: cents / 100,
      };
      cell.numFmt = FORMAT[c.kind ?? 'text'] ?? 'General';
    });
  }
  sheet.autoFilter = `A${headerRow}:${letter(sheet, columns.length)}${last}`;
  sheet.views = [{ state: 'frozen', ySplit: headerRow }];
  setupPrint(sheet, headerRow);
}
