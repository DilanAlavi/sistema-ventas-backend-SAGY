import { normalizeKey } from '../../common/text';

/** Columnas del Excel de productos (plantilla, importación y exportación) */
export const IMPORT_COLUMNS = [
  { key: 'code', header: 'CODIGO', required: true, width: 18 },
  { key: 'name', header: 'NOMBRE', required: true, width: 40 },
  {
    key: 'alternativeNames',
    header: 'NOMBRES ALTERNATIVOS',
    required: false,
    width: 40,
  },
  { key: 'brand', header: 'MARCA', required: true, width: 20 },
  { key: 'category', header: 'CATEGORIA', required: true, width: 20 },
  { key: 'baseUnit', header: 'UNIDAD BASE', required: false, width: 14 },
  {
    key: 'unitsPerPackage',
    header: 'UNIDADES POR PAQUETE',
    required: false,
    width: 22,
  },
  {
    key: 'packagesPerBox',
    header: 'PAQUETES POR CAJA',
    required: false,
    width: 20,
  },
  {
    key: 'unitsPerBox',
    header: 'UNIDADES POR CAJA',
    required: false,
    width: 20,
  },
] as const;

export type ColumnKey = (typeof IMPORT_COLUMNS)[number]['key'];

/** "Código *", "CODIGO", "codigo (obligatorio)" → "CODIGO" */
export function normalizeHeader(text: string) {
  return normalizeKey(text.replace(/\(.*?\)/g, '').replace(/[*:]/g, ''));
}

const HEADER_ALIASES: Record<string, ColumnKey> = {
  CODIGO: 'code',
  'CODIGO PRODUCTO': 'code',
  'CODIGO DE PRODUCTO': 'code',
  NOMBRE: 'name',
  PRODUCTO: 'name',
  'NOMBRES ALTERNATIVOS': 'alternativeNames',
  'NOMBRE ALTERNATIVO': 'alternativeNames',
  ALTERNATIVOS: 'alternativeNames',
  MARCA: 'brand',
  CATEGORIA: 'category',
  'UNIDAD BASE': 'baseUnit',
  UNIDAD: 'baseUnit',
  'UNIDADES POR PAQUETE': 'unitsPerPackage',
  'UNID POR PAQUETE': 'unitsPerPackage',
  'PAQUETES POR CAJA': 'packagesPerBox',
  'UNIDADES POR CAJA': 'unitsPerBox',
  'UNID POR CAJA': 'unitsPerBox',
};

export function columnForHeader(text: string): ColumnKey | undefined {
  return HEADER_ALIASES[normalizeHeader(text)];
}

/** Separador para nombres alternativos dentro de una celda */
export const ALT_NAMES_SEPARATOR = ';';
