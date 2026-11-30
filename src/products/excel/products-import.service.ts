import { BadRequestException, Injectable } from '@nestjs/common';
import { BaseUnit, Prisma } from '@prisma/client';
import { AuditAction } from '../../audit/audit-actions';
import { AuditService } from '../../audit/audit.service';
import { normalizeKey, upperClean } from '../../common/text';
import type { AuthUser, RequestContext } from '../../common/types/auth-user';
import { PrismaService } from '../../prisma/prisma.service';
import { PRODUCT_CODE_MESSAGE, PRODUCT_CODE_REGEX } from '../dto/product.dto';
import { resolvePackaging } from '../packaging';
import {
  ProductsService,
  buildSearchText,
  cleanAlternativeNames,
} from '../products.service';
import { ALT_NAMES_SEPARATOR } from './product-columns';
import { ProductsExcelService, RawProductRow } from './products-excel.service';

const MAX_ROWS = 5000;
const INSERT_CHUNK = 500;

export interface ImportRowError {
  row: number;
  code: string | null;
  name: string | null;
  errors: string[];
}

export interface ImportReport {
  fileName: string;
  totalRows: number;
  created: number;
  failed: number;
  createdItems: { row: number; code: string; name: string; barcode: string }[];
  errors: ImportRowError[];
  newBrands: string[];
}

interface ValidRow {
  row: number;
  code: string;
  name: string;
  alternativeNames: string[];
  brandName: string;
  brandKey: string;
  categoryId: string;
  baseUnit: BaseUnit;
  unitsPerPackage: number | null;
  packagesPerBox: number | null;
  unitsPerBox: number | null;
}

function parseQty(raw: string | undefined, label: string, errors: string[]) {
  if (raw === undefined || raw === '') return null;
  const n = Number(raw.replace(/\s/g, '').replace(',', '.'));
  if (!Number.isInteger(n) || n <= 0) {
    errors.push(
      `${label} debe ser un número entero mayor a 0 (se recibió "${raw}")`,
    );
    return null;
  }
  return n;
}

@Injectable()
export class ProductsImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly excel: ProductsExcelService,
    private readonly products: ProductsService,
  ) {}

  async import(
    actor: AuthUser,
    file: { buffer: Buffer; originalname: string },
    ctx: RequestContext,
  ): Promise<ImportReport> {
    const rows = await this.excel.parse(file.buffer);
    if (rows.length === 0) {
      throw new BadRequestException(
        'El archivo no tiene productos (la hoja está vacía)',
      );
    }
    if (rows.length > MAX_ROWS) {
      throw new BadRequestException(
        `El archivo tiene ${rows.length} filas; el máximo por importación es ${MAX_ROWS}`,
      );
    }

    // Catálogos actuales
    const [categories, brands] = await Promise.all([
      this.prisma.category.findMany(),
      this.prisma.brand.findMany(),
    ]);
    const categoryByKey = new Map(categories.map((c) => [c.normalizedName, c]));
    const brandByKey = new Map(brands.map((b) => [b.normalizedName, b]));
    const activeCategoryNames = categories
      .filter((c) => c.isActive)
      .map((c) => c.name)
      .join(', ');

    // 1) Validación fila por fila
    const errors = new Map<number, ImportRowError>();
    const addError = (r: RawProductRow, msg: string) => {
      const entry = errors.get(r.row) ?? {
        row: r.row,
        code: r.values.code ? upperClean(r.values.code) : null,
        name: r.values.name ? upperClean(r.values.name) : null,
        errors: [],
      };
      entry.errors.push(msg);
      errors.set(r.row, entry);
    };

    const candidates: ValidRow[] = [];
    for (const r of rows) {
      const v = r.values;
      const rowErrors: string[] = [];

      const code = v.code ? upperClean(v.code) : '';
      if (!code) rowErrors.push('Falta el CODIGO');
      else if (!PRODUCT_CODE_REGEX.test(code))
        rowErrors.push(PRODUCT_CODE_MESSAGE);

      const name = v.name ? upperClean(v.name) : '';
      if (!name) rowErrors.push('Falta el NOMBRE');
      else if (name.length > 150)
        rowErrors.push('El NOMBRE supera los 150 caracteres');

      const brandName = v.brand ? upperClean(v.brand) : '';
      if (!brandName) rowErrors.push('Falta la MARCA');
      else if (brandName.length > 80)
        rowErrors.push('La MARCA supera los 80 caracteres');
      const existingBrand = brandName
        ? brandByKey.get(normalizeKey(brandName))
        : undefined;
      if (existingBrand && !existingBrand.isActive) {
        rowErrors.push(`La marca ${existingBrand.name} está desactivada`);
      }

      let categoryId = '';
      if (!v.category) rowErrors.push('Falta la CATEGORIA');
      else {
        const cat = categoryByKey.get(normalizeKey(v.category));
        if (!cat) {
          rowErrors.push(
            `La categoría "${upperClean(v.category)}" no existe. Usa una de: ${activeCategoryNames}`,
          );
        } else if (!cat.isActive) {
          rowErrors.push(`La categoría ${cat.name} está desactivada`);
        } else categoryId = cat.id;
      }

      let baseUnit: BaseUnit = BaseUnit.PIEZA;
      if (v.baseUnit) {
        const unit = normalizeKey(v.baseUnit);
        const match =
          unit === 'PIEZA' ||
          unit === 'PIEZAS' ||
          unit === 'PZA' ||
          unit === 'PZAS'
            ? BaseUnit.PIEZA
            : unit === 'UNIDAD' ||
                unit === 'UNIDADES' ||
                unit === 'UND' ||
                unit === 'UNID'
              ? BaseUnit.UNIDAD
              : null;
        if (!match)
          rowErrors.push(
            `UNIDAD BASE debe ser PIEZA o UNIDAD (se recibió "${v.baseUnit}")`,
          );
        else baseUnit = match;
      }

      const upp = parseQty(
        v.unitsPerPackage,
        'UNIDADES POR PAQUETE',
        rowErrors,
      );
      const ppb = parseQty(v.packagesPerBox, 'PAQUETES POR CAJA', rowErrors);
      const upb = parseQty(v.unitsPerBox, 'UNIDADES POR CAJA', rowErrors);
      let packaging = {
        unitsPerPackage: upp,
        packagesPerBox: ppb,
        unitsPerBox: upb,
      };
      if (!rowErrors.some((e) => e.includes('número entero'))) {
        const resolved = resolvePackaging(packaging);
        if (!resolved.ok) rowErrors.push(`Empaque: ${resolved.error}`);
        else packaging = resolved.value;
      }

      const alternativeNames = cleanAlternativeNames(
        (v.alternativeNames ?? '').split(ALT_NAMES_SEPARATOR),
        name,
      );
      if (alternativeNames.length > 15)
        rowErrors.push('Máximo 15 nombres alternativos');
      if (alternativeNames.some((n) => n.length > 100)) {
        rowErrors.push(
          'Cada nombre alternativo debe tener máximo 100 caracteres',
        );
      }

      if (rowErrors.length) {
        rowErrors.forEach((e) => addError(r, e));
        continue;
      }
      candidates.push({
        row: r.row,
        code,
        name,
        alternativeNames,
        brandName,
        brandKey: normalizeKey(brandName),
        categoryId,
        baseUnit,
        ...packaging,
      });
    }

    // 2) Códigos repetidos dentro del archivo (se rechazan TODAS las filas repetidas)
    const rowsByCode = new Map<string, number[]>();
    for (const r of rows) {
      const code = r.values.code ? upperClean(r.values.code) : '';
      if (code) rowsByCode.set(code, [...(rowsByCode.get(code) ?? []), r.row]);
    }
    for (const [code, rowNums] of rowsByCode) {
      if (rowNums.length > 1) {
        for (const rowNum of rowNums) {
          const raw = rows.find((r) => r.row === rowNum)!;
          addError(
            raw,
            `CODIGO ${code} repetido en el archivo (filas ${rowNums.join(', ')})`,
          );
        }
      }
    }

    // 3) Códigos que ya existen en el sistema
    const candidateCodes = candidates.map((c) => c.code);
    const existing = candidateCodes.length
      ? await this.prisma.product.findMany({
          where: { code: { in: candidateCodes } },
          select: { code: true, name: true },
        })
      : [];
    const existingByCode = new Map(existing.map((p) => [p.code, p.name]));
    for (const c of candidates) {
      const existingName = existingByCode.get(c.code);
      if (existingName !== undefined) {
        addError(
          rows.find((r) => r.row === c.row)!,
          `El CODIGO ${c.code} ya existe en el sistema (${existingName})`,
        );
      }
    }

    const valid = candidates.filter((c) => !errors.has(c.row));

    // 4) Crear marcas nuevas (una sola vez cada una)
    const newBrands = new Map<string, string>();
    for (const c of valid) {
      if (!brandByKey.has(c.brandKey) && !newBrands.has(c.brandKey)) {
        newBrands.set(c.brandKey, c.brandName);
      }
    }
    if (newBrands.size) {
      await this.prisma.brand.createMany({
        data: [...newBrands].map(([normalizedName, name]) => ({
          name,
          normalizedName,
        })),
        skipDuplicates: true,
      });
      const created = await this.prisma.brand.findMany({
        where: { normalizedName: { in: [...newBrands.keys()] } },
      });
      created.forEach((b) => brandByKey.set(b.normalizedName, b));
    }

    // 5) Códigos de barras y guardado por bloques
    const barcodes = await this.products.allocateBarcodes(valid.length);
    const data: Prisma.ProductCreateManyInput[] = valid.map((c, i) => ({
      code: c.code,
      name: c.name,
      alternativeNames: c.alternativeNames,
      barcode: barcodes[i],
      baseUnit: c.baseUnit,
      unitsPerPackage: c.unitsPerPackage,
      packagesPerBox: c.packagesPerBox,
      unitsPerBox: c.unitsPerBox,
      searchText: buildSearchText({ ...c, barcode: barcodes[i] }),
      brandId: brandByKey.get(c.brandKey)!.id,
      categoryId: c.categoryId,
      createdById: actor.id,
    }));
    for (let i = 0; i < data.length; i += INSERT_CHUNK) {
      await this.prisma.product.createMany({
        data: data.slice(i, i + INSERT_CHUNK),
      });
    }

    const report: ImportReport = {
      fileName: file.originalname,
      totalRows: rows.length,
      created: valid.length,
      failed: errors.size,
      createdItems: valid.map((c, i) => ({
        row: c.row,
        code: c.code,
        name: c.name,
        barcode: barcodes[i],
      })),
      errors: [...errors.values()].sort((a, b) => a.row - b.row),
      newBrands: [...newBrands.values()],
    };

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.PRODUCTS_IMPORTED,
      entity: 'Product',
      details: {
        target: file.originalname,
        totalRows: report.totalRows,
        created: report.created,
        failed: report.failed,
        newBrands: report.newBrands,
      },
    });
    return report;
  }
}
