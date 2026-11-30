import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { BaseUnit, Prisma, StockUnit } from '@prisma/client';
import { minToBase } from '../inventory/stock-math';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { paginate } from '../common/dto/pagination.dto';
import { normalizeKey, upperClean } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { buildInternalEan13 } from './barcode';
import {
  CreateProductDto,
  ExportProductsDto,
  PackagingFilter,
  QueryProductsDto,
  UpdateProductDto,
} from './dto/product.dto';
import { resolvePackaging } from './packaging';

export const productInclude = {
  brand: { select: { id: true, name: true } },
  category: { select: { id: true, name: true } },
  createdBy: {
    select: { id: true, username: true, firstName: true, lastName: true },
  },
} satisfies Prisma.ProductInclude;

export type ProductWithRelations = Prisma.ProductGetPayload<{
  include: typeof productInclude;
}>;

/** Texto normalizado para el buscador */
export function buildSearchText(p: {
  code: string;
  name: string;
  alternativeNames: string[];
  barcode: string;
}) {
  return normalizeKey(
    [p.code, p.name, ...p.alternativeNames, p.barcode].join(' | '),
  );
}

/** Quita repetidos y el propio nombre de la lista de alternativos */
export function cleanAlternativeNames(
  names: string[] | undefined,
  name: string,
) {
  const seen = new Set([normalizeKey(name)]);
  const result: string[] = [];
  for (const raw of names ?? []) {
    const n = upperClean(raw);
    const key = normalizeKey(n);
    if (n && !seen.has(key)) {
      seen.add(key);
      result.push(n);
    }
  }
  return result;
}

const TRACKED = [
  'code',
  'name',
  'alternativeNames',
  'baseUnit',
  'unitsPerPackage',
  'packagesPerBox',
  'unitsPerBox',
] as const;

@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ───────────────────────────── Consultas ─────────────────────────────

  buildWhere(q: ExportProductsDto): Prisma.ProductWhereInput {
    const where: Prisma.ProductWhereInput = {
      brandId: q.brandId,
      categoryId: q.categoryId,
      isActive:
        q.status === 'active'
          ? true
          : q.status === 'inactive'
            ? false
            : undefined,
      ...packagingWhere(q.packaging),
    };

    if (q.search) {
      const terms = normalizeKey(q.search).split(' ').filter(Boolean);
      where.AND = terms.map((term) => ({
        OR: [
          { searchText: { contains: term } },
          { brand: { normalizedName: { contains: term } } },
          { category: { normalizedName: { contains: term } } },
        ],
      }));
    }
    return where;
  }

  async findAll(q: QueryProductsDto) {
    const where = this.buildWhere(q);
    const [data, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        include: productInclude,
        orderBy: [{ [q.sortBy]: q.sortDir }, { code: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.product.count({ where }),
    ]);
    return paginate(data, total, q);
  }

  async findOne(id: string) {
    const product = await this.prisma.product.findUnique({
      where: { id },
      include: productInclude,
    });
    if (!product) throw new NotFoundException('Producto no encontrado');
    return product;
  }

  /** Resumen para la pantalla de empaques */
  async packagingSummary() {
    const [total, boxPackage, box, pack] = await Promise.all([
      this.prisma.product.count({ where: { isActive: true } }),
      this.prisma.product.count({
        where: { isActive: true, ...packagingWhere('BOX_PACKAGE') },
      }),
      this.prisma.product.count({
        where: { isActive: true, ...packagingWhere('BOX') },
      }),
      this.prisma.product.count({
        where: { isActive: true, ...packagingWhere('PACKAGE') },
      }),
    ]);
    return {
      total,
      BOX_PACKAGE: boxPackage,
      BOX: box,
      PACKAGE: pack,
      NONE: total - boxPackage - box - pack,
    };
  }

  // ───────────────────────────── Escritura ─────────────────────────────

  async create(actor: AuthUser, dto: CreateProductDto, ctx: RequestContext) {
    const packaging = this.packagingOrThrow(dto);
    // Validaciones en paralelo (menos espera contra la base de datos)
    const [, category] = await Promise.all([
      this.assertCodeFree(dto.code),
      this.activeCategory(dto.categoryId),
    ]);
    const [brand, [barcode]] = await Promise.all([
      this.getOrCreateBrand(actor, dto.brandName, ctx),
      this.allocateBarcodes(1),
    ]);
    const alternativeNames = cleanAlternativeNames(
      dto.alternativeNames,
      dto.name,
    );

    const product = await this.prisma.product.create({
      data: {
        code: dto.code,
        name: dto.name,
        alternativeNames,
        barcode,
        baseUnit: dto.baseUnit,
        ...packaging,
        searchText: buildSearchText({
          code: dto.code,
          name: dto.name,
          alternativeNames,
          barcode,
        }),
        brandId: brand.id,
        categoryId: category.id,
        createdById: actor.id,
      },
      include: productInclude,
    });

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.PRODUCT_CREATED,
      entity: 'Product',
      entityId: product.id,
      details: {
        target: `${product.code} · ${product.name}`,
        after: snapshot(product),
      },
    });
    return product;
  }

  async update(
    actor: AuthUser,
    id: string,
    dto: UpdateProductDto,
    ctx: RequestContext,
  ) {
    const current = await this.findOne(id);

    if (dto.code && dto.code !== current.code) {
      await this.assertCodeFree(dto.code);
    }

    const name = dto.name ?? current.name;
    const code = dto.code ?? current.code;
    const alternativeNames =
      dto.alternativeNames !== undefined || dto.name !== undefined
        ? cleanAlternativeNames(
            dto.alternativeNames ?? current.alternativeNames,
            name,
          )
        : current.alternativeNames;

    // null = quitar ese nivel; undefined = no se envió (se mantiene)
    const touchesPackaging =
      dto.unitsPerPackage !== undefined ||
      dto.packagesPerBox !== undefined ||
      dto.unitsPerBox !== undefined;
    const packaging = touchesPackaging
      ? this.packagingOrThrow({
          unitsPerPackage:
            dto.unitsPerPackage !== undefined
              ? dto.unitsPerPackage
              : current.unitsPerPackage,
          packagesPerBox:
            dto.packagesPerBox !== undefined
              ? dto.packagesPerBox
              : current.packagesPerBox,
          unitsPerBox:
            dto.unitsPerBox !== undefined
              ? dto.unitsPerBox
              : current.unitsPerBox,
        })
      : {};

    const categoryId =
      dto.categoryId && dto.categoryId !== current.categoryId
        ? (await this.activeCategory(dto.categoryId)).id
        : undefined;
    const brandId =
      dto.brandName &&
      normalizeKey(dto.brandName) !== normalizeKey(current.brand.name)
        ? (await this.getOrCreateBrand(actor, dto.brandName, ctx)).id
        : undefined;

    const updated = await this.prisma.product.update({
      where: { id },
      data: {
        code,
        name,
        alternativeNames,
        baseUnit: dto.baseUnit,
        ...packaging,
        brandId,
        categoryId,
        searchText: buildSearchText({
          code,
          name,
          alternativeNames,
          barcode: current.barcode,
        }),
      },
      include: productInclude,
    });

    if (touchesPackaging) await this.recalculateMinimums(updated);

    const before = snapshot(current);
    const after = snapshot(updated);
    const changedBefore: Record<string, Prisma.JsonValue> = {};
    const changedAfter: Record<string, Prisma.JsonValue> = {};
    for (const key of Object.keys(after)) {
      if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) {
        changedBefore[key] = before[key];
        changedAfter[key] = after[key];
      }
    }
    if (Object.keys(changedAfter).length > 0) {
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.PRODUCT_UPDATED,
        entity: 'Product',
        entityId: id,
        details: {
          target: `${updated.code} · ${updated.name}`,
          before: changedBefore,
          after: changedAfter,
        },
      });
    }
    return updated;
  }

  async setStatus(
    actor: AuthUser,
    id: string,
    isActive: boolean,
    ctx: RequestContext,
  ) {
    const current = await this.findOne(id);
    if (current.isActive === isActive) return current;
    const updated = await this.prisma.product.update({
      where: { id },
      data: { isActive },
      include: productInclude,
    });
    await this.audit.logFor(actor, ctx, {
      action: isActive
        ? AuditAction.PRODUCT_ACTIVATED
        : AuditAction.PRODUCT_DEACTIVATED,
      entity: 'Product',
      entityId: id,
      details: { target: `${updated.code} · ${updated.name}` },
    });
    return updated;
  }

  // ───────────────────────────── Utilidades ─────────────────────────────

  /**
   * Si cambia el empaque, los stocks mínimos definidos en PAQUETE o CAJA se
   * recalculan; si ese nivel ya no existe, el mínimo pasa a piezas/unidades.
   */
  private async recalculateMinimums(product: ProductWithRelations) {
    const levels = await this.prisma.stockLevel.findMany({
      where: {
        productId: product.id,
        minUnit: { in: [StockUnit.PAQUETE, StockUnit.CAJA] },
      },
    });
    await Promise.all(
      levels.map((level) => {
        const base = minToBase(level.minQty!, level.minUnit!, product);
        return this.prisma.stockLevel.update({
          where: { id: level.id },
          data: base.ok
            ? { minBase: base.value }
            : {
                minUnit: StockUnit.PIEZA,
                minQty: level.minBase,
                minBase: level.minBase,
              },
        });
      }),
    );
  }

  /** Reserva N códigos de barras únicos (una sola consulta) */
  async allocateBarcodes(count: number): Promise<string[]> {
    if (count <= 0) return [];
    const rows = await this.prisma.$queryRaw<{ seq: bigint }[]>`
      SELECT nextval('product_barcode_seq') AS seq
      FROM generate_series(1, ${count}::int)`;
    return rows.map((r) => buildInternalEan13(r.seq));
  }

  /** Busca la marca (sin importar mayúsculas/acentos) o la crea */
  async getOrCreateBrand(
    actor: AuthUser,
    rawName: string,
    ctx: RequestContext,
  ) {
    const name = upperClean(rawName);
    const normalizedName = normalizeKey(name);
    const existing = await this.prisma.brand.findUnique({
      where: { normalizedName },
    });
    if (existing) {
      if (!existing.isActive) {
        throw new BadRequestException(
          `La marca ${existing.name} está desactivada`,
        );
      }
      return existing;
    }
    const brand = await this.prisma.brand.create({
      data: { name, normalizedName },
    });
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.BRAND_CREATED,
      entity: 'Brand',
      entityId: brand.id,
      details: { target: brand.name },
    });
    return brand;
  }

  private async activeCategory(id: string) {
    const category = await this.prisma.category.findUnique({ where: { id } });
    if (!category || !category.isActive) {
      throw new BadRequestException(
        'La categoría no existe o está desactivada',
      );
    }
    return category;
  }

  private packagingOrThrow(dto: {
    unitsPerPackage?: number | null;
    packagesPerBox?: number | null;
    unitsPerBox?: number | null;
  }) {
    const result = resolvePackaging(dto);
    if (!result.ok) throw new BadRequestException(result.error);
    return result.value;
  }

  private async assertCodeFree(code: string) {
    const exists = await this.prisma.product.findUnique({
      where: { code },
      select: { id: true },
    });
    if (exists) {
      throw new ConflictException(
        `Ya existe un producto con el código ${code}`,
      );
    }
  }
}

export function packagingWhere(
  filter?: PackagingFilter,
): Prisma.ProductWhereInput {
  switch (filter) {
    case 'BOX_PACKAGE':
      return { packagesPerBox: { not: null } };
    case 'BOX':
      return { unitsPerBox: { not: null }, packagesPerBox: null };
    case 'PACKAGE':
      return { unitsPerPackage: { not: null }, unitsPerBox: null };
    case 'NONE':
      return { unitsPerPackage: null, unitsPerBox: null };
    default:
      return {};
  }
}

function snapshot(p: ProductWithRelations): Record<string, Prisma.JsonValue> {
  const base: Record<string, Prisma.JsonValue> = {};
  for (const key of TRACKED) base[key] = p[key];
  base.brand = p.brand.name;
  base.category = p.category.name;
  return base;
}

export const BASE_UNITS = Object.values(BaseUnit);
