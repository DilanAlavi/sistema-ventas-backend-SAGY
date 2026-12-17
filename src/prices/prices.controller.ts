import {
  BadRequestException,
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
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Role } from '@prisma/client';
import type { Response } from 'express';
import {
  CurrentUser,
  ReqContext,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import {
  CreatePriceListDto,
  CreateZoneDto,
  QueryPricesDto,
  SaveProductPricesDto,
  UpdatePriceListDto,
  UpdateZoneDto,
} from './dto/prices.dto';
import { PricesExcelService } from './prices-excel.service';
import { PricesService } from './prices.service';

/**
 * Precios: todos pueden consultar (los que no son Admin, solo la zona de su sede
 * y sin ver costos). Solo el Admin edita.
 */
@Controller('prices')
export class PricesController {
  constructor(
    private readonly prices: PricesService,
    private readonly excel: PricesExcelService,
  ) {}

  @Get('config')
  config() {
    return this.prices.config();
  }

  @Get('plus')
  @Roles(Role.ADMIN)
  plus() {
    return this.prices.plusSummary();
  }

  @Post('lists')
  @Roles(Role.ADMIN)
  createList(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreatePriceListDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.prices.createList(user, dto, ctx);
  }

  @Patch('lists/:id')
  @Roles(Role.ADMIN)
  updateList(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePriceListDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.prices.updateList(user, id, dto, ctx);
  }

  @Post('zones')
  @Roles(Role.ADMIN)
  createZone(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateZoneDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.prices.createZone(user, dto, ctx);
  }

  @Patch('zones/:id')
  @Roles(Role.ADMIN)
  updateZone(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateZoneDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.prices.updateZone(user, id, dto, ctx);
  }

  @Get()
  findAll(@CurrentUser() user: AuthUser, @Query() q: QueryPricesDto) {
    return this.prices.findAll(user, q);
  }

  @Get('export')
  @Roles(Role.ADMIN)
  async export(
    @Query('zoneId') zoneId: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const buffer = await this.excel.export(zoneId || undefined);
    const date = new Date().toISOString().slice(0, 10);
    res.set({
      'Content-Type':
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="precios-${date}.xlsx"`,
      'Access-Control-Expose-Headers': 'Content-Disposition',
    });
    return new StreamableFile(buffer);
  }

  @Post('import')
  @Roles(Role.ADMIN)
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024 } }),
  )
  import(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    if (!file) throw new BadRequestException('Selecciona un archivo Excel');
    if (!/\.xlsx$/i.test(file.originalname)) {
      throw new BadRequestException('El archivo debe ser .xlsx (Excel)');
    }
    return this.excel.import(user, file, ctx);
  }

  @Get('products/:id')
  findOne(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.prices.findOne(user, id);
  }

  @Put('products/:id')
  @Roles(Role.ADMIN)
  save(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveProductPricesDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.prices.save(user, id, dto, ctx);
  }
}
