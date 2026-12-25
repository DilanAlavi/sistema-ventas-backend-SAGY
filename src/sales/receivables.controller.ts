import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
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
import { PrismaService } from '../prisma/prisma.service';
import { buildReceiptPdf, buildStatementPdf } from './credit-pdf';
import { CreditService } from './credit.service';
import { CreatePaymentDto, QueryReceivablesDto } from './dto/credit.dto';
import { receiptNumber } from './numbers';

/** Cuentas por cobrar: deuda de los clientes y abonos */
@Controller('receivables')
@Roles(Role.ADMIN, Role.BRANCH_ADMIN, Role.SELLER)
export class ReceivablesController {
  constructor(
    private readonly credit: CreditService,
    private readonly prisma: PrismaService,
  ) {}

  @Get()
  findAll(@Query() q: QueryReceivablesDto) {
    return this.credit.receivables(q);
  }

  /** Sedes con ventas a crédito (para el filtro) */
  @Get('locations')
  locations() {
    return this.prisma.location.findMany({
      where: { sales: { some: { creditAmount: { gt: 0 } } } },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    });
  }

  @Get(':customerId')
  account(@Param('customerId', ParseUUIDPipe) customerId: string) {
    return this.credit.account(customerId);
  }

  @Post(':customerId/payments')
  pay(
    @CurrentUser() user: AuthUser,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: CreatePaymentDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.credit.pay(user, customerId, dto, ctx);
  }

  /** Estado de cuenta en PDF */
  @Get(':customerId/pdf')
  async statementPdf(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const [account, company] = await Promise.all([
      this.credit.account(customerId),
      this.company(),
    ]);
    return this.file(
      res,
      'estado-de-cuenta',
      await buildStatementPdf(account, company),
    );
  }

  /** Recibo de un abono en PDF */
  @Get(':customerId/payments/:id/pdf')
  async receiptPdf(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const [payment, company] = await Promise.all([
      this.credit.payment(customerId, id),
      this.company(),
    ]);
    return this.file(
      res,
      `recibo-${receiptNumber(payment.number)}`,
      await buildReceiptPdf(payment, company),
    );
  }

  private async company() {
    const c = await this.prisma.company.findUnique({ where: { id: 1 } });
    return {
      name: c?.name ?? 'SAGY',
      address: c?.address ?? null,
      phone: c?.phone ?? null,
      logo: c?.logo ?? null,
    };
  }

  private file(res: Response, name: string, buffer: Buffer) {
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${name}.pdf"`,
      'Access-Control-Expose-Headers': 'Content-Disposition',
    });
    return new StreamableFile(buffer);
  }
}
