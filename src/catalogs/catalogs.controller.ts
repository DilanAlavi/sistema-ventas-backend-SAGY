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
  CreateCatalogItemDto,
  QueryCatalogDto,
  UpdateCatalogItemDto,
} from './catalogs.dto';
import { CatalogsService } from './catalogs.service';

/** Quienes administran productos también administran categorías y marcas */
const MANAGERS = [Role.ADMIN, Role.INVENTORY];

@Controller('categories')
export class CategoriesController {
  constructor(private readonly catalogs: CatalogsService) {}

  @Get()
  findAll(@Query() q: QueryCatalogDto) {
    return this.catalogs.findAll('category', q);
  }

  @Post()
  @Roles(...MANAGERS)
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateCatalogItemDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.catalogs.create('category', user, dto, ctx);
  }

  @Patch(':id')
  @Roles(...MANAGERS)
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCatalogItemDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.catalogs.update('category', user, id, dto, ctx);
  }
}

@Controller('brands')
export class BrandsController {
  constructor(private readonly catalogs: CatalogsService) {}

  @Get()
  findAll(@Query() q: QueryCatalogDto) {
    return this.catalogs.findAll('brand', q);
  }

  @Post()
  @Roles(...MANAGERS)
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateCatalogItemDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.catalogs.create('brand', user, dto, ctx);
  }

  @Patch(':id')
  @Roles(...MANAGERS)
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCatalogItemDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.catalogs.update('brand', user, id, dto, ctx);
  }
}
