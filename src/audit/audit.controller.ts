import { Controller, Get, Query } from '@nestjs/common';
import { Role } from '@prisma/client';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import type { AuthUser } from '../common/types/auth-user';
import { AuditService } from './audit.service';
import { QueryAuditLogsDto, QuerySessionsDto } from './dto/query-audit.dto';

@Controller('audit')
@Roles(Role.ADMIN, Role.BRANCH_ADMIN)
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  /** Historial de acciones */
  @Get('logs')
  findLogs(@CurrentUser() user: AuthUser, @Query() query: QueryAuditLogsDto) {
    return this.audit.findLogs(user, query);
  }

  /** Entradas y salidas (sesiones) */
  @Get('sessions')
  findSessions(
    @CurrentUser() user: AuthUser,
    @Query() query: QuerySessionsDto,
  ) {
    return this.audit.findSessions(user, query);
  }
}
