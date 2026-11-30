import { BadRequestException, Injectable } from '@nestjs/common';
import { PresentationKind, PriceMode } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { normalizeKey, upperClean } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import type { PresentationDto, PriceCellDto } from './dto/prices.dto';
import { KIND_LABEL, KIND_UNITS, presentationUnits } from './pricing';
import { PricesService } from './prices.service';

const BASE_HEADERS = [
  'CODIGO',
  'PRODUCTO',
  'ZONA',
  'PRESENTACION',
  'UNIDADES',
  'COSTO',
];
const MAX_ROWS = 20_000;

/** "juego de 4" → JUEGO 4 · "media docena" → MEDIA_DOCENA … */
function kindFromName(
  name: string,
): { kind: PresentationKind; units: number | null } | null {
  const n = normalizeKey(name);
  if (n === 'PIEZA' || n === 'UNIDAD' || n === 'PZA')
    return { kind: 'PIEZA', units: null };
  if (n === 'PAR') return { kind: 'PAR', units: null };
  if (n === 'MEDIA DOCENA') return { kind: 'MEDIA_DOCENA', units: null };
  if (n === 'DOCENA') return { kind: 'DOCENA', units: null };
  if (n === 'PAQUETE') return { kind: 'PAQUETE', units: null };
  if (n === 'CAJA') return { kind: 'CAJA', units: null };
  const juego = /^JUEGO(?: DE)? (\d+)$/.exec(n);
  if (juego) return { kind: 'JUEGO', units: Number(juego[1]) };
  return null;
}

function parseMoney(raw: string): number | null {
  const v = Number(raw.replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) / 100 : null;
}

export interface PriceImportReport {
  fileName: string;
  totalRows: number;
  productsUpdated: number;
  changes: number;
  errors: { row: number; code: string | null; errors: string[] }[];
}

@Injectable()
export class PricesExcelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly prices: PricesService,
    private readonly audit: AuditService,
  ) {}

  /** Excel con todos los productos activos (sirve también como plantilla) */
  async export(zoneId?: string): Promise<Buffer> {
    const [lists, zones, products] = await Promise.all([
      this.prisma.priceList.findMany({
        where: { isActive: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.priceZone.findMany({
        where: { isActive: true, ...(zoneId ? { id: zoneId } : {}) },
        orderBy: { name: 'asc' },
      }),
      this.prisma.product.findMany({
        where: { isActive: true },
        orderBy: { code: 'asc' },
        include: {
          presentations: {
            where: { isActive: true },
            orderBy: { sortOrder: 'asc' },
            include: { prices: true },
          },
        },
      }),
    ]);

    const wb = new ExcelJS.Workbook();
    wb.creator = 'SAGY';
    const sheet = wb.addWorksheet('PRECIOS', {
      views: [{ state: 'frozen', ySplit: 1, xSplit: 2 }],
    });
    const headers = [...BASE_HEADERS, ...lists.map((l) => l.name)];
    sheet.columns = headers.map((h, i) => ({
      header: h,
      width: [14, 36, 14, 16, 10, 10][i] ?? 11,
    }));
    sheet.getRow(1).eachCell((cell, col) => {
      cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: col > BASE_HEADERS.length ? 'FF047857' : 'FF1E3A8A' },
      };
      cell.alignment = { horizontal: 'center' };
    });

    for (const p of products) {
      // Sin presentaciones aún: sugerimos PIEZA, PAQUETE y CAJA según su empaque
      const pres =
        p.presentations.length > 0
          ? p.presentations
          : [
              {
                kind: 'PIEZA' as const,
                name: 'PIEZA',
                units: null,
                costPrice: null,
                prices: [],
                id: '',
              },
              ...(p.unitsPerPackage
                ? [
                    {
                      kind: 'PAQUETE' as const,
                      name: 'PAQUETE',
                      units: null,
                      costPrice: null,
                      prices: [],
                      id: '',
                    },
                  ]
                : []),
              ...(p.unitsPerBox
                ? [
                    {
                      kind: 'CAJA' as const,
                      name: 'CAJA',
                      units: null,
                      costPrice: null,
                      prices: [],
                      id: '',
                    },
                  ]
                : []),
            ];
      for (const zone of zones) {
        for (const x of pres) {
          const row = [
            p.code,
            p.name,
            zone.name,
            x.name,
            presentationUnits(x, p) ?? '',
            x.costPrice !== null ? Number(x.costPrice) : '',
            ...lists.map((l) => {
              const rows = x.prices as {
                zoneId: string;
                priceListId: string;
                mode: string;
                amount: unknown;
              }[];
              const price = rows.find(
                (r) => r.zoneId === zone.id && r.priceListId === l.id,
              );
              if (!price) return '';
              return price.mode === 'FIXED' ? Number(price.amount) : 'AUTO';
            }),
          ];
          sheet.addRow(row);
        }
      }
    }
    for (let c = 6; c <= headers.length; c++)
      sheet.getColumn(c).numFmt = '0.00';

    const help = wb.addWorksheet('INSTRUCCIONES');
    help.getColumn(1).width = 110;
    [
      'CÓMO LLENAR LOS PRECIOS',
      '',
      '• Una fila por producto + zona + presentación (PIEZA, PAR, JUEGO DE 4, MEDIA DOCENA, DOCENA, PAQUETE, CAJA).',
      '• COSTO: precio con el que compras esa presentación (opcional).',
      '• Columnas verdes (tipos de cliente): el precio de esa presentación para ese tipo de cliente.',
      '    - Un número → ese precio.',
      '    - AUTO → se calcula desde la presentación inmediatamente mayor y se redondea hacia arriba al Bs entero.',
      '      Ej: DOCENA 55 → PIEZA AUTO = 55 ÷ 12 = 4.58 → 5.',
      '    - Un guion ( - ) → quita el precio (esa presentación no se vende a ese cliente).',
      '    - Vacío → no se cambia nada.',
      '• Si un tipo de cliente no tiene precio, el sistema usa el de su tipo de respaldo (configuración).',
      '• Para agregar presentaciones nuevas (ej: PAR o JUEGO DE 4) agrega filas con ese nombre.',
    ].forEach((t, i) => {
      const cell = help.getCell(`A${i + 1}`);
      cell.value = t;
      if (i === 0) cell.font = { bold: true, size: 14 };
    });

    return Buffer.from(await wb.xlsx.writeBuffer());
  }

  async import(
    actor: AuthUser,
    file: { buffer: Buffer; originalname: string },
    ctx: RequestContext,
  ): Promise<PriceImportReport> {
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(file.buffer as unknown as ArrayBuffer);
    } catch {
      throw new BadRequestException(
        'No se pudo leer el archivo. Debe ser un Excel (.xlsx)',
      );
    }
    const sheet =
      wb.worksheets.find((s) => s.name.trim().toUpperCase() === 'PRECIOS') ??
      wb.worksheets[0];
    if (!sheet) throw new BadRequestException('El archivo no tiene hojas');

    const [lists, zones] = await Promise.all([
      this.prisma.priceList.findMany({ where: { isActive: true } }),
      this.prisma.priceZone.findMany({ where: { isActive: true } }),
    ]);
    const listByKey = new Map(lists.map((l) => [l.normalizedName, l]));
    const zoneByKey = new Map(zones.map((z) => [z.normalizedName, z]));

    // Encabezados
    const col: Record<string, number> = {};
    const listCols = new Map<number, string>();
    sheet.getRow(1).eachCell((cell, c) => {
      const h = normalizeKey(cell.text ?? '');
      if (BASE_HEADERS.includes(h)) col[h] = c;
      else if (listByKey.has(h)) listCols.set(c, listByKey.get(h)!.id);
    });
    for (const h of ['CODIGO', 'ZONA', 'PRESENTACION']) {
      if (!col[h])
        throw new BadRequestException(
          `Falta la columna ${h}. Exporta el Excel de precios para ver el formato.`,
        );
    }

    // Filas agrupadas por producto
    type Row = {
      row: number;
      cells: Record<string, string>;
      lists: Map<string, string>;
    };
    const byCode = new Map<string, Row[]>();
    let totalRows = 0;
    sheet.eachRow({ includeEmpty: false }, (r, n) => {
      if (n === 1) return;
      const code = upperClean(r.getCell(col.CODIGO).text ?? '');
      if (!code) return;
      totalRows++;
      const cells: Record<string, string> = {};
      for (const [h, c] of Object.entries(col))
        cells[h] = (r.getCell(c).text ?? '').trim();
      const listValues = new Map<string, string>();
      for (const [c, listId] of listCols)
        listValues.set(listId, (r.getCell(c).text ?? '').trim());
      byCode.set(code, [
        ...(byCode.get(code) ?? []),
        { row: n, cells, lists: listValues },
      ]);
    });
    if (totalRows === 0)
      throw new BadRequestException('El archivo no tiene filas de precios');
    if (totalRows > MAX_ROWS)
      throw new BadRequestException(`Máximo ${MAX_ROWS} filas por archivo`);

    const products = await this.prisma.product.findMany({
      where: { code: { in: [...byCode.keys()] } },
      include: { presentations: { include: { prices: true } } },
    });
    const productByCode = new Map(products.map((p) => [p.code, p]));

    const errors: PriceImportReport['errors'] = [];
    let productsUpdated = 0;
    let changes = 0;

    for (const [code, rows] of byCode) {
      const product = productByCode.get(code);
      if (!product) {
        rows.forEach((r) =>
          errors.push({
            row: r.row,
            code,
            errors: [`El producto ${code} no existe`],
          }),
        );
        continue;
      }

      // Estado actual del producto → se le aplican los cambios del Excel
      const presentations: (PresentationDto & {
        effectiveUnits: number | null;
      })[] = product.presentations.map((p) => ({
        id: p.id,
        kind: p.kind,
        name: p.name,
        units: p.units,
        costPrice: p.costPrice !== null ? Number(p.costPrice) : null,
        effectiveUnits: presentationUnits(p, product),
      }));
      const cells = new Map<string, PriceCellDto>(
        product.presentations.flatMap((p) =>
          p.prices.map((r) => [
            `${r.presentationId}|${r.zoneId}|${r.priceListId}`,
            {
              presentationId: r.presentationId,
              zoneId: r.zoneId,
              priceListId: r.priceListId,
              mode: r.mode,
              amount: r.amount !== null ? Number(r.amount) : undefined,
              sourcePresentationId: r.sourcePresentationId ?? undefined,
            },
          ]),
        ),
      );
      const autoCells: { key: string; presentationId: string }[] = [];
      const productErrors: { row: number; errors: string[] }[] = [];

      for (const r of rows) {
        const rowErrors: string[] = [];
        const zone = zoneByKey.get(normalizeKey(r.cells.ZONA ?? ''));
        if (!zone) rowErrors.push(`La zona "${r.cells.ZONA}" no existe`);

        const presName = upperClean(r.cells.PRESENTACION ?? '');
        let pres = presentations.find(
          (p) => normalizeKey(p.name!) === normalizeKey(presName),
        );
        if (!pres && presName) {
          const inferred = kindFromName(presName);
          if (!inferred) {
            rowErrors.push(
              `Presentación "${presName}" no reconocida (usa PIEZA, PAR, JUEGO DE 4, MEDIA DOCENA, DOCENA, PAQUETE o CAJA)`,
            );
          } else {
            const units =
              inferred.kind === 'PAQUETE'
                ? product.unitsPerPackage
                : inferred.kind === 'CAJA'
                  ? product.unitsPerBox
                  : (KIND_UNITS[inferred.kind] ?? inferred.units);
            pres = {
              id: randomUUID(),
              kind: inferred.kind,
              name:
                inferred.kind === 'JUEGO'
                  ? presName
                  : KIND_LABEL[inferred.kind],
              units: inferred.units,
              costPrice: null,
              effectiveUnits: units,
            };
            presentations.push(pres);
          }
        } else if (!presName) rowErrors.push('Falta la PRESENTACION');

        if (pres && r.cells.COSTO !== undefined && r.cells.COSTO !== '') {
          if (r.cells.COSTO === '-') pres.costPrice = null;
          else {
            const cost = parseMoney(r.cells.COSTO);
            if (cost === null)
              rowErrors.push(`COSTO no válido: "${r.cells.COSTO}"`);
            else pres.costPrice = cost;
          }
        }

        if (pres && zone) {
          for (const [listId, raw] of r.lists) {
            if (!raw) continue;
            const key = `${pres.id}|${zone.id}|${listId}`;
            const v = raw.toUpperCase();
            if (v === '-' || v === 'X') cells.delete(key);
            else if (v === 'AUTO')
              autoCells.push({ key, presentationId: pres.id });
            else {
              const amount = parseMoney(raw);
              if (amount === null) rowErrors.push(`Precio no válido: "${raw}"`);
              else
                cells.set(key, {
                  presentationId: pres.id,
                  zoneId: zone.id,
                  priceListId: listId,
                  mode: PriceMode.FIXED,
                  amount,
                });
            }
          }
        }
        if (rowErrors.length)
          productErrors.push({ row: r.row, errors: rowErrors });
      }

      // AUTO: si ya era calculado se respeta su origen; si no, desde la presentación inmediatamente mayor
      for (const a of autoCells) {
        if (cells.get(a.key)?.mode === PriceMode.DERIVED) continue;
        const target = presentations.find((p) => p.id === a.presentationId)!;
        const bigger = presentations
          .filter((p) => (p.effectiveUnits ?? 0) > (target.effectiveUnits ?? 0))
          .sort((x, y) => (x.effectiveUnits ?? 0) - (y.effectiveUnits ?? 0))[0];
        const [, zoneId, priceListId] = a.key.split('|');
        if (!bigger) {
          const row = rows[0].row;
          productErrors.push({
            row,
            errors: [
              `${target.name}: AUTO necesita una presentación más grande de donde calcular`,
            ],
          });
          continue;
        }
        cells.set(a.key, {
          presentationId: target.id,
          zoneId,
          priceListId,
          mode: PriceMode.DERIVED,
          sourcePresentationId: bigger.id,
        });
      }

      if (productErrors.length) {
        productErrors.forEach((e) =>
          errors.push({ row: e.row, code, errors: e.errors }),
        );
        continue;
      }
      try {
        const n = await this.prices.applyPrices(
          actor,
          product.id,
          {
            saleMultiple: product.saleMultiple,
            wholesaleClosedOnly: product.wholesaleClosedOnly,
            presentations: presentations.map((p) => ({
              id: p.id,
              kind: p.kind,
              name: p.name,
              units: p.units,
              costPrice: p.costPrice,
            })),
            prices: [...cells.values()],
          },
          ctx,
          false,
        );
        if (n > 0) {
          productsUpdated++;
          changes += n;
        }
      } catch (e) {
        const message = e instanceof Error ? e.message : 'Error al guardar';
        errors.push({ row: rows[0].row, code, errors: [message] });
      }
    }

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.PRICES_IMPORTED,
      entity: 'Product',
      details: {
        target: file.originalname,
        totalRows,
        productsUpdated,
        changes,
        failed: errors.length,
      },
    });
    return {
      fileName: file.originalname,
      totalRows,
      productsUpdated,
      changes,
      errors: errors.sort((a, b) => a.row - b.row),
    };
  }
}
