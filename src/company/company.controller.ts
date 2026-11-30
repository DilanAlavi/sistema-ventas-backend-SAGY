import { Body, Controller, Get, Put } from '@nestjs/common';
import { Role } from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import {
  CurrentUser,
  ReqContext,
} from '../common/decorators/current-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { Roles } from '../common/decorators/roles.decorator';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { UpdateCompanyDto } from './company.dto';

const DEFAULT_COMPANY = {
  id: 1,
  name: 'SAGY',
  address: null,
  phone: null,
  logo: null,
};

@Controller('company')
export class CompanyController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Público: la pantalla de login muestra el nombre y logo */
  @Public()
  @Get()
  async get() {
    const company = await this.prisma.company.findUnique({ where: { id: 1 } });
    return company ?? DEFAULT_COMPANY;
  }

  @Put()
  @Roles(Role.ADMIN)
  async update(
    @CurrentUser() user: AuthUser,
    @Body() dto: UpdateCompanyDto,
    @ReqContext() ctx: RequestContext,
  ) {
    const before = await this.prisma.company.findUnique({ where: { id: 1 } });
    const company = await this.prisma.company.upsert({
      where: { id: 1 },
      update: dto,
      create: { id: 1, ...dto },
    });

    await this.audit.logFor(user, ctx, {
      action: AuditAction.COMPANY_UPDATED,
      entity: 'Company',
      entityId: '1',
      details: {
        before: {
          name: before?.name ?? null,
          address: before?.address ?? null,
          phone: before?.phone ?? null,
          logoChanged: (before?.logo ?? null) !== (company.logo ?? null),
        },
        after: {
          name: company.name,
          address: company.address,
          phone: company.phone,
        },
      },
    });
    return company;
  }
}
