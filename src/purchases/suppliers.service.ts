import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Role, type Supplier } from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { paginate } from '../common/dto/pagination.dto';
import { normalizeKey } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { PurchaseDebtsService } from './purchase-debts.service';
import { amount } from './purchase-math';
import {
  CreateSupplierDto,
  QuerySuppliersDto,
  UpdateSupplierDto,
} from './purchases.dto';

const FIELDS = [
  'name',
  'documentNumber',
  'phone',
  'city',
  'address',
  'contact',
  'notes',
] as const;

const searchText = (s: Pick<Supplier, (typeof FIELDS)[number]>) =>
  normalizeKey(
    [s.name, s.documentNumber, s.phone, s.city, s.contact]
      .filter(Boolean)
      .join(' '),
  );

@Injectable()
export class SuppliersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly debts: PurchaseDebtsService,
  ) {}

  async findAll(actor: AuthUser, q: QuerySuppliersDto) {
    const where: Prisma.SupplierWhereInput = {
      isActive: q.status ? q.status === 'active' : undefined,
      AND: normalizeKey(q.search ?? '')
        .split(' ')
        .filter(Boolean)
        .map((t) => ({ searchText: { contains: t } })),
    };
    const [data, total] = await Promise.all([
      this.prisma.supplier.findMany({
        where,
        omit: { searchText: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.supplier.count({ where }),
    ]);
    // Los montos son solo para el Admin
    const totals =
      actor.role === Role.ADMIN
        ? await this.debts.totals(data.map((s) => s.id))
        : null;
    return paginate(
      data.map((s) => ({
        ...s,
        ...(totals
          ? {
              purchased: amount(totals.get(s.id)?.purchased ?? 0),
              due: amount(totals.get(s.id)?.due ?? 0),
            }
          : {}),
      })),
      total,
      q,
    );
  }

  async findOne(id: string) {
    const supplier = await this.prisma.supplier.findUnique({
      where: { id },
      omit: { searchText: true },
    });
    if (!supplier) throw new NotFoundException('Proveedor no encontrado');
    return supplier;
  }

  async create(actor: AuthUser, dto: CreateSupplierDto, ctx: RequestContext) {
    await this.assertDocumentFree(dto.documentNumber);
    const data = Object.fromEntries(
      FIELDS.map((f) => [f, dto[f] ?? null]),
    ) as Pick<Supplier, (typeof FIELDS)[number]>;
    const supplier = await this.prisma.supplier.create({
      data: {
        ...data,
        searchText: searchText(data),
        createdById: actor.id,
      },
    });
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.SUPPLIER_CREATED,
      entity: 'Supplier',
      entityId: supplier.id,
      details: { target: supplier.name },
    });
    return this.findOne(supplier.id);
  }

  async update(
    actor: AuthUser,
    id: string,
    dto: UpdateSupplierDto,
    ctx: RequestContext,
  ) {
    const current = await this.findOne(id);
    if (dto.documentNumber && dto.documentNumber !== current.documentNumber)
      await this.assertDocumentFree(dto.documentNumber);
    const changed = FIELDS.filter(
      (f) => dto[f] !== undefined && (dto[f] ?? null) !== current[f],
    );
    if (!changed.length) return current;
    const pick = (o: Record<string, unknown>) =>
      Object.fromEntries(
        changed.map((f) => [f, (o[f] as string | null) ?? null]),
      );
    const after = pick({ ...dto });
    await this.prisma.supplier.update({
      where: { id },
      data: { ...after, searchText: searchText({ ...current, ...after }) },
    });
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.SUPPLIER_UPDATED,
      entity: 'Supplier',
      entityId: id,
      details: {
        target: after.name ?? current.name,
        before: pick(current),
        after,
      },
    });
    return this.findOne(id);
  }

  async setStatus(
    actor: AuthUser,
    id: string,
    isActive: boolean,
    ctx: RequestContext,
  ) {
    const current = await this.findOne(id);
    if (current.isActive === isActive) return current;
    await this.prisma.supplier.update({ where: { id }, data: { isActive } });
    await this.audit.logFor(actor, ctx, {
      action: isActive
        ? AuditAction.SUPPLIER_ACTIVATED
        : AuditAction.SUPPLIER_DEACTIVATED,
      entity: 'Supplier',
      entityId: id,
      details: { target: current.name },
    });
    return { ...current, isActive };
  }

  private async assertDocumentFree(documentNumber?: string | null) {
    if (!documentNumber) return;
    const other = await this.prisma.supplier.findUnique({
      where: { documentNumber },
      select: { name: true },
    });
    if (other)
      throw new ConflictException(
        `Ese NIT/CI ya está registrado: ${other.name}`,
      );
  }
}
