import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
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
import { quoteNumber } from '../sales/numbers';
import { buildQuotePdf, quoteText } from './quote-pdf';
import { CancelQuoteDto, CreateQuoteDto, QueryQuotesDto } from './quotes.dto';
import { QuotesService } from './quotes.service';

@Controller('quotes')
@Roles(Role.ADMIN, Role.BRANCH_ADMIN, Role.SELLER)
export class QuotesController {
  constructor(
    private readonly quotes: QuotesService,
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
  ) {}

  @Get()
  findAll(@CurrentUser() user: AuthUser, @Query() q: QueryQuotesDto) {
    return this.quotes.findAll(user, q);
  }

  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateQuoteDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.quotes.create(user, dto, ctx);
  }

  @Get(':id')
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.quotes.findOne(user, id);
  }

  /** Para cargarla en la caja (convertir) o en una cotización nueva (copiar) */
  @Get(':id/cart')
  async cart(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const cart = await this.quotes.cart(user, id);
    return { ...cart, products: await this.files.withImages(cart.products) };
  }

  /** Resumen para enviar por WhatsApp */
  @Get(':id/text')
  async text(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const [quote, company] = await Promise.all([
      this.quotes.findOne(user, id),
      pdfCompany(this.prisma),
    ]);
    return { text: quoteText(quote, company.name) };
  }

  @Get(':id/pdf')
  async pdf(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const [quote, company] = await Promise.all([
      this.quotes.findOne(user, id),
      pdfCompany(this.prisma),
    ]);
    return sendPdf(
      res,
      `cotizacion-${quoteNumber(quote.number)}`,
      await buildQuotePdf(quote, company),
    );
  }

  @Post(':id/cancel')
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelQuoteDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.quotes.cancel(user, id, dto, ctx);
  }
}
