import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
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
import { PrismaService } from '../prisma/prisma.service';
import { cashNumber } from './cash-math';
import { buildCashPdf } from './cash-pdf';
import { CashService } from './cash.service';
import {
  CashAdminNoteDto,
  CashMovementDto,
  CloseCashDto,
  OpenCashDto,
  QueryCashSessionsDto,
} from './dto/cash.dto';

@Controller('cash')
@Roles(Role.ADMIN, Role.BRANCH_ADMIN, Role.SELLER)
export class CashController {
  constructor(
    private readonly cash: CashService,
    private readonly prisma: PrismaService,
  ) {}

  /** Mi caja abierta: { session: null } si no hay */
  @Get('current')
  current(@CurrentUser() user: AuthUser) {
    return this.cash.current(user);
  }

  @Post('open')
  open(
    @CurrentUser() user: AuthUser,
    @Body() dto: OpenCashDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cash.open(user, dto, ctx);
  }

  /** Entrada o retiro manual en mi caja abierta */
  @Post('movements')
  movement(
    @CurrentUser() user: AuthUser,
    @Body() dto: CashMovementDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cash.addMovement(user, dto, ctx);
  }

  @Post('close')
  close(
    @CurrentUser() user: AuthUser,
    @Body() dto: CloseCashDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cash.close(user, dto, ctx);
  }

  @Get('sessions')
  @Roles(Role.ADMIN, Role.BRANCH_ADMIN)
  findAll(@CurrentUser() user: AuthUser, @Query() q: QueryCashSessionsDto) {
    return this.cash.findAll(user, q);
  }

  @Get('users')
  @Roles(Role.ADMIN, Role.BRANCH_ADMIN)
  users(@CurrentUser() user: AuthUser) {
    return this.cash.users(user);
  }

  @Get('sessions/:id')
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.cash.findOne(user, id);
  }

  /** Arqueo en PDF */
  @Get('sessions/:id/pdf')
  async pdf(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const [session, company] = await Promise.all([
      this.cash.findOne(user, id),
      this.prisma.company.findUnique({ where: { id: 1 } }),
    ]);
    const buffer = await buildCashPdf(session, {
      name: company?.name ?? 'SAGY',
      address: company?.address ?? null,
      phone: company?.phone ?? null,
      logo: company?.logo ?? null,
    });
    res.set({
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="arqueo-${cashNumber(session.number)}.pdf"`,
      'Access-Control-Expose-Headers': 'Content-Disposition',
    });
    return new StreamableFile(buffer);
  }

  @Put('sessions/:id/admin-note')
  @Roles(Role.ADMIN)
  adminNote(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CashAdminNoteDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.cash.setAdminNote(user, id, dto, ctx);
  }
}
