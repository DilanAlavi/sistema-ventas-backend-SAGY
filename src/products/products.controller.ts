import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Role } from '@prisma/client';
import type { Response } from 'express';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import {
  CurrentUser,
  ReqContext,
} from '../common/decorators/current-user.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateProductDto,
  ExportProductsDto,
  QueryProductsDto,
  UpdateProductDto,
  UpdateProductStatusDto,
} from './dto/product.dto';
import { ProductsExcelService } from './excel/products-excel.service';
import { ProductsImportService } from './excel/products-import.service';
import { ProductsService, productInclude } from './products.service';

/** Pueden crear, editar e importar productos */
const MANAGERS = [Role.ADMIN, Role.INVENTORY];
const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_FILE_MB = 5;

function excelFile(res: Response, buffer: Buffer, name: string) {
  const date = new Date().toISOString().slice(0, 10);
  res.set({
    'Content-Type': XLSX_MIME,
    'Content-Disposition': `attachment; filename="${name}-${date}.xlsx"`,
    'Access-Control-Expose-Headers': 'Content-Disposition',
  });
  return new StreamableFile(buffer);
}

@Controller('products')
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly excel: ProductsExcelService,
    private readonly importer: ProductsImportService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
  ) {}

  @Get()
  async findAll(@Query() query: QueryProductsDto) {
    const page = await this.products.findAll(query);
    return { ...page, data: await this.files.withImages(page.data) };
  }

  /** Conteo por tipo de empaque (pantalla Empaques) */
  @Get('packaging-summary')
  packagingSummary() {
    return this.products.packagingSummary();
  }

  /** Plantilla de Excel para la importación masiva */
  @Get('import/template')
  @Roles(...MANAGERS)
  async template(@Res({ passthrough: true }) res: Response) {
    const categories = await this.prisma.category.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      select: { name: true },
    });
    const buffer = await this.excel.buildTemplate(
      categories.map((c) => c.name),
    );
    return excelFile(res, buffer, 'plantilla-productos');
  }

  /** Importación masiva: las filas con error no se suben, el resto sí */
  @Post('import')
  @Roles(...MANAGERS)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_FILE_MB * 1024 * 1024 },
    }),
  )
  import(
    @CurrentUser() user: AuthUser,
    @UploadedFile() file: Express.Multer.File | undefined,
    @ReqContext() ctx: RequestContext,
  ) {
    if (!file) throw new BadRequestException('Selecciona un archivo Excel');
    if (!/\.xlsx$/i.test(file.originalname)) {
      throw new BadRequestException(
        'El archivo debe ser .xlsx (Excel). Si tienes un .xls o .csv, ábrelo en Excel y guárdalo como .xlsx',
      );
    }
    return this.importer.import(user, file, ctx);
  }

  /** Exporta a Excel los productos (con los filtros de la tabla) */
  @Get('export')
  async export(
    @CurrentUser() user: AuthUser,
    @Query() query: ExportProductsDto,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const products = await this.prisma.product.findMany({
      where: this.products.buildWhere(query),
      include: productInclude,
      orderBy: { code: 'asc' },
    });
    const buffer = await this.excel.buildExport(products);
    await this.audit.logFor(user, ctx, {
      action: AuditAction.PRODUCTS_EXPORTED,
      entity: 'Product',
      details: { count: products.length },
    });
    return excelFile(res, buffer, 'productos');
  }

  @Get(':id')
  async findOne(@Param('id', ParseUUIDPipe) id: string) {
    const product = await this.products.findOne(id);
    return (await this.files.withImages([product]))[0];
  }

  @Post()
  @Roles(...MANAGERS)
  create(
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateProductDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.products.create(user, dto, ctx);
  }

  @Patch(':id')
  @Roles(...MANAGERS)
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.products.update(user, id, dto, ctx);
  }

  @Patch(':id/status')
  @Roles(...MANAGERS)
  setStatus(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProductStatusDto,
    @ReqContext() ctx: RequestContext,
  ) {
    return this.products.setStatus(user, id, dto.isActive, ctx);
  }
}
