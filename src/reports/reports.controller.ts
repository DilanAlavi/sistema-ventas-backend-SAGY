import {
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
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
import { PrismaService } from '../prisma/prisma.service';
import { buildReportExcel } from './report-excel';
import { buildReportPdf } from './report-pdf';
import {
  buildProductExcel,
  buildProductPdf,
  type ProductFile,
} from './product-files';
import { ProductReportsService } from './product-reports.service';
import { SORT_LABEL, detailTables, productTable } from './product-tables';
import { dmy } from './report-tables';
import {
  ExportProductsDto,
  ExportReportDto,
  QueryProductsDto,
  QueryReportDto,
} from './reports.dto';
import { ReportsService } from './reports.service';

const MIME = {
  pdf: 'application/pdf',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const FILE_NAME = {
  all: 'completo',
  summary: 'resumen',
  days: 'por-dia',
  locations: 'por-sucursal',
  sellers: 'por-vendedor',
  products: 'por-categoria-y-marca',
  types: 'por-tipo-de-cliente',
};

const VIEW_NAME = {
  general: 'mas-vendidos',
  locations: 'mas-vendidos-por-sucursal',
  customer: 'de-un-cliente',
  'customer-locations': 'de-un-cliente-por-sucursal',
  unsold: 'sin-ventas',
};
const PRODUCT_NOTE =
  'Piezas = cantidad × piezas de cada presentación. Sin ventas anuladas; la devolución resta el día en que se hizo.';

/** Reportes de ventas: Admin (todas las sedes) y Admin Sucursal (la suya) */
@Controller('reports')
@Roles(Role.ADMIN, Role.BRANCH_ADMIN)
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
    private readonly productReports: ProductReportsService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get('filters')
  filters(@CurrentUser() user: AuthUser) {
    return this.reports.filters(user);
  }

  @Get('sales')
  sales(@CurrentUser() user: AuthUser, @Query() q: QueryReportDto) {
    return this.reports.sales(user, q);
  }

  /** Un reporte (o todos) en Excel o PDF */
  @Get('sales/export')
  async export(
    @CurrentUser() user: AuthUser,
    @Query() q: ExportReportDto,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const [report, company] = await Promise.all([
      this.reports.sales(user, q),
      this.company(),
    ]);
    const buffer =
      q.format === 'xlsx'
        ? await buildReportExcel(report, q.section)
        : await buildReportPdf(report, q.section, company);
    return this.send(
      user,
      ctx,
      res,
      buffer,
      q,
      `ventas-${FILE_NAME[q.section]}`,
    );
  }

  /** Productos con lo que se vendió en cada sucursal, y los que no se vendieron */
  @Get('products')
  products(@CurrentUser() user: AuthUser, @Query() q: QueryProductsDto) {
    return this.productReports.products(user, q);
  }

  @Get('products/customers')
  customers(@CurrentUser() user: AuthUser, @Query() q: QueryProductsDto) {
    return this.productReports.customers(user, q);
  }

  /** La vista que se está mirando, en Excel o PDF */
  @Get('products/export')
  async exportProducts(
    @CurrentUser() user: AuthUser,
    @Query() q: ExportProductsDto,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const [report, names] = await Promise.all([
      this.productReports.products(user, q),
      this.catalogNames(q),
    ]);
    const table = productTable(report, q.view, q.sort, q.search);
    const buffer = await this.productFile(q.format, {
      title: table.title,
      info: [
        ...this.info(report),
        ['Categoría', names.category],
        ['Marca', names.brand],
        ...(q.view === 'unsold'
          ? []
          : [['Orden', SORT_LABEL[q.sort]] as [string, string]]),
        ...(q.search?.trim()
          ? [['Búsqueda', q.search.trim()] as [string, string]]
          : []),
      ],
      tables: [table],
      note: PRODUCT_NOTE,
    });
    return this.send(
      user,
      ctx,
      res,
      buffer,
      q,
      `productos-${VIEW_NAME[q.view]}`,
    );
  }

  @Get('products/:id')
  product(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: QueryProductsDto,
  ) {
    return this.productReports.product(user, id, q);
  }

  @Get('products/:id/export')
  async exportProduct(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: ExportProductsDto,
    @ReqContext() ctx: RequestContext,
    @Res({ passthrough: true }) res: Response,
  ) {
    const detail = await this.productReports.product(user, id, q);
    const buffer = await this.productFile(q.format, {
      title: `${detail.product.code} ${detail.product.name}`,
      info: this.info(detail),
      tables: detailTables(detail),
      note: `${PRODUCT_NOTE} Ventas por mes: los 12 meses que terminan el ${dmy(q.to)}.`,
    });
    const code = detail.product.code.replace(/[^A-Za-z0-9]+/g, '-');
    return this.send(user, ctx, res, buffer, q, `producto-${code}`);
  }

  private info(r: {
    from: string;
    to: string;
    location: string | null;
    type: string | null;
    customer: string | null;
  }): [string, string][] {
    return [
      [
        'Fechas',
        r.from === r.to ? dmy(r.from) : `${dmy(r.from)} al ${dmy(r.to)}`,
      ],
      ['Sucursal', r.location ?? 'Todas'],
      r.customer
        ? ['Cliente', r.customer]
        : ['Tipo de cliente', r.type ?? 'Todos'],
      ...(r.customer && r.type
        ? [['Tipo de cliente', r.type] as [string, string]]
        : []),
    ];
  }

  private async catalogNames(q: QueryProductsDto) {
    const select = { name: true };
    const [category, brand] = await Promise.all([
      q.categoryId
        ? this.prisma.category.findUnique({
            where: { id: q.categoryId },
            select,
          })
        : null,
      q.brandId
        ? this.prisma.brand.findUnique({ where: { id: q.brandId }, select })
        : null,
    ]);
    return {
      category: category?.name ?? (q.categoryId ? '—' : 'Todas'),
      brand: brand?.name ?? (q.brandId ? '—' : 'Todas'),
    };
  }

  private async productFile(format: 'xlsx' | 'pdf', file: ProductFile) {
    return format === 'xlsx'
      ? buildProductExcel(file)
      : buildProductPdf(file, await this.company());
  }

  private async company() {
    const company = await this.prisma.company.findUnique({ where: { id: 1 } });
    return {
      name: company?.name ?? 'SAGY',
      address: company?.address ?? null,
      phone: company?.phone ?? null,
      logo: company?.logo ?? null,
    };
  }

  /** Envía el archivo y lo deja en la auditoría */
  private async send(
    user: AuthUser,
    ctx: RequestContext,
    res: Response,
    buffer: Buffer,
    q: ExportReportDto | ExportProductsDto,
    title: string,
  ) {
    const name = `${title}-${q.from}${q.to === q.from ? '' : `-a-${q.to}`}.${q.format}`;
    await this.audit.logFor(user, ctx, {
      action: AuditAction.REPORT_EXPORTED,
      entity: 'Report',
      details: { target: name },
    });
    res.set({
      'Content-Type': MIME[q.format],
      'Content-Disposition': `attachment; filename="${name}"`,
      'Access-Control-Expose-Headers': 'Content-Disposition',
    });
    return new StreamableFile(buffer);
  }
}
