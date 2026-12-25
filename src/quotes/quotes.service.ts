import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, QuoteStatus, Role, SaleStatus } from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { addDays, boliviaToday } from '../common/dates';
import { paginate } from '../common/dto/pagination.dto';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { resolveSellingLocation } from '../locations/selling-location';
import { PrismaService } from '../prisma/prisma.service';
import { customerInclude } from '../sales/customers.service';
import { quoteNumber } from '../sales/numbers';
import {
  SalePricingService,
  catalogInclude,
} from '../sales/sale-pricing.service';
import { GENERIC_CUSTOMER } from '../sales/sales.service';
import { quoteState } from './quote-math';
import { CancelQuoteDto, CreateQuoteDto, QueryQuotesDto } from './quotes.dto';

export const DEFAULT_VALID_DAYS = 7;

const userSelect = {
  id: true,
  username: true,
  firstName: true,
  lastName: true,
} as const;

const listInclude = {
  location: { select: { id: true, name: true } },
  user: { select: userSelect },
  // La venta que salió de la cotización (las anuladas no cuentan)
  sales: {
    where: { status: SaleStatus.COMPLETED },
    select: { id: true, number: true, createdAt: true },
  },
} satisfies Prisma.QuoteInclude;

@Injectable()
export class QuotesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly pricing: SalePricingService,
  ) {}

  /** No necesita caja abierta: no mueve efectivo ni stock */
  async create(actor: AuthUser, dto: CreateQuoteDto, ctx: RequestContext) {
    const location = await resolveSellingLocation(
      this.prisma,
      actor,
      dto.locationId,
    );
    const { customer, list, lines, totalCents } = await this.pricing.price(
      location.priceZone,
      dto.customerId,
      dto.items,
    );
    const validUntil = addDays(
      boliviaToday(),
      dto.validDays ?? DEFAULT_VALID_DAYS,
    );
    const quote = await this.prisma.quote.create({
      data: {
        locationId: location.id,
        zoneName: location.priceZone.name,
        customerId: customer?.id ?? null,
        customerName: customer?.name ?? dto.customerName ?? GENERIC_CUSTOMER,
        customerDocument: customer?.documentNumber ?? null,
        phone: dto.phone === undefined ? (customer?.phone ?? null) : dto.phone,
        priceListName: list.name,
        userId: actor.id,
        validUntil: new Date(validUntil),
        total: totalCents / 100,
        note: dto.note ?? null,
        items: { create: lines },
      },
    });
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.QUOTE_CREATED,
      entity: 'Quote',
      entityId: quote.id,
      details: {
        target: quoteNumber(quote.number),
        customer: quote.customerName,
        total: (totalCents / 100).toFixed(2),
        items: lines.length,
        validUntil,
      },
    });
    return this.findOne(actor, quote.id);
  }

  /** Todos ven las de su sede: al cliente que vuelve lo atiende cualquiera */
  async findOne(actor: AuthUser, id: string) {
    const quote = await this.prisma.quote.findUnique({
      where: { id },
      include: {
        ...listInclude,
        cancelledBy: { select: userSelect },
        items: { orderBy: { productCode: 'asc' } },
      },
    });
    if (
      !quote ||
      (actor.role !== Role.ADMIN && quote.locationId !== actor.locationId)
    )
      throw new NotFoundException('Cotización no encontrada');
    const { sales, ...rest } = quote;
    const open = quote.status === QuoteStatus.VALID;
    return {
      ...rest,
      state: quoteState(quote),
      sale: sales[0] ?? null,
      canConvert: open,
      canCancel:
        open && (actor.role !== Role.SELLER || quote.userId === actor.id),
    };
  }

  async findAll(actor: AuthUser, q: QueryQuotesDto) {
    const locationId =
      actor.role === Role.ADMIN ? q.locationId : actor.locationId;
    const today = new Date(boliviaToday());
    const where: Prisma.QuoteWhereInput = {
      locationId,
      userId: q.userId,
      status: q.status === 'EXPIRED' ? QuoteStatus.VALID : q.status,
      validUntil:
        q.status === 'EXPIRED'
          ? { lt: today }
          : q.status === 'VALID'
            ? { gte: today }
            : undefined,
      createdAt: {
        gte: q.from ? new Date(`${q.from}T00:00:00-04:00`) : undefined,
        lte: q.to ? new Date(`${q.to}T23:59:59.999-04:00`) : undefined,
      },
    };
    if (q.search) {
      const text = q.search.toUpperCase();
      const number = /^(?:COT-?)?0*(\d{1,9})$/.exec(text)?.[1];
      where.OR = [
        ...(number ? [{ number: Number(number) }] : []),
        { customerName: { contains: text } },
        { customerDocument: { contains: text } },
        { phone: { contains: text } },
      ];
    }
    const [rows, total, sellers] = await Promise.all([
      this.prisma.quote.findMany({
        where,
        include: { ...listInclude, _count: { select: { items: true } } },
        orderBy: { number: 'desc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.quote.count({ where }),
      // Para el filtro: quienes hicieron cotizaciones
      this.prisma.user.findMany({
        where: { quotesCreated: { some: { locationId } } },
        select: userSelect,
        orderBy: { firstName: 'asc' },
      }),
    ]);
    const data = rows.map(({ sales, ...quote }) => ({
      ...quote,
      state: quoteState(quote),
      sale: sales[0] ?? null,
    }));
    return { ...paginate(data, total, q), sellers };
  }

  /** Lo que la caja necesita para convertirla o copiarla: productos con sus precios de hoy */
  async cart(actor: AuthUser, id: string) {
    const quote = await this.findOne(actor, id);
    const location = await resolveSellingLocation(
      this.prisma,
      actor,
      quote.locationId,
    );
    const [lists, products, customer] = await Promise.all([
      this.pricing.allLists(),
      this.prisma.product.findMany({
        where: {
          id: { in: quote.items.map((i) => i.productId) },
          isActive: true,
        },
        include: catalogInclude(location.priceZone.id),
      }),
      quote.customerId
        ? this.prisma.customer.findFirst({
            where: { id: quote.customerId, isActive: true },
            include: customerInclude,
          })
        : null,
    ]);
    return {
      quote,
      customer,
      products: this.pricing.catalogItems(products, lists),
    };
  }

  async cancel(
    actor: AuthUser,
    id: string,
    dto: CancelQuoteDto,
    ctx: RequestContext,
  ) {
    const quote = await this.findOne(actor, id);
    if (quote.status === QuoteStatus.CONVERTED)
      throw new ConflictException(
        'Ya se convirtió en venta: anula primero la venta',
      );
    if (quote.status === QuoteStatus.CANCELLED)
      throw new ConflictException('La cotización ya está anulada');
    if (!quote.canCancel)
      throw new ForbiddenException(
        'Solo quien la hizo o un administrador puede anularla',
      );
    const { count } = await this.prisma.quote.updateMany({
      where: { id, status: QuoteStatus.VALID },
      data: {
        status: QuoteStatus.CANCELLED,
        cancelledById: actor.id,
        cancelledAt: new Date(),
        cancelReason: dto.reason,
      },
    });
    if (!count)
      throw new ConflictException('La cotización ya se convirtió o se anuló');
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.QUOTE_CANCELLED,
      entity: 'Quote',
      entityId: id,
      details: {
        target: quoteNumber(quote.number),
        customer: quote.customerName,
        total: quote.total.toFixed(2),
        reason: dto.reason,
      },
    });
    return this.findOne(actor, id);
  }
}
