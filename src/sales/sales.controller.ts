import {
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Response } from 'express';
import {
  CurrentUser,
  ReqContext,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { CustomersService } from './customers.service';
import {
  CancelSaleDto,
  CatalogQueryDto,
  CreateCustomerDto,
  CreateSaleDto,
  CreateSaleReturnDto,
  QueryCustomersDto,
  QuerySalesDto,
  UpdateCustomerDto,
} from './dto/sales.dto';
import { CreditService } from './credit.service';
import { UpdateCreditDto } from './dto/credit.dto';
import { returnNumber, saleNumber } from './numbers';
import { ReturnsService } from './returns.service';
import { buildReturnPdf } from './return-pdf';
import { buildSalePdf } from './sale-pdf';
import { SalePricingService } from './sale-pricing.service';
import { SalesService } from './sales.service';

/** Quienes venden */
const SELLERS = [Role.ADMIN, Role.BRANCH_ADMIN, Role.SELLER];

@Controller('customers')
export class CustomersController {
  constructor(
    private readonly customers: CustomersService,
    private readonly credit: CreditService,
  ) {}

  /** Todos ven y crean clientes; solo los administradores asignan tipos mayoristas */
  @Get()
  findAll(@Query() q: QueryCustomersDto) {
    return this.customers.findAll(q);
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateCustomerDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.customers.create(user, dto, ctx);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCustomerDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.customers.update(user, id, dto, ctx);
  }

  /** Crédito del cliente: habilitar, límite y plazo */
  @Put(':id/credit')
  @Roles(Role.ADMIN)
  updateCredit(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCreditDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.credit.updateTerms(user, id, dto, ctx);
  }
}

@Controller('sales')
@Roles(...SELLERS)
export class SalesController {
  constructor(
    private readonly sales: SalesService,
    private readonly returns: ReturnsService,
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    private readonly pricing: SalePricingService,
  ) {}

  @Get('locations')
  locations(@CurrentUser() user: AuthUser) {
    return this.sales.sellingLocations(user);
  }

  /** Buscador de productos de la caja (con precios de todos los tipos de cliente) */
  @Get('catalog')
  async catalog(@CurrentUser() user: AuthUser, @Query() q: CatalogQueryDto) {
    const result = await this.sales.catalog(user, q);
    return { ...result, items: await this.files.withImages(result.items) };
  }

  @Get('default-list')
  async defaultList() {
    const list = await this.pricing.defaultList();
    return { id: list.id, name: list.name };
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateSaleDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.sales.create(user, dto, ctx);
  }

  @Get()
  findAll(@CurrentUser() user: AuthUser, @Query() q: QuerySalesDto) {
    return this.sales.findAll(user, q);
  }

  @Get(':id')
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.sales.findOne(user, id);
  }

  /** Nota de venta en PDF */
  @Get(':id/pdf')
  async pdf(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const [sale, company] = await Promise.all([
      this.sales.findOne(user, id),
      this.prisma.company.findUnique({ where: { id: 1 } }),
    ]);
    const buffer = await buildSalePdf(sale, {
      name: company?.name ?? 'SAGY',
      address: company?.address ?? null,
      phone: company?.phone ?? null,
      logo: company?.logo ?? null,
    });
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="nota-${saleNumber(sale.number)}.pdf"`,
      'Access-Control-Expose-Headers': 'Content-Disposition',
    });
    return new StreamableFile(buffer);
  }

  @Post(':id/cancel')
  @Roles(Role.ADMIN, Role.BRANCH_ADMIN)
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelSaleDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.sales.cancel(user, id, dto, ctx);
  }

  /** Devolver parte de una venta */
  @Post(':id/returns')
  @Roles(Role.ADMIN, Role.BRANCH_ADMIN)
  createReturn(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateSaleReturnDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.returns.create(user, id, dto, ctx);
  }

  /** Comprobante de devolución en PDF */
  @Get(':id/returns/:returnId/pdf')
  async returnPdf(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('returnId', ParseUUIDPipe) returnId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const [sale, company] = await Promise.all([
      this.sales.findOne(user, id),
      this.prisma.company.findUnique({ where: { id: 1 } }),
    ]);
    const ret = sale.returns.find((r) => r.id === returnId);
    if (!ret) throw new NotFoundException('Devolución no encontrada');
    const buffer = await buildReturnPdf(sale, ret, {
      name: company?.name ?? 'SAGY',
      address: company?.address ?? null,
      phone: company?.phone ?? null,
      logo: company?.logo ?? null,
    });
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="devolucion-${returnNumber(ret.number)}.pdf"`,
      'Access-Control-Expose-Headers': 'Content-Disposition',
    });
    return new StreamableFile(buffer);
  }
}
