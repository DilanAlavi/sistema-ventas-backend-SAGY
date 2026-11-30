import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  LocationType,
  MovementType,
  Prisma,
  Role,
  StockUnit,
} from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { paginate } from '../common/dto/pagination.dto';
import { normalizeKey } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { ProductsService } from '../products/products.service';
import {
  CreateMovementDto,
  QueryLowStockDto,
  QueryMovementsDto,
  QueryStockDto,
  SetMinimumDto,
} from './dto/inventory.dto';
import { minToBase, stockStatus, toBaseUnits } from './stock-math';

const locationSelect = {
  id: true,
  code: true,
  name: true,
  type: true,
} satisfies Prisma.LocationSelect;

const productSelect = {
  id: true,
  code: true,
  name: true,
  alternativeNames: true,
  barcode: true,
  baseUnit: true,
  unitsPerPackage: true,
  packagesPerBox: true,
  unitsPerBox: true,
  isActive: true,
  brand: { select: { id: true, name: true } },
  category: { select: { id: true, name: true } },
} satisfies Prisma.ProductSelect;

const TYPE_ORDER: Record<LocationType, number> = {
  HEADQUARTERS: 0,
  BRANCH: 1,
  WAREHOUSE: 2,
};

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly products: ProductsService,
  ) {}

  // ───────────────────────────── Alcance por rol ─────────────────────────────

  /** Admin ve todas las sedes; el resto solo la suya */
  scopeLocationId(actor: AuthUser, requested?: string) {
    if (actor.role === Role.ADMIN) return requested;
    if (requested && requested !== actor.locationId) {
      throw new ForbiddenException('Solo puedes ver el inventario de tu sede');
    }
    return actor.locationId;
  }

  /** Sedes visibles para el usuario (para filtros y columnas) */
  async locations(actor: AuthUser) {
    const rows = await this.prisma.location.findMany({
      where:
        actor.role === Role.ADMIN
          ? { isActive: true }
          : { id: actor.locationId },
      select: locationSelect,
      orderBy: { name: 'asc' },
    });
    return rows.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type]);
  }

  /** Admin carga stock en cualquier sede; Admin Sucursal solo en la suya */
  private assertCanManage(
    actor: AuthUser,
    location: { id: string; type: LocationType },
  ) {
    if (actor.role === Role.ADMIN) return;
    if (
      actor.role === Role.BRANCH_ADMIN &&
      location.id === actor.locationId &&
      location.type !== LocationType.WAREHOUSE
    ) {
      return;
    }
    throw new ForbiddenException(
      'No tienes permiso para modificar el inventario de esta sede',
    );
  }

  // ───────────────────────────── Existencias ─────────────────────────────

  async stock(actor: AuthUser, q: QueryStockDto) {
    const locationId = this.scopeLocationId(actor, q.locationId);
    const visible = await this.locations(actor);
    const scopeIds = locationId ? [locationId] : visible.map((l) => l.id);

    const where: Prisma.ProductWhereInput = {
      ...this.products.buildWhere({
        search: q.search,
        brandId: q.brandId,
        categoryId: q.categoryId,
        status: 'active',
      }),
    };
    const inScope = { locationId: { in: scopeIds } };
    if (q.stock === 'with') {
      where.stockLevels = { some: { ...inScope, quantity: { gt: 0 } } };
    } else if (q.stock === 'without') {
      where.stockLevels = { none: { ...inScope, quantity: { gt: 0 } } };
    } else if (q.stock === 'low') {
      where.stockLevels = { some: { ...inScope, ...this.lowWhere() } };
    }

    const [data, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        select: {
          ...productSelect,
          stockLevels: {
            where: inScope,
            select: {
              locationId: true,
              quantity: true,
              minQty: true,
              minUnit: true,
              minBase: true,
            },
          },
        },
        orderBy: { code: 'asc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.product.count({ where }),
    ]);

    return {
      ...paginate(data, total, q),
      locations: visible.filter((l) => scopeIds.includes(l.id)),
    };
  }

  /** Detalle de un producto: stock en cada sede visible + últimos movimientos */
  async productDetail(actor: AuthUser, productId: string) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: productSelect,
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    const visible = await this.locations(actor);
    const ids = visible.map((l) => l.id);
    const [levels, movements] = await Promise.all([
      this.prisma.stockLevel.findMany({
        where: { productId, locationId: { in: ids } },
      }),
      this.prisma.stockMovement.findMany({
        where: { productId, locationId: { in: ids } },
        include: {
          location: { select: locationSelect },
          user: {
            select: {
              id: true,
              username: true,
              firstName: true,
              lastName: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 30,
      }),
    ]);

    const byLocation = new Map(levels.map((l) => [l.locationId, l]));
    const stocks = visible.map((location) => {
      const level = byLocation.get(location.id);
      const quantity = level?.quantity ?? 0;
      const minBase = level?.minBase ?? null;
      return {
        location,
        quantity,
        minQty: level?.minQty ?? null,
        minUnit: level?.minUnit ?? null,
        minBase,
        status: stockStatus(quantity, minBase),
        canManage: this.canManage(actor, location),
      };
    });

    return {
      product,
      stocks,
      total: stocks.reduce((sum, s) => sum + s.quantity, 0),
      movements,
    };
  }

  canManage(actor: AuthUser, location: { id: string; type: LocationType }) {
    try {
      this.assertCanManage(actor, location);
      return true;
    } catch {
      return false;
    }
  }

  // ───────────────────────────── Bajo stock ─────────────────────────────

  private lowWhere(): Prisma.StockLevelWhereInput {
    return {
      minBase: { not: null },
      quantity: { lt: this.prisma.stockLevel.fields.minBase },
    };
  }

  /** Todas las filas en bajo stock, de la más urgente a la menos urgente */
  private async lowRows(
    actor: AuthUser,
    q: Omit<QueryLowStockDto, 'page' | 'pageSize'>,
  ) {
    const locationId = this.scopeLocationId(actor, q.locationId);
    const productWhere: Prisma.ProductWhereInput = this.products.buildWhere({
      search: q.search,
      categoryId: q.categoryId,
      status: 'active',
    });

    const rows = await this.prisma.stockLevel.findMany({
      where: {
        ...this.lowWhere(),
        ...(locationId ? { locationId } : { location: { isActive: true } }),
        ...(q.status === 'OUT' ? { quantity: 0 } : {}),
        ...(q.status === 'LOW'
          ? { quantity: { gt: 0, lt: this.prisma.stockLevel.fields.minBase } }
          : {}),
        product: productWhere,
      },
      include: {
        product: { select: productSelect },
        location: { select: locationSelect },
      },
    });

    return rows
      .map((r) => ({
        ...r,
        status: stockStatus(r.quantity, r.minBase),
        missing: Math.max(0, (r.minBase ?? 0) - r.quantity),
      }))
      .sort((a, b) => {
        const ra = a.quantity / (a.minBase || 1);
        const rb = b.quantity / (b.minBase || 1);
        return ra - rb || a.product.code.localeCompare(b.product.code);
      });
  }

  async lowStock(actor: AuthUser, q: QueryLowStockDto) {
    const rows = await this.lowRows(actor, q);
    const start = (q.page - 1) * q.pageSize;
    return {
      ...paginate(rows.slice(start, start + q.pageSize), rows.length, q),
      outCount: rows.filter((r) => r.status === 'OUT').length,
      lowCount: rows.filter((r) => r.status === 'LOW').length,
    };
  }

  /** Para la campanita: total y los más urgentes */
  async alerts(actor: AuthUser) {
    const rows = await this.lowRows(actor, {});
    return {
      count: rows.length,
      outCount: rows.filter((r) => r.status === 'OUT').length,
      items: rows.slice(0, 8),
    };
  }

  async lowRowsForExport(
    actor: AuthUser,
    q: Omit<QueryLowStockDto, 'page' | 'pageSize'>,
  ) {
    return this.lowRows(actor, q);
  }

  // ───────────────────────────── Movimientos ─────────────────────────────

  async createMovement(
    actor: AuthUser,
    dto: CreateMovementDto,
    ctx: RequestContext,
  ) {
    const [product, location, current] = await Promise.all([
      this.prisma.product.findUnique({ where: { id: dto.productId } }),
      this.prisma.location.findUnique({ where: { id: dto.locationId } }),
      this.prisma.stockLevel.findUnique({
        where: {
          productId_locationId: {
            productId: dto.productId,
            locationId: dto.locationId,
          },
        },
      }),
    ]);
    if (!product) throw new NotFoundException('Producto no encontrado');
    if (!product.isActive) {
      throw new BadRequestException('El producto está desactivado');
    }
    if (!location || !location.isActive) {
      throw new BadRequestException('La sede no existe o está desactivada');
    }
    this.assertCanManage(actor, location);

    const qty = toBaseUnits(dto, product);
    if (!qty.ok) throw new BadRequestException(qty.error);

    const before = current?.quantity ?? 0;
    let delta: number;
    if (dto.type === 'ENTRY') {
      if (qty.value <= 0)
        throw new BadRequestException('Indica la cantidad que ingresa');
      delta = qty.value;
    } else if (dto.direction === 'SET') {
      delta = qty.value - before;
      if (delta === 0) {
        throw new BadRequestException(
          'La cantidad contada es igual al stock actual; no hay nada que ajustar',
        );
      }
    } else {
      if (qty.value <= 0)
        throw new BadRequestException('Indica la cantidad a ajustar');
      delta = dto.direction === 'OUT' ? -qty.value : qty.value;
    }
    if (before + delta < 0) {
      throw new BadRequestException(
        `No hay suficiente stock: hay ${before} y se intenta quitar ${-delta}`,
      );
    }

    const type =
      dto.type === 'ENTRY' ? MovementType.ENTRY : MovementType.ADJUSTMENT;
    const reason = dto.type === 'ADJUSTMENT' ? (dto.reason ?? null) : null;
    const note = dto.note ?? null;

    // Todo en una transacción: crear fila si no existe, sumar/restar y registrar el movimiento.
    // El CHECK de la base impide que el stock quede negativo aunque dos personas registren a la vez.
    try {
      await this.prisma.$transaction([
        this.prisma.$executeRaw`
          INSERT INTO "stock_levels" ("id", "product_id", "location_id", "quantity", "updated_at")
          VALUES (gen_random_uuid(), ${product.id}::uuid, ${location.id}::uuid, 0, now())
          ON CONFLICT ("product_id", "location_id") DO NOTHING`,
        this.prisma.$executeRaw`
          UPDATE "stock_levels"
          SET "quantity" = "quantity" + ${delta}::int, "updated_at" = now()
          WHERE "product_id" = ${product.id}::uuid AND "location_id" = ${location.id}::uuid`,
        this.prisma.$executeRaw`
          INSERT INTO "stock_movements"
            ("id", "product_id", "location_id", "type", "quantity", "balance_after",
             "boxes", "packages", "pieces", "reason", "note", "user_id", "created_at")
          SELECT gen_random_uuid(), ${product.id}::uuid, ${location.id}::uuid,
                 ${type}::"MovementType", ${delta}::int, "quantity",
                 ${dto.boxes ?? 0}::int, ${dto.packages ?? 0}::int, ${dto.pieces ?? 0}::int,
                 ${reason}, ${note}, ${actor.id}::uuid, now()
          FROM "stock_levels"
          WHERE "product_id" = ${product.id}::uuid AND "location_id" = ${location.id}::uuid`,
      ]);
    } catch (e) {
      if (String(e).includes('stock_levels_quantity_check')) {
        throw new BadRequestException(
          'No hay suficiente stock para esta operación',
        );
      }
      throw e;
    }

    const after = before + delta;
    await this.audit.logFor(actor, ctx, {
      action:
        type === MovementType.ENTRY
          ? AuditAction.STOCK_ENTRY
          : AuditAction.STOCK_ADJUSTMENT,
      entity: 'Product',
      entityId: product.id,
      details: {
        target: `${product.code} · ${product.name}`,
        location: location.name,
        quantity: delta,
        before,
        after,
        reason,
      },
    });

    return {
      productId: product.id,
      locationId: location.id,
      before,
      delta,
      after,
    };
  }

  async movements(actor: AuthUser, q: QueryMovementsDto) {
    const locationId = this.scopeLocationId(actor, q.locationId);
    const where: Prisma.StockMovementWhereInput = {
      productId: q.productId,
      type: q.type,
      ...(locationId ? { locationId } : {}),
      createdAt:
        q.from || q.to
          ? {
              gte: q.from ? new Date(q.from) : undefined,
              lte: q.to ? new Date(q.to) : undefined,
            }
          : undefined,
    };
    if (q.search) {
      const terms = normalizeKey(q.search).split(' ').filter(Boolean);
      where.AND = terms.map((term) => ({
        product: {
          OR: [
            { searchText: { contains: term } },
            { brand: { normalizedName: { contains: term } } },
          ],
        },
      }));
    }

    const [data, total] = await Promise.all([
      this.prisma.stockMovement.findMany({
        where,
        include: {
          product: {
            select: {
              id: true,
              code: true,
              name: true,
              baseUnit: true,
              unitsPerPackage: true,
              packagesPerBox: true,
              unitsPerBox: true,
            },
          },
          location: { select: locationSelect },
          user: {
            select: {
              id: true,
              username: true,
              firstName: true,
              lastName: true,
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.stockMovement.count({ where }),
    ]);
    return paginate(data, total, q);
  }

  // ───────────────────────────── Stock mínimo ─────────────────────────────

  async setMinimum(actor: AuthUser, dto: SetMinimumDto, ctx: RequestContext) {
    const [product, location, current] = await Promise.all([
      this.prisma.product.findUnique({ where: { id: dto.productId } }),
      this.prisma.location.findUnique({ where: { id: dto.locationId } }),
      this.prisma.stockLevel.findUnique({
        where: {
          productId_locationId: {
            productId: dto.productId,
            locationId: dto.locationId,
          },
        },
      }),
    ]);
    if (!product) throw new NotFoundException('Producto no encontrado');
    if (!location) throw new NotFoundException('Sede no encontrada');
    this.assertCanManage(actor, location);

    let minQty: number | null = null;
    let minUnit: StockUnit | null = null;
    let minBase: number | null = null;
    if (dto.minQty) {
      minQty = dto.minQty;
      minUnit = dto.minUnit ?? StockUnit.PIEZA;
      const base = minToBase(minQty, minUnit, product);
      if (!base.ok) throw new BadRequestException(base.error);
      minBase = base.value;
    }

    const level = await this.prisma.stockLevel.upsert({
      where: {
        productId_locationId: {
          productId: product.id,
          locationId: location.id,
        },
      },
      update: { minQty, minUnit, minBase },
      create: {
        productId: product.id,
        locationId: location.id,
        minQty,
        minUnit,
        minBase,
      },
    });

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.STOCK_MINIMUM_UPDATED,
      entity: 'Product',
      entityId: product.id,
      details: {
        target: `${product.code} · ${product.name}`,
        location: location.name,
        before: {
          minimum: current?.minQty
            ? `${current.minQty} ${current.minUnit}`
            : null,
        },
        after: { minimum: minQty ? `${minQty} ${minUnit}` : null },
      },
    });
    return level;
  }
}
