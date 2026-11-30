import { BadRequestException, Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { describePackaging } from '../packaging';
import type { ProductWithRelations } from '../products.service';
import {
  ALT_NAMES_SEPARATOR,
  ColumnKey,
  IMPORT_COLUMNS,
  columnForHeader,
} from './product-columns';

export interface RawProductRow {
  /** Número de fila en Excel (para los mensajes de error) */
  row: number;
  values: Partial<Record<ColumnKey, string>>;
}

const HEADER_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FF1E3A8A' },
};
const REQUIRED_FILL: ExcelJS.Fill = {
  type: 'pattern',
  pattern: 'solid',
  fgColor: { argb: 'FFB91C1C' },
};

const EXAMPLES = [
  [
    'COD-PVC-12',
    'CODO PVC 1/2"',
    'CODO MEDIA; CODO 1/2 PULGADA',
    'TIGRE',
    'PLOMERÍA',
    'PIEZA',
    50,
    17,
    850,
  ],
  [
    'GRA-500',
    'GRASA MULTIUSO 500G',
    'GRASA AUTOMOTRIZ',
    'SHELL',
    'MECÁNICA',
    'UNIDAD',
    24,
    '',
    '',
  ],
  [
    'BOM-05HP',
    'BOMBA DE AGUA 0.5 HP',
    'BOMBA PERIFÉRICA',
    'PEDROLLO',
    'PLOMERÍA',
    'PIEZA',
    '',
    '',
    1,
  ],
  [
    'TOM-DOB',
    'TOMACORRIENTE DOBLE',
    '',
    'BTICINO',
    'ELECTRICIDAD',
    'PIEZA',
    '',
    '',
    '',
  ],
];

@Injectable()
export class ProductsExcelService {
  /** Plantilla para la importación masiva */
  async buildTemplate(categories: string[]): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'SAGY';

    const sheet = wb.addWorksheet('PRODUCTOS', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    this.writeHeader(sheet, true);

    // Listas desplegables
    const lists = wb.addWorksheet('LISTAS', { state: 'veryHidden' });
    lists.getCell('A1').value = 'CATEGORIAS';
    categories.forEach((c, i) => (lists.getCell(`A${i + 2}`).value = c));
    lists.getCell('B1').value = 'UNIDADES';
    lists.getCell('B2').value = 'PIEZA';
    lists.getCell('B3').value = 'UNIDAD';

    const catCol = this.colLetter('category');
    const unitCol = this.colLetter('baseUnit');
    for (let r = 2; r <= 5001; r++) {
      sheet.getCell(`${catCol}${r}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [`LISTAS!$A$2:$A$${Math.max(2, categories.length + 1)}`],
        showErrorMessage: true,
        errorTitle: 'Categoría no válida',
        error: 'Elige una categoría de la lista',
      };
      sheet.getCell(`${unitCol}${r}`).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['LISTAS!$B$2:$B$3'],
      };
    }

    const examples = wb.addWorksheet('EJEMPLOS');
    this.writeHeader(examples, false);
    EXAMPLES.forEach((r) => examples.addRow(r));

    const help = wb.addWorksheet('INSTRUCCIONES');
    help.getColumn(1).width = 110;
    const lines = [
      'CÓMO LLENAR LA PLANTILLA DE PRODUCTOS',
      '',
      '1. Llena los productos en la hoja PRODUCTOS, una fila por producto (desde la fila 2).',
      '2. Columnas obligatorias (en rojo): CODIGO, NOMBRE, MARCA y CATEGORIA.',
      '3. Todo se convierte a MAYÚSCULAS automáticamente.',
      '4. El CODIGO no puede repetirse, ni en el archivo ni con productos que ya existen.',
      `5. NOMBRES ALTERNATIVOS: varios separados por punto y coma (${ALT_NAMES_SEPARATOR}). Ej: CODO MEDIA; CODO 1/2 PULGADA`,
      '6. Si la MARCA no existe, se crea automáticamente.',
      `7. CATEGORIA debe ser una de: ${categories.join(', ')}`,
      '8. UNIDAD BASE: PIEZA o UNIDAD (si se deja vacío, se usa PIEZA).',
      '9. El código de barras lo genera el sistema; no lo pongas aquí.',
      '',
      'EMPAQUE (CAJA → PAQUETE → PIEZA/UNIDAD). Deja vacío lo que no aplique:',
      '   • Caja con paquetes (CODO 1/2"): UNIDADES POR PAQUETE = 50, PAQUETES POR CAJA = 17 → el sistema calcula 850 por caja.',
      '   • Solo paquete (GRASA): UNIDADES POR PAQUETE = 24.',
      '   • Caja sin paquetes (BOMBA): UNIDADES POR CAJA = 1.',
      '   • Se vende suelto: deja las tres columnas vacías.',
      '',
      'Las filas con errores NO se suben; el resto sí. Al final verás un resumen con cada error.',
      'Mira la hoja EJEMPLOS para ver productos de muestra.',
    ];
    lines.forEach((l, i) => {
      const cell = help.getCell(`A${i + 1}`);
      cell.value = l;
      if (i === 0) cell.font = { bold: true, size: 14 };
    });

    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  /** Exporta productos con el mismo formato de la plantilla + datos del sistema */
  async buildExport(products: ProductWithRelations[]): Promise<Buffer> {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'SAGY';
    const sheet = wb.addWorksheet('PRODUCTOS', {
      views: [{ state: 'frozen', ySplit: 1 }],
    });
    this.writeHeader(sheet, false, [
      { header: 'CODIGO DE BARRAS', width: 18 },
      { header: 'EMPAQUE', width: 42 },
      { header: 'ESTADO', width: 12 },
    ]);

    for (const p of products) {
      sheet.addRow([
        p.code,
        p.name,
        p.alternativeNames.join(`${ALT_NAMES_SEPARATOR} `),
        p.brand.name,
        p.category.name,
        p.baseUnit,
        p.unitsPerPackage ?? '',
        p.packagesPerBox ?? '',
        p.unitsPerBox ?? '',
        p.barcode,
        describePackaging(p, p.baseUnit),
        p.isActive ? 'ACTIVO' : 'INACTIVO',
      ]);
    }
    // El código de barras como texto (si no, Excel lo muestra como 2,0E+12)
    sheet.getColumn(IMPORT_COLUMNS.length + 1).numFmt = '@';
    sheet.autoFilter = {
      from: { row: 1, column: 1 },
      to: { row: 1, column: IMPORT_COLUMNS.length + 3 },
    };
    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  /** Lee el Excel subido y devuelve las filas con sus valores como texto */
  async parse(buffer: Buffer): Promise<RawProductRow[]> {
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buffer as unknown as ArrayBuffer);
    } catch {
      throw new BadRequestException(
        'No se pudo leer el archivo. Asegúrate de que sea un Excel (.xlsx)',
      );
    }

    const sheet =
      wb.worksheets.find((s) => s.name.trim().toUpperCase() === 'PRODUCTOS') ??
      wb.worksheets[0];
    if (!sheet) throw new BadRequestException('El archivo no tiene hojas');

    // Encabezados: se reconocen por nombre (no importa el orden)
    const map = new Map<number, ColumnKey>();
    sheet.getRow(1).eachCell((cell, col) => {
      const key = columnForHeader(cell.text ?? '');
      if (key && ![...map.values()].includes(key)) map.set(col, key);
    });

    const missing = IMPORT_COLUMNS.filter(
      (c) => c.required && ![...map.values()].includes(c.key),
    ).map((c) => c.header);
    if (missing.length) {
      throw new BadRequestException(
        `Faltan columnas obligatorias en la fila 1: ${missing.join(', ')}. Descarga la plantilla para ver el formato.`,
      );
    }

    const rows: RawProductRow[] = [];
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber === 1) return;
      const values: RawProductRow['values'] = {};
      let hasData = false;
      for (const [col, key] of map) {
        const text = (row.getCell(col).text ?? '').trim();
        if (text) {
          values[key] = text;
          hasData = true;
        }
      }
      if (hasData) rows.push({ row: rowNumber, values });
    });
    return rows;
  }

  private writeHeader(
    sheet: ExcelJS.Worksheet,
    markRequired: boolean,
    extra: { header: string; width: number }[] = [],
  ) {
    const cols = [
      ...IMPORT_COLUMNS.map((c) => ({
        header: c.header,
        width: c.width,
        required: c.required,
      })),
      ...extra.map((e) => ({ ...e, required: false })),
    ];
    sheet.columns = cols.map((c) => ({ header: c.header, width: c.width }));
    const header = sheet.getRow(1);
    header.height = 22;
    cols.forEach((c, i) => {
      const cell = header.getCell(i + 1);
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = markRequired && c.required ? REQUIRED_FILL : HEADER_FILL;
      cell.alignment = { vertical: 'middle', horizontal: 'center' };
    });
  }

  private colLetter(key: ColumnKey) {
    const index = IMPORT_COLUMNS.findIndex((c) => c.key === key);
    return String.fromCharCode(65 + index);
  }
}
