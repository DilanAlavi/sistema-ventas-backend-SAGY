import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { LocationType, Prisma, Role, SessionEndReason } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { ADMIN_ONLY_ACTIONS, AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { SessionsService } from '../audit/sessions.service';
import { paginate } from '../common/dto/pagination.dto';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { CreateUserDto } from './dto/create-user.dto';
import { QueryUsersDto } from './dto/query-users.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { PublicUser, publicUserSelect } from './user.select';

/** Roles que un Admin Sucursal puede crear o editar */
const BRANCH_ADMIN_MANAGEABLE_ROLES: Role[] = [Role.SELLER, Role.INVENTORY];

/** Campos que se comparan para la auditoría (antes / después) */
const TRACKED_FIELDS = [
  'username',
  'firstName',
  'lastName',
  'secondLastName',
  'ciNumber',
  'ciComplement',
  'ciExtension',
  'email',
  'phone',
  'address',
  'role',
  'locationId',
] as const;

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly sessions: SessionsService,
  ) {}

  // ───────────────────────────── Consultas ─────────────────────────────

  async findAll(actor: AuthUser, q: QueryUsersDto) {
    const where: Prisma.UserWhereInput = {
      role: q.role,
      // El Admin Sucursal solo ve los usuarios de su sede
      locationId:
        actor.role === Role.BRANCH_ADMIN ? actor.locationId : q.locationId,
      isActive:
        q.status === 'active'
          ? true
          : q.status === 'inactive'
            ? false
            : undefined,
    };

    if (q.search) {
      const terms = q.search.split(/\s+/).filter(Boolean);
      where.AND = terms.map((term) => ({
        OR: [
          { firstName: { contains: term, mode: 'insensitive' } },
          { lastName: { contains: term, mode: 'insensitive' } },
          { secondLastName: { contains: term, mode: 'insensitive' } },
          { username: { contains: term, mode: 'insensitive' } },
          { email: { contains: term, mode: 'insensitive' } },
          { ciNumber: { contains: term } },
        ],
      }));
    }

    const orderBy: Prisma.UserOrderByWithRelationInput[] =
      q.sortBy === 'name'
        ? [{ firstName: q.sortDir }, { lastName: q.sortDir }]
        : q.sortBy === 'lastLoginAt'
          ? [{ lastLoginAt: { sort: q.sortDir, nulls: 'last' } }]
          : [{ [q.sortBy]: q.sortDir }];

    const [data, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select: publicUserSelect,
        orderBy,
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.user.count({ where }),
    ]);
    return paginate(data, total, q);
  }

  async findOne(actor: AuthUser, id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: publicUserSelect,
    });
    if (!user) throw new NotFoundException('Usuario no encontrado');
    this.assertCanView(actor, user);
    return user;
  }

  /** Últimas entradas/salidas y últimas acciones de un usuario */
  async activity(actor: AuthUser, id: string) {
    await this.findOne(actor, id);
    await this.sessions.closeStaleSessions();
    const [sessions, logs] = await Promise.all([
      this.prisma.userSession.findMany({
        where: { userId: id },
        orderBy: { startedAt: 'desc' },
        take: 15,
      }),
      this.prisma.auditLog.findMany({
        where: {
          userId: id,
          NOT:
            actor.role === Role.ADMIN
              ? undefined
              : { action: { in: ADMIN_ONLY_ACTIONS } },
        },
        orderBy: { createdAt: 'desc' },
        take: 25,
      }),
    ]);
    return { sessions, logs };
  }

  // ───────────────────────────── Escritura ─────────────────────────────

  async create(actor: AuthUser, dto: CreateUserDto, ctx: RequestContext) {
    await this.assertCanAssign(actor, dto.role, dto.locationId);
    await this.assertUnique(dto);

    const { password, ...data } = dto;
    const user = await this.prisma.user.create({
      data: {
        ...data,
        passwordHash: await bcrypt.hash(password, 10),
        createdById: actor.id,
      },
      select: publicUserSelect,
    });

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.USER_CREATED,
      entity: 'User',
      entityId: user.id,
      details: { target: user.username, after: pickTracked(user) },
    });
    return user;
  }

  async update(
    actor: AuthUser,
    id: string,
    dto: UpdateUserDto,
    ctx: RequestContext,
  ) {
    const current = await this.findOne(actor, id);
    const isSelf = actor.id === id;

    this.assertCanEdit(actor, current);

    if (isSelf) {
      // Nadie puede cambiarse a sí mismo el rol ni la sede
      if (dto.role && dto.role !== current.role) {
        throw new ForbiddenException('No puedes cambiar tu propio rol');
      }
      if (dto.locationId && dto.locationId !== current.locationId) {
        throw new ForbiddenException('No puedes cambiar tu propia sede');
      }
    } else if (dto.role || dto.locationId) {
      await this.assertCanAssign(
        actor,
        dto.role ?? current.role,
        dto.locationId ?? current.locationId,
      );
    }

    await this.assertUnique(dto, id);

    const { password, ...data } = dto;
    const updated = await this.prisma.user.update({
      where: { id },
      data: {
        ...data,
        ...(password
          ? {
              passwordHash: await bcrypt.hash(password, 10),
              failedLoginAttempts: 0,
              lockedUntil: null,
            }
          : {}),
      },
      select: publicUserSelect,
    });

    const changes = diff(pickTracked(current), pickTracked(updated));
    if (Object.keys(changes.before).length > 0) {
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.USER_UPDATED,
        entity: 'User',
        entityId: id,
        details: { target: updated.username, ...changes },
      });
    }
    if (password) {
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.USER_PASSWORD_RESET,
        entity: 'User',
        entityId: id,
        details: { target: updated.username },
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
    const current = await this.findOne(actor, id);
    if (actor.id === id) {
      throw new ForbiddenException(
        'No puedes activarte o desactivarte a ti mismo',
      );
    }
    this.assertCanEdit(actor, current);
    if (current.isActive === isActive) return current;

    const updated = await this.prisma.user.update({
      where: { id },
      data: isActive
        ? { isActive, failedLoginAttempts: 0, lockedUntil: null }
        : { isActive },
      select: publicUserSelect,
    });

    if (!isActive) {
      await this.sessions.endAllForUser(id, SessionEndReason.FORCED);
    }

    await this.audit.logFor(actor, ctx, {
      action: isActive
        ? AuditAction.USER_ACTIVATED
        : AuditAction.USER_DEACTIVATED,
      entity: 'User',
      entityId: id,
      details: { target: updated.username },
    });
    return updated;
  }

  // ───────────────────────────── Permisos ─────────────────────────────

  private assertCanView(actor: AuthUser, target: PublicUser) {
    if (actor.role === Role.ADMIN || actor.id === target.id) return;
    if (
      actor.role === Role.BRANCH_ADMIN &&
      target.locationId === actor.locationId
    ) {
      return;
    }
    throw new NotFoundException('Usuario no encontrado');
  }

  private assertCanEdit(actor: AuthUser, target: PublicUser) {
    if (actor.role === Role.ADMIN || actor.id === target.id) return;
    if (
      actor.role === Role.BRANCH_ADMIN &&
      target.locationId === actor.locationId &&
      BRANCH_ADMIN_MANAGEABLE_ROLES.includes(target.role)
    ) {
      return;
    }
    throw new ForbiddenException('No tienes permiso para editar este usuario');
  }

  /** Valida que el actor pueda asignar ese rol y esa sede */
  private async assertCanAssign(
    actor: AuthUser,
    role: Role,
    locationId: string,
  ) {
    const location = await this.prisma.location.findUnique({
      where: { id: locationId },
    });
    if (!location || !location.isActive) {
      throw new BadRequestException(
        'La sede seleccionada no existe o está inactiva',
      );
    }

    if (actor.role === Role.ADMIN) return;

    if (actor.role === Role.BRANCH_ADMIN) {
      if (!BRANCH_ADMIN_MANAGEABLE_ROLES.includes(role)) {
        throw new ForbiddenException(
          'Solo puedes crear usuarios Vendedor o Inventario',
        );
      }
      if (locationId !== actor.locationId) {
        throw new ForbiddenException('Solo puedes asignar usuarios a tu sede');
      }
      if (location.type === LocationType.WAREHOUSE) {
        throw new ForbiddenException(
          'Los usuarios de almacenes solo los gestiona el Administrador',
        );
      }
      return;
    }

    throw new ForbiddenException('No tienes permiso para gestionar usuarios');
  }

  /** Mensajes claros si el usuario, correo o CI ya existen */
  private async assertUnique(
    dto: Partial<
      Pick<CreateUserDto, 'username' | 'email' | 'ciNumber' | 'ciComplement'>
    >,
    excludeId?: string,
  ) {
    const ciComplement = dto.ciComplement ?? null;
    const or: Prisma.UserWhereInput[] = [];
    if (dto.username) or.push({ username: dto.username });
    if (dto.email) or.push({ email: dto.email });
    if (dto.ciNumber) or.push({ ciNumber: dto.ciNumber, ciComplement });
    if (or.length === 0) return;

    // Una sola consulta para los tres campos únicos
    const conflicts = await this.prisma.user.findMany({
      where: { OR: or, ...(excludeId ? { id: { not: excludeId } } : {}) },
      select: {
        username: true,
        email: true,
        ciNumber: true,
        ciComplement: true,
      },
    });

    if (dto.username && conflicts.some((c) => c.username === dto.username)) {
      throw new ConflictException('Ese nombre de usuario ya está en uso');
    }
    if (dto.email && conflicts.some((c) => c.email === dto.email)) {
      throw new ConflictException('Ese correo ya está registrado');
    }
    if (
      dto.ciNumber &&
      conflicts.some(
        (c) => c.ciNumber === dto.ciNumber && c.ciComplement === ciComplement,
      )
    ) {
      throw new ConflictException('Ese número de CI ya está registrado');
    }
  }
}

// ───────────────────────────── Utilidades ─────────────────────────────

type Tracked = Record<(typeof TRACKED_FIELDS)[number], string | null>;

function pickTracked(user: PublicUser): Tracked {
  return Object.fromEntries(
    TRACKED_FIELDS.map((f) => [f, user[f] ?? null]),
  ) as Tracked;
}

function diff(before: Tracked, after: Tracked) {
  const b: Record<string, string | null> = {};
  const a: Record<string, string | null> = {};
  for (const key of TRACKED_FIELDS) {
    if (before[key] !== after[key]) {
      b[key] = before[key];
      a[key] = after[key];
    }
  }
  return { before: b, after: a };
}
