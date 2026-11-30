import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditAction, AuditActionType } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { normalizeKey, upperClean } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateCatalogItemDto,
  QueryCatalogDto,
  UpdateCatalogItemDto,
} from './catalogs.dto';

export type CatalogKind = 'category' | 'brand';

const META: Record<
  CatalogKind,
  {
    label: string;
    entity: string;
    created: AuditActionType;
    updated: AuditActionType;
  }
> = {
  category: {
    label: 'categoría',
    entity: 'Category',
    created: AuditAction.CATEGORY_CREATED,
    updated: AuditAction.CATEGORY_UPDATED,
  },
  brand: {
    label: 'marca',
    entity: 'Brand',
    created: AuditAction.BRAND_CREATED,
    updated: AuditAction.BRAND_UPDATED,
  },
};

export interface CatalogRow {
  id: string;
  name: string;
  normalizedName: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Categorías y marcas: mismas reglas (nombre único en MAYÚSCULAS,
 * se desactivan en vez de borrarse).
 */
@Injectable()
export class CatalogsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // Prisma usa un "delegate" distinto por tabla; aquí se elige según el tipo
  private delegate(kind: CatalogKind) {
    return (kind === 'category'
      ? this.prisma.category
      : this.prisma.brand) as unknown as {
      findMany(
        args: unknown,
      ): Promise<(CatalogRow & { _count: { products: number } })[]>;
      findUnique(args: unknown): Promise<CatalogRow | null>;
      create(args: unknown): Promise<CatalogRow>;
      update(args: unknown): Promise<CatalogRow>;
    };
  }

  findAll(kind: CatalogKind, q: QueryCatalogDto) {
    return this.delegate(kind).findMany({
      where: {
        isActive:
          q.status === 'active'
            ? true
            : q.status === 'inactive'
              ? false
              : undefined,
        normalizedName: q.search
          ? { contains: normalizeKey(q.search) }
          : undefined,
      },
      include: { _count: { select: { products: true } } },
      orderBy: { name: 'asc' },
    });
  }

  async create(
    kind: CatalogKind,
    actor: AuthUser,
    dto: CreateCatalogItemDto,
    ctx: RequestContext,
  ) {
    const name = upperClean(dto.name);
    const normalizedName = normalizeKey(name);
    await this.assertNameFree(kind, normalizedName);
    const item = await this.delegate(kind).create({
      data: { name, normalizedName },
    });
    await this.audit.logFor(actor, ctx, {
      action: META[kind].created,
      entity: META[kind].entity,
      entityId: item.id,
      details: { target: item.name },
    });
    return item;
  }

  async update(
    kind: CatalogKind,
    actor: AuthUser,
    id: string,
    dto: UpdateCatalogItemDto,
    ctx: RequestContext,
  ) {
    const current = await this.delegate(kind).findUnique({ where: { id } });
    if (!current)
      throw new NotFoundException(`No se encontró la ${META[kind].label}`);

    const data: Partial<CatalogRow> = {};
    if (dto.name !== undefined) {
      const name = upperClean(dto.name);
      const normalizedName = normalizeKey(name);
      if (normalizedName !== current.normalizedName) {
        await this.assertNameFree(kind, normalizedName);
      }
      data.name = name;
      data.normalizedName = normalizedName;
    }
    if (dto.isActive !== undefined) data.isActive = dto.isActive;

    const updated = await this.delegate(kind).update({ where: { id }, data });

    const before: Record<string, string | boolean> = {};
    const after: Record<string, string | boolean> = {};
    if (current.name !== updated.name) {
      before.name = current.name;
      after.name = updated.name;
    }
    if (current.isActive !== updated.isActive) {
      before.isActive = current.isActive;
      after.isActive = updated.isActive;
    }
    if (Object.keys(after).length > 0) {
      await this.audit.logFor(actor, ctx, {
        action: META[kind].updated,
        entity: META[kind].entity,
        entityId: id,
        details: { target: updated.name, before, after },
      });
    }
    return updated;
  }

  private async assertNameFree(kind: CatalogKind, normalizedName: string) {
    const exists = await this.delegate(kind).findUnique({
      where: { normalizedName },
    });
    if (exists) {
      throw new ConflictException(
        `Ya existe una ${META[kind].label} llamada ${exists.name}`,
      );
    }
  }
}
