import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import { IsNotEmpty, IsString, IsUUID, MaxLength } from 'class-validator';
import {
  CurrentUser,
  ReqContext,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import { TrimUpper } from '../common/transforms';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PlusService } from './plus.service';

class PlusGroupDto {
  @TrimUpper()
  @IsString()
  @IsNotEmpty({ message: 'El nombre es obligatorio' })
  @MaxLength(60)
  name: string;
}

class CustomerRefDto {
  @IsUUID()
  customerId: string;
}

class ProductRefDto {
  @IsUUID()
  productId: string;
}

/** Precios Plus: solo el Admin */
@Controller('prices/plus')
@Roles(Role.ADMIN)
export class PlusController {
  constructor(private readonly plus: PlusService) {}

  @Get()
  overview() {
    return this.plus.overview();
  }

  @Delete('products/:productId')
  removePlusPrice(
    @CurrentUser() user: AuthUser,
    @Param('productId', ParseUUIDPipe) productId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.plus.removePlusPrice(user, productId, ctx);
  }

  @Post('groups')
  createGroup(
    @CurrentUser() user: AuthUser,
    @Body() dto: PlusGroupDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.plus.createGroup(user, dto.name, ctx);
  }

  @Patch('groups/:id')
  renameGroup(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PlusGroupDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.plus.renameGroup(user, id, dto.name, ctx);
  }

  @Delete('groups/:id')
  deleteGroup(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.plus.deleteGroup(user, id, ctx);
  }

  @Post('groups/:id/customers')
  addCustomer(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CustomerRefDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.plus.addCustomer(user, id, dto.customerId, ctx);
  }

  @Delete('groups/:id/customers/:customerId')
  removeCustomer(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.plus.removeCustomer(user, id, customerId, ctx);
  }

  @Post('groups/:id/products')
  addProduct(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProductRefDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.plus.addProduct(user, id, dto.productId, ctx);
  }

  @Delete('groups/:id/products/:productId')
  removeProduct(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('productId', ParseUUIDPipe) productId: string,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.plus.removeProduct(user, id, productId, ctx);
  }
}
