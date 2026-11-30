import { Body, Controller, Get, Put } from '@nestjs/common';
import { Role } from '@prisma/client';
import { IsBoolean } from 'class-validator';
import {
  CurrentUser,
  ReqContext,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { SettingsService } from './settings.service';

class BooleanSettingDto {
  @IsBoolean()
  value: boolean;
}

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  all() {
    return this.settings.all();
  }

  /** Activar/desactivar que las ventas descuenten stock */
  @Put('deduct-stock-on-sale')
  @Roles(Role.ADMIN)
  setDeductStock(
    @CurrentUser() user: AuthUser,
    @Body() dto: BooleanSettingDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.settings.set(user, 'deductStockOnSale', dto.value, ctx);
  }
}
