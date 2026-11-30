import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import {
  CurrentUser,
  ReqContext,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import {
  CreateLocationDto,
  QueryLocationsDto,
  UpdateLocationDto,
} from './dto/location.dto';
import { LocationsService } from './locations.service';

@Controller('locations')
export class LocationsController {
  constructor(private readonly locations: LocationsService) {}

  @Get()
  @Roles(Role.ADMIN, Role.BRANCH_ADMIN)
  findAll(@CurrentUser() user: AuthUser, @Query() query: QueryLocationsDto) {
    return this.locations.findAll(user, query);
  }

  /** Lista corta para los selectores de formularios */
  @Get('options')
  @Roles(Role.ADMIN, Role.BRANCH_ADMIN)
  options(@CurrentUser() user: AuthUser) {
    return this.locations.options(user);
  }

  @Post()
  @Roles(Role.ADMIN)
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateLocationDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.locations.create(user, dto, ctx);
  }

  @Patch(':id')
  @Roles(Role.ADMIN)
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLocationDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.locations.update(user, id, dto, ctx);
  }
}
