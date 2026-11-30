import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { LocationType, Prisma, Role } from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateLocationDto,
  QueryLocationsDto,
  UpdateLocationDto,
} from './dto/location.dto';

const TYPE_ORDER: Record<LocationType, number> = {
  HEADQUARTERS: 0,
  BRANCH: 1,
  WAREHOUSE: 2,
};

@Injectable()
export class LocationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async findAll(actor: AuthUser, q: QueryLocationsDto) {
    const where: Prisma.LocationWhereInput = {
      // Quien no es Admin solo ve su propia sede
      id: actor.role === Role.ADMIN ? undefined : actor.locationId,
      type: q.type,
      isActive:
        q.status === 'active'
          ? true
          : q.status === 'inactive'
            ? false
            : undefined,
    };
    if (q.search) {
      where.OR = [
        { name: { contains: q.search, mode: 'insensitive' } },
        { code: { contains: q.search, mode: 'insensitive' } },
        { address: { contains: q.search, mode: 'insensitive' } },
      ];
    }

    const locations = await this.prisma.location.findMany({
      where,
      include: {
        _count: { select: { users: { where: { isActive: true } } } },
      },
      orderBy: { name: 'asc' },
    });
    return locations.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type]);
  }

  /** Sedes que el usuario puede asignar al crear/editar usuarios */
  async options(actor: AuthUser) {
    const where: Prisma.LocationWhereInput = { isActive: true };
    if (actor.role !== Role.ADMIN) {
      where.id = actor.locationId;
    }
    const locations = await this.prisma.location.findMany({
      where,
      select: { id: true, code: true, name: true, type: true },
      orderBy: { name: 'asc' },
    });
    return locations.sort((a, b) => TYPE_ORDER[a.type] - TYPE_ORDER[b.type]);
  }

  async create(actor: AuthUser, dto: CreateLocationDto, ctx: RequestContext) {
    await this.assertCodeFree(dto.code);
    const location = await this.prisma.location.create({ data: dto });
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.LOCATION_CREATED,
      entity: 'Location',
      entityId: location.id,
      details: { target: location.name, after: { ...dto } },
    });
    return location;
  }

  async update(
    actor: AuthUser,
    id: string,
    dto: UpdateLocationDto,
    ctx: RequestContext,
  ) {
    const current = await this.prisma.location.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Sede no encontrada');
    if (dto.code && dto.code !== current.code) {
      await this.assertCodeFree(dto.code);
    }

    const updated = await this.prisma.location.update({
      where: { id },
      data: dto,
    });

    const before: Record<string, Prisma.JsonValue> = {};
    const after: Record<string, Prisma.JsonValue> = {};
    for (const key of Object.keys(dto) as (keyof UpdateLocationDto)[]) {
      if (current[key] !== updated[key]) {
        before[key] = current[key] ?? null;
        after[key] = updated[key] ?? null;
      }
    }
    if (Object.keys(before).length > 0) {
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.LOCATION_UPDATED,
        entity: 'Location',
        entityId: id,
        details: { target: updated.name, before, after },
      });
    }
    return updated;
  }

  private async assertCodeFree(code: string) {
    const exists = await this.prisma.location.findUnique({ where: { code } });
    if (exists)
      throw new ConflictException('Ya existe una sede con ese código');
  }
}
