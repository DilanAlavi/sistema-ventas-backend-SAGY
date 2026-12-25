import { Injectable, Logger } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { paginate } from '../common/dto/pagination.dto';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { ADMIN_ONLY_ACTIONS, type AuditActionType } from './audit-actions';
import { QueryAuditLogsDto, QuerySessionsDto } from './dto/query-audit.dto';
import { SessionsService } from './sessions.service';

export interface LogParams {
  action: AuditActionType;
  userId?: string | null;
  sessionId?: string | null;
  locationId?: string | null;
  entity?: string;
  entityId?: string;
  details?: Prisma.InputJsonValue;
  ctx?: RequestContext;
}

const userSummary = {
  select: {
    id: true,
    username: true,
    firstName: true,
    lastName: true,
    role: true,
    location: { select: { id: true, name: true } },
  },
} as const;

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
  ) {}

  /** Registra una acción. Nunca interrumpe la operación principal si falla. */
  async log(params: LogParams) {
    try {
      await this.prisma.auditLog.create({
        data: {
          action: params.action,
          userId: params.userId ?? null,
          sessionId: params.sessionId ?? null,
          locationId: params.locationId ?? null,
          entity: params.entity,
          entityId: params.entityId,
          details: params.details,
          ipAddress: params.ctx?.ipAddress,
          userAgent: params.ctx?.userAgent,
        },
      });
    } catch (e) {
      this.logger.error(`No se pudo registrar auditoría ${params.action}`, e);
    }
  }

  /** Atajo para acciones hechas por un usuario autenticado */
  logFor(
    actor: AuthUser,
    ctx: RequestContext,
    params: Omit<LogParams, 'userId' | 'sessionId' | 'locationId' | 'ctx'>,
  ) {
    return this.log({
      ...params,
      userId: actor.id,
      sessionId: actor.sessionId,
      locationId: actor.locationId,
      ctx,
    });
  }

  async findLogs(actor: AuthUser, q: QueryAuditLogsDto) {
    const where: Prisma.AuditLogWhereInput = {
      action: q.action,
      NOT:
        actor.role === Role.ADMIN
          ? undefined
          : { action: { in: ADMIN_ONLY_ACTIONS } },
      userId: q.userId,
      locationId:
        actor.role === Role.BRANCH_ADMIN ? actor.locationId : q.locationId,
      createdAt: dateRange(q.from, q.to),
    };
    if (q.search) {
      where.user = {
        OR: [
          { username: { contains: q.search, mode: 'insensitive' } },
          { firstName: { contains: q.search, mode: 'insensitive' } },
          { lastName: { contains: q.search, mode: 'insensitive' } },
        ],
      };
    }

    const [data, total] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        include: { user: userSummary },
        orderBy: { createdAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.auditLog.count({ where }),
    ]);
    return paginate(data, total, q);
  }

  async findSessions(actor: AuthUser, q: QuerySessionsDto) {
    await this.sessions.closeStaleSessions();

    const userWhere: Prisma.UserWhereInput = {
      locationId:
        actor.role === Role.BRANCH_ADMIN ? actor.locationId : q.locationId,
    };
    if (q.search) {
      userWhere.OR = [
        { username: { contains: q.search, mode: 'insensitive' } },
        { firstName: { contains: q.search, mode: 'insensitive' } },
        { lastName: { contains: q.search, mode: 'insensitive' } },
      ];
    }

    const where: Prisma.UserSessionWhereInput = {
      userId: q.userId,
      user: userWhere,
      startedAt: dateRange(q.from, q.to),
      endedAt:
        q.status === 'open'
          ? null
          : q.status === 'closed'
            ? { not: null }
            : undefined,
    };

    const [data, total] = await Promise.all([
      this.prisma.userSession.findMany({
        where,
        include: { user: userSummary },
        orderBy: { startedAt: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.userSession.count({ where }),
    ]);
    return paginate(data, total, q);
  }
}

function dateRange(from?: string, to?: string) {
  if (!from && !to) return undefined;
  return {
    gte: from ? new Date(from) : undefined,
    lte: to ? new Date(to) : undefined,
  };
}
