import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser } from '../common/decorators/current-user.decorator';
import type { AuthUser } from '../common/types/auth-user';
import { QueryDashboardDto } from './dashboard.dto';
import { DashboardService } from './dashboard.service';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  /** Todo el panel de inicio en una sola llamada, según el rol */
  @Get()
  get(@CurrentUser() user: AuthUser, @Query() q: QueryDashboardDto) {
    return this.dashboard.get(user, q.locationId);
  }
}
