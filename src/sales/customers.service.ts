import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { paginate } from '../common/dto/pagination.dto';
import { normalizeKey, upperClean } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { listChain } from '../prices/pricing';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateCustomerDto,
  QueryCustomersDto,
  UpdateCustomerDto,
} from './dto/sales.dto';

export const customerInclude = {
  priceList: {
    select: { id: true, name: true, isWholesale: true, isSpecial: true },
  },
  // Estados Plus del cliente: la caja sabe en qué productos recibe precio Plus
  plusGroups: {
    select: {
      group: {
        select: {
          name: true,
          isMain: true,
          products: { select: { productId: true } },
        },
      },
    },
  },
} satisfies Prisma.CustomerInclude;

const searchText = (c: {
  name: string;
  documentNumber?: string | null;
  phone?: string | null;
}) => normalizeKey([c.name, c.documentNumber ?? '', c.phone ?? ''].join(' '));

const canAssignAnyList = (actor: AuthUser) =>
  actor.role === Role.ADMIN || actor.role === Role.BRANCH_ADMIN;

@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async findAll(q: QueryCustomersDto) {
    const where: Prisma.CustomerWhereInput = {
      priceListId: q.priceListId,
      ...(q.wholesale ? { priceList: { isWholesale: true } } : {}),
      isActive:
        q.status === 'active'
          ? true
          : q.status === 'inactive'
            ? false
            : undefined,
    };
    if (q.search) {
      where.AND = normalizeKey(q.search)
        .split(' ')
        .filter(Boolean)
        .map((term) => ({ searchText: { contains: term } }));
    }
    const [data, total] = await Promise.all([
      this.prisma.customer.findMany({
        where,
        include: customerInclude,
        orderBy: { name: 'asc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.customer.count({ where }),
    ]);
    return paginate(data, total, q);
  }

  async create(actor: AuthUser, dto: CreateCustomerDto, ctx: RequestContext) {
    const name = upperClean(dto.name);
    await this.assertList(actor, dto.priceListId);
    await this.assertDocumentFree(dto.documentNumber);
    const customer = await this.prisma.customer.create({
      data: {
        name,
        documentNumber: dto.documentNumber ?? null,
        phone: dto.phone ?? null,
        priceListId: dto.priceListId,
        searchText: searchText({ ...dto, name }),
        createdById: actor.id,
      },
      include: customerInclude,
    });
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.CUSTOMER_CREATED,
      entity: 'Customer',
      entityId: customer.id,
      details: { target: customer.name, priceList: customer.priceList.name },
    });
    return customer;
  }

  async update(
    actor: AuthUser,
    id: string,
    dto: UpdateCustomerDto,
    ctx: RequestContext,
  ) {
    const current = await this.prisma.customer.findUnique({
      where: { id },
      include: customerInclude,
    });
    if (!current) throw new NotFoundException('Cliente no encontrado');
    if (dto.isActive !== undefined && actor.role !== Role.ADMIN) {
      throw new ForbiddenException(
        'Solo el Administrador puede activar o desactivar clientes',
      );
    }
    if (dto.priceListId && dto.priceListId !== current.priceListId) {
      if (!canAssignAnyList(actor)) {
        throw new ForbiddenException(
          'Solo un administrador puede cambiar el tipo de cliente',
        );
      }
      await this.assertList(actor, dto.priceListId);
    }
    if (dto.documentNumber && dto.documentNumber !== current.documentNumber) {
      await this.assertDocumentFree(dto.documentNumber);
    }
    const name = dto.name ? upperClean(dto.name) : current.name;
    const documentNumber =
      dto.documentNumber !== undefined
        ? dto.documentNumber
        : current.documentNumber;
    const phone = dto.phone !== undefined ? dto.phone : current.phone;
    const updated = await this.prisma.customer.update({
      where: { id },
      data: {
        name,
        documentNumber,
        phone,
        priceListId: dto.priceListId,
        isActive: dto.isActive,
        searchText: searchText({ name, documentNumber, phone }),
      },
      include: customerInclude,
    });

    const before: Record<string, string | boolean | null> = {};
    const after: Record<string, string | boolean | null> = {};
    const compare = (
      k: string,
      a: string | boolean | null,
      b: string | boolean | null,
    ) => {
      if (a !== b) {
        before[k] = a;
        after[k] = b;
      }
    };
    compare('name', current.name, updated.name);
    compare('documentNumber', current.documentNumber, updated.documentNumber);
    compare('phone', current.phone, updated.phone);
    compare('priceList', current.priceList.name, updated.priceList.name);
    compare('isActive', current.isActive, updated.isActive);
    if (Object.keys(after).length) {
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.CUSTOMER_UPDATED,
        entity: 'Customer',
        entityId: id,
        details: { target: updated.name, before, after },
      });
    }
    return updated;
  }

  private async assertList(actor: AuthUser, id: string) {
    const list = await this.prisma.priceList.findUnique({ where: { id } });
    // PLUS no es un tipo de cliente: se da por estados Plus (Precios → Precios Plus)
    if (!list || !list.isActive || list.isSpecial)
      throw new BadRequestException('Tipo de cliente no válido');
    if (canAssignAnyList(actor)) return;

    // El tipo de cliente decide el precio: sin ser administrador solo se asignan
    // tipos minoristas, y tampoco uno que tome precios de mayorista como respaldo
    const lists = await this.prisma.priceList.findMany();
    const byId = new Map(lists.map((l) => [l.id, l]));
    if (listChain(id, byId).some((x) => byId.get(x)?.isWholesale)) {
      throw new ForbiddenException(
        `Solo un administrador puede registrar clientes ${list.name}`,
      );
    }
  }

  private async assertDocumentFree(doc?: string | null) {
    if (!doc) return;
    const exists = await this.prisma.customer.findUnique({
      where: { documentNumber: doc },
    });
    if (exists)
      throw new ConflictException(
        `Ya existe un cliente con el CI/NIT ${doc}: ${exists.name}`,
      );
  }
}
