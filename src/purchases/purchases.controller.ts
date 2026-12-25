import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { Role } from '@prisma/client';
import type { Response } from 'express';
import { pdfCompany, sendPdf } from '../common/company-pdf';
import {
  CurrentUser,
  ReqContext,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { purchaseNumber } from './purchase-math';
import { buildPurchasePdf, buildSupplierPdf } from './purchase-pdf';
import {
  ApplyCostsDto,
  CancelDto,
  CreatePurchaseDto,
  CreateSupplierDto,
  CreateSupplierPaymentDto,
  QueryPurchasesDto,
  QuerySupplierPaymentsDto,
  QuerySuppliersDto,
  ReceivePurchaseDto,
  SupplierStatusDto,
  UpdateCostsDto,
  UpdatePurchaseDto,
  UpdateSupplierDto,
} from './purchases.dto';
import { PurchasesService } from './purchases.service';
import { SupplierPaymentsService } from './supplier-payments.service';
import { SuppliersService } from './suppliers.service';

/** Proveedores: Inventario los usa al comprar; montos y desactivar, solo Admin */
@Controller('suppliers')
@Roles(Role.ADMIN, Role.INVENTORY)
export class SuppliersController {
  constructor(
    private readonly suppliers: SuppliersService,
    private readonly payments: SupplierPaymentsService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  findAll(@CurrentUser() user: AuthUser, @Query() q: QuerySuppliersDto) {
    return this.suppliers.findAll(user, q);
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateSupplierDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.suppliers.create(user, dto, ctx);
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateSupplierDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.suppliers.update(user, id, dto, ctx);
  }

  @Patch(':id/status')
  @Roles(Role.ADMIN)
  setStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SupplierStatusDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.suppliers.setStatus(user, id, dto.isActive, ctx);
  }

  /** Ficha: compras, total comprado, saldo y pagos */
  @Get(':id/account')
  @Roles(Role.ADMIN)
  account(@Param('id', ParseUUIDPipe) id: string) {
    return this.payments.account(id);
  }

  @Get(':id/pdf')
  @Roles(Role.ADMIN)
  async pdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const [account, company] = await Promise.all([
      this.payments.account(id),
      pdfCompany(this.prisma),
    ]);
    return sendPdf(
      res,
      'cuenta-de-proveedor',
      await buildSupplierPdf(account, company),
    );
  }
}

/** Compras. Inventario: las de su sede y sin costos */
@Controller('purchases')
@Roles(Role.ADMIN, Role.INVENTORY)
export class PurchasesController {
  constructor(
    private readonly purchases: PurchasesService,
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
  ) {}

  @Get()
  findAll(@CurrentUser() user: AuthUser, @Query() q: QueryPurchasesDto) {
    return this.purchases.findAll(user, q);
  }

  /** Pestaña Compras de la ficha del producto */
  @Get('by-product/:productId')
  @Roles(Role.ADMIN)
  byProduct(@Param('productId', ParseUUIDPipe) productId: string) {
    return this.purchases.byProduct(productId);
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreatePurchaseDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.purchases.create(user, dto, ctx);
  }

  @Get(':id')
  async findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const purchase = await this.purchases.findOne(user, id);
    const images = await this.files.mainImages(
      purchase.items.map((i) => i.productId),
    );
    return {
      ...purchase,
      items: purchase.items.map((i) => ({
        ...i,
        product: { ...i.product, imageUrl: images.get(i.productId) ?? null },
      })),
    };
  }

  @Get(':id/pdf')
  async pdf(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const [purchase, company] = await Promise.all([
      this.purchases.findOne(user, id),
      pdfCompany(this.prisma),
    ]);
    return sendPdf(
      res,
      `compra-${purchaseNumber(purchase.number)}`,
      await buildPurchasePdf(purchase, company),
    );
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePurchaseDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.purchases.update(user, id, dto, ctx);
  }

  @Put(':id/costs')
  @Roles(Role.ADMIN)
  updateCosts(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCostsDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.purchases.updateCosts(user, id, dto, ctx);
  }

  @Post(':id/receive')
  receive(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReceivePurchaseDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.purchases.receive(user, id, dto, ctx);
  }

  @Post(':id/cancel')
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.purchases.cancel(user, id, dto.reason, ctx);
  }

  /** Costo actual y nuevo de los productos de una compra recibida */
  @Get(':id/product-costs')
  @Roles(Role.ADMIN)
  costChanges(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.purchases.costChanges(user, id);
  }

  @Post(':id/product-costs')
  @Roles(Role.ADMIN)
  applyCosts(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ApplyCostsDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.purchases.applyCosts(user, id, dto, ctx);
  }
}

/** Pagos a proveedores y cuentas por pagar: solo Admin */
@Controller('supplier-payments')
@Roles(Role.ADMIN)
export class SupplierPaymentsController {
  constructor(private readonly payments: SupplierPaymentsService) {}

  @Get()
  findAll(@Query() q: QuerySupplierPaymentsDto) {
    return this.payments.findAll(q);
  }

  @Get('payable')
  payable() {
    return this.payments.payable();
  }

  @Post()
  pay(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateSupplierPaymentDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.payments.pay(user, dto, ctx);
  }

  @Post(':id/cancel')
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.payments.cancel(user, id, dto.reason, ctx);
  }
}
