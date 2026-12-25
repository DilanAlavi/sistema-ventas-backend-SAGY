import { Controller, Get, Query, Res, StreamableFile } from '@nestjs/common';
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
import { ExportReportDto, QueryReportDto } from './reports.dto';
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

/** Reportes de ventas: Admin (todas las sedes) y Admin Sucursal (la suya) */
@Controller('reports')
@Roles(Role.ADMIN, Role.BRANCH_ADMIN)
export class ReportsController {
  constructor(
    private readonly reports: ReportsService,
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
      this.prisma.company.findUnique({ where: { id: 1 } }),
    ]);
    const buffer =
      q.format === 'xlsx'
        ? await buildReportExcel(report, q.section)
        : await buildReportPdf(report, q.section, {
            name: company?.name ?? 'SAGY',
            address: company?.address ?? null,
            phone: company?.phone ?? null,
            logo: company?.logo ?? null,
          });
    const name = `ventas-${FILE_NAME[q.section]}-${q.from}${q.to === q.from ? '' : `-a-${q.to}`}.${q.format}`;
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
