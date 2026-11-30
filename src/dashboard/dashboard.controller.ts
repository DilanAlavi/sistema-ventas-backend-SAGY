import { Controller, Get } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { SessionsService } from '../audit/sessions.service';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { AuthUser } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';

/** Inicio del día en Bolivia (UTC-4) */
function startOfTodayBolivia() {
  const now = new Date();
  const bolivia = new Date(now.getTime() - 4 * 3600_000);
  bolivia.setUTCHours(0, 0, 0, 0);
  return new Date(bolivia.getTime() + 4 * 3600_000);
}

@Controller('dashboard')
export class DashboardController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionsService,
  ) {}

  @Get('summary')
  async summary(@CurrentUser() user: AuthUser) {
    const today = startOfTodayBolivia();

    if (user.role !== Role.ADMIN && user.role !== Role.BRANCH_ADMIN) {
      const mySessionsToday = await this.prisma.userSession.count({
        where: { userId: user.id, startedAt: { gte: today } },
      });
      return { scope: 'self' as const, mySessionsToday };
    }

    await this.sessions.closeStaleSessions();

    const scoped = user.role === Role.BRANCH_ADMIN;
    const userWhere: Prisma.UserWhereInput = scoped
      ? { locationId: user.locationId }
      : {};
    const logWhere: Prisma.AuditLogWhereInput = scoped
      ? { locationId: user.locationId }
      : {};

    const [
      activeUsers,
      inactiveUsers,
      usersByRole,
      locations,
      loginsToday,
      failedLoginsToday,
      openSessions,
    ] = await Promise.all([
      this.prisma.user.count({ where: { ...userWhere, isActive: true } }),
      this.prisma.user.count({ where: { ...userWhere, isActive: false } }),
      this.prisma.user.groupBy({
        by: ['role'],
        where: { ...userWhere, isActive: true },
        orderBy: { role: 'asc' },
        _count: { _all: true },
      }),
      this.prisma.location.count({
        where: scoped ? { id: user.locationId } : { isActive: true },
      }),
      this.prisma.auditLog.count({
        where: {
          ...logWhere,
          action: AuditAction.LOGIN,
          createdAt: { gte: today },
        },
      }),
      this.prisma.auditLog.count({
        where: {
          ...logWhere,
          action: AuditAction.LOGIN_FAILED,
          createdAt: { gte: today },
        },
      }),
      this.prisma.userSession.count({
        where: { endedAt: null, user: userWhere },
      }),
    ]);

    return {
      scope: scoped ? ('location' as const) : ('all' as const),
      activeUsers,
      inactiveUsers,
      usersByRole: Object.fromEntries(
        usersByRole.map((r) => [
          r.role,
          typeof r._count === 'object' ? (r._count._all ?? 0) : 0,
        ]),
      ),
      locations,
      loginsToday,
      failedLoginsToday,
      openSessions,
    };
  }
}
