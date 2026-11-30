import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  LocationType,
  MovementType,
  Prisma,
  Role,
  TransferStatus,
} from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { paginate } from '../common/dto/pagination.dto';
import { normalizeKey } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import {
  CancelTransferDto,
  CreateEntryDto,
  CreateTransferDto,
  PickerQueryDto,
  QueryTransfersDto,
  ReceiveTransferDto,
  RejectTransferDto,
  StockLineDto,
} from './dto/transfer.dto';
import { minToBase } from './stock-math';
import { TX_OPTIONS, addStock, removeStock } from './stock-ledger';

const locationSelect = {
  id: true,
  code: true,
  name: true,
  type: true,
} as const;
const userSelect = {
  id: true,
  username: true,
  firstName: true,
  lastName: true,
} as const;
const productSelect = {
  id: true,
  code: true,
  name: true,
  barcode: true,
  baseUnit: true,
  unitsPerPackage: true,
  packagesPerBox: true,
  unitsPerBox: true,
  isActive: true,
} as const;

export const transferNumber = (n: number) =>
  `ENV-${String(n).padStart(6, '0')}`;

type Line = {
  productId: string;
  quantity: number;
  unit: StockLineDto['unit'];
  base: number;
};

/**
 * Añadir stock (varios productos) y envíos entre sedes.
 * Todo cambio de stock pasa por aquí con su movimiento en el kardex.
 */
@Injectable()
export class TransfersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  // ───────────────────────────── Permisos ─────────────────────────────

  /** Actuar en nombre de una sede (enviar desde ella o recibir en ella) */
  private canActFor(actor: AuthUser, locationId: string) {
    return actor.role === Role.ADMIN || actor.locationId === locationId;
  }

  /** Desde dónde puede enviar: su sede (o cualquiera si es Admin).
   *  El Admin Sucursal además puede traer de un almacén hacia su sucursal. */
  private canSendFrom(
    actor: AuthUser,
    origin: { id: string; type: LocationType },
    destinationId?: string,
  ) {
    if (this.canActFor(actor, origin.id)) return true;
    return (
      actor.role === Role.BRANCH_ADMIN &&
      origin.type === LocationType.WAREHOUSE &&
      (destinationId === undefined || destinationId === actor.locationId)
    );
  }

  private async activeLocation(id: string, label: string) {
    const location = await this.prisma.location.findUnique({ where: { id } });
    if (!location || !location.isActive) {
      throw new BadRequestException(
        `La sede de ${label} no existe o está desactivada`,
      );
    }
    return location;
  }

  /** Valida productos, convierte a unidad base y junta repetidos */
  private async resolveLines(items: StockLineDto[]) {
    const ids = [...new Set(items.map((i) => i.productId))];
    const products = await this.prisma.product.findMany({
      where: { id: { in: ids } },
      select: productSelect,
    });
    const byId = new Map(products.map((p) => [p.id, p]));
    const merged = new Map<string, Line>();
    for (const item of items) {
      const product = byId.get(item.productId);
      if (!product)
        throw new BadRequestException('Uno de los productos no existe');
      if (!product.isActive) {
        throw new BadRequestException(`${product.code} está desactivado`);
      }
      const base = minToBase(item.quantity, item.unit, product);
      if (!base.ok)
        throw new BadRequestException(`${product.code}: ${base.error}`);
      const prev = merged.get(product.id);
      merged.set(
        product.id,
        prev
          ? {
              ...prev,
              quantity: prev.base + base.value,
              unit: 'PIEZA',
              base: prev.base + base.value,
            }
          : {
              productId: product.id,
              quantity: item.quantity,
              unit: item.unit,
              base: base.value,
            },
      );
    }
    return { lines: [...merged.values()], products: byId };
  }

  // ───────────────────────────── Añadir stock ─────────────────────────────

  async addEntries(actor: AuthUser, dto: CreateEntryDto, ctx: RequestContext) {
    const location = await this.activeLocation(dto.locationId, 'destino');
    const canManage =
      actor.role === Role.ADMIN ||
      (actor.role === Role.BRANCH_ADMIN &&
        location.id === actor.locationId &&
        location.type !== LocationType.WAREHOUSE);
    if (!canManage) {
      throw new ForbiddenException(
        'No tienes permiso para añadir stock en esta sede',
      );
    }
    const { lines, products } = await this.resolveLines(dto.items);
    const note = dto.note ?? null;

    const results = await this.prisma.$transaction(async (tx) => {
      const movements: Prisma.StockMovementCreateManyInput[] = [];
      const out: {
        code: string;
        name: string;
        added: number;
        balance: number;
      }[] = [];
      for (const line of lines) {
        const balance = await addStock(
          tx,
          line.productId,
          location.id,
          line.base,
        );
        const p = products.get(line.productId)!;
        movements.push({
          productId: line.productId,
          locationId: location.id,
          type: MovementType.ENTRY,
          quantity: line.base,
          balanceAfter: balance,
          boxes: line.unit === 'CAJA' ? line.quantity : 0,
          packages: line.unit === 'PAQUETE' ? line.quantity : 0,
          pieces: line.unit === 'PIEZA' ? line.quantity : 0,
          note,
          userId: actor.id,
        });
        out.push({ code: p.code, name: p.name, added: line.base, balance });
      }
      await tx.stockMovement.createMany({ data: movements });
      return out;
    }, TX_OPTIONS);

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.STOCK_ENTRY,
      entity: 'Inventory',
      details: {
        target: `${results.length} producto(s)`,
        location: location.name,
        items: results.map((r) => `${r.code} +${r.added}`),
        note,
      },
    });
    return {
      location: { id: location.id, name: location.name },
      items: results,
    };
  }

  // ───────────────────────────── Buscador de productos ─────────────────────────────

  /** Productos con su stock en una sede (para armar ingresos y envíos) */
  async picker(actor: AuthUser, q: PickerQueryDto) {
    const location = await this.activeLocation(q.locationId, 'consulta');
    if (!this.canSendFrom(actor, location)) {
      throw new ForbiddenException('No puedes ver el stock de esa sede');
    }
    const where: Prisma.ProductWhereInput = { isActive: true };
    if (q.search) {
      const terms = normalizeKey(q.search).split(' ').filter(Boolean);
      where.AND = terms.map((term) => ({
        OR: [
          { searchText: { contains: term } },
          { brand: { normalizedName: { contains: term } } },
        ],
      }));
    }
    const products = await this.prisma.product.findMany({
      where,
      select: {
        ...productSelect,
        brand: { select: { name: true } },
        stockLevels: {
          where: { locationId: location.id },
          select: { quantity: true },
        },
      },
      orderBy: { code: 'asc' },
      take: 12,
    });
    return products.map(({ stockLevels, ...p }) => ({
      ...p,
      available: stockLevels[0]?.quantity ?? 0,
    }));
  }

  // ───────────────────────────── Envíos ─────────────────────────────

  async create(actor: AuthUser, dto: CreateTransferDto, ctx: RequestContext) {
    if (dto.originId === dto.destinationId) {
      throw new BadRequestException(
        'El origen y el destino deben ser sedes distintas',
      );
    }
    const [origin, destination] = await Promise.all([
      this.activeLocation(dto.originId, 'origen'),
      this.activeLocation(dto.destinationId, 'destino'),
    ]);
    if (!this.canSendFrom(actor, origin, destination.id)) {
      throw new ForbiddenException(
        actor.role === Role.BRANCH_ADMIN
          ? 'Solo puedes enviar desde tu sede o traer de un almacén hacia tu sede'
          : 'Solo puedes enviar desde tu sede',
      );
    }
    const { lines, products } = await this.resolveLines(dto.items);
    const note = dto.note ?? null;

    const transfer = await this.prisma.$transaction(async (tx) => {
      const created = await tx.transfer.create({
        data: {
          originId: origin.id,
          destinationId: destination.id,
          note,
          createdById: actor.id,
          items: {
            create: lines.map((l) => ({
              productId: l.productId,
              quantity: l.base,
              unitQty: l.quantity,
              unit: l.unit,
            })),
          },
        },
      });
      const movements: Prisma.StockMovementCreateManyInput[] = [];
      for (const line of lines) {
        const p = products.get(line.productId)!;
        // Se descuenta del origen al enviar (la mercadería ya salió)
        const balance = await removeStock(
          tx,
          line.productId,
          origin.id,
          line.base,
          `${p.code} en ${origin.name}`,
        );
        movements.push({
          productId: line.productId,
          locationId: origin.id,
          type: MovementType.TRANSFER_OUT,
          quantity: -line.base,
          balanceAfter: balance,
          boxes: line.unit === 'CAJA' ? line.quantity : 0,
          packages: line.unit === 'PAQUETE' ? line.quantity : 0,
          pieces: line.unit === 'PIEZA' ? line.quantity : 0,
          reason: `ENVÍO ${transferNumber(created.number)} A ${destination.name.toUpperCase()}`,
          note,
          userId: actor.id,
          transferId: created.id,
        });
      }
      await tx.stockMovement.createMany({ data: movements });
      return created;
    }, TX_OPTIONS);

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.TRANSFER_SENT,
      entity: 'Transfer',
      entityId: transfer.id,
      details: {
        target: transferNumber(transfer.number),
        origin: origin.name,
        destination: destination.name,
        items: lines.length,
      },
    });
    return this.findOne(actor, transfer.id);
  }

  async findAll(actor: AuthUser, q: QueryTransfersDto) {
    const isAdmin = actor.role === Role.ADMIN;
    const scope = isAdmin ? q.locationId : actor.locationId;
    const where: Prisma.TransferWhereInput = {
      status: q.status,
      createdAt:
        q.from || q.to
          ? {
              gte: q.from ? new Date(q.from) : undefined,
              lte: q.to ? new Date(q.to) : undefined,
            }
          : undefined,
    };
    if (q.box === 'incoming') {
      where.destinationId = scope ?? undefined;
    } else if (q.box === 'outgoing') {
      where.originId = scope ?? undefined;
    } else if (scope) {
      where.OR = [{ originId: scope }, { destinationId: scope }];
    }
    if (q.search) {
      const num = Number(q.search.replace(/\D/g, ''));
      const term = normalizeKey(q.search);
      where.AND = [
        {
          OR: [
            ...(num ? [{ number: num }] : []),
            {
              items: { some: { product: { searchText: { contains: term } } } },
            },
          ],
        },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.transfer.findMany({
        where,
        include: {
          origin: { select: locationSelect },
          destination: { select: locationSelect },
          createdBy: { select: userSelect },
          closedBy: { select: userSelect },
          items: {
            select: {
              quantity: true,
              receivedQuantity: true,
              product: { select: { code: true, name: true } },
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }],
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.transfer.count({ where }),
    ]);
    return paginate(
      data.map((t) => ({ ...t, ...this.actions(actor, t) })),
      total,
      q,
    );
  }

  async findOne(actor: AuthUser, id: string) {
    const transfer = await this.prisma.transfer.findUnique({
      where: { id },
      include: {
        origin: { select: locationSelect },
        destination: { select: locationSelect },
        createdBy: { select: userSelect },
        closedBy: { select: userSelect },
        items: {
          include: { product: { select: productSelect } },
          orderBy: { product: { code: 'asc' } },
        },
      },
    });
    if (!transfer) throw new NotFoundException('Envío no encontrado');
    if (
      actor.role !== Role.ADMIN &&
      transfer.originId !== actor.locationId &&
      transfer.destinationId !== actor.locationId
    ) {
      throw new NotFoundException('Envío no encontrado');
    }
    return { ...transfer, ...this.actions(actor, transfer) };
  }

  /** Qué puede hacer el usuario con este envío */
  private actions(
    actor: AuthUser,
    t: {
      status: TransferStatus;
      originId: string;
      destinationId: string;
      createdById: string;
    },
  ) {
    const open = t.status === TransferStatus.IN_TRANSIT;
    return {
      canReceive: open && this.canActFor(actor, t.destinationId),
      canCancel:
        open &&
        (this.canActFor(actor, t.originId) || t.createdById === actor.id),
    };
  }

  /** Marca el envío como cerrado solo si sigue "en camino" (una sola confirmación) */
  private async close(
    tx: Prisma.TransactionClient,
    id: string,
    status: TransferStatus,
    actor: AuthUser,
    note: string | null,
    hasDifferences = false,
  ) {
    const result = await tx.transfer.updateMany({
      where: { id, status: TransferStatus.IN_TRANSIT },
      data: {
        status,
        closedById: actor.id,
        closedAt: new Date(),
        closeNote: note,
        hasDifferences,
      },
    });
    if (result.count === 0) {
      throw new ConflictException(
        'Este envío ya fue recibido, rechazado o cancelado',
      );
    }
  }

  async receive(
    actor: AuthUser,
    id: string,
    dto: ReceiveTransferDto,
    ctx: RequestContext,
  ) {
    const transfer = await this.findOne(actor, id);
    if (!transfer.canReceive) {
      throw new ForbiddenException(
        transfer.status === TransferStatus.IN_TRANSIT
          ? 'Solo la sede de destino puede recibir este envío'
          : 'Este envío ya fue cerrado',
      );
    }
    const received = new Map(
      dto.items.map((i) => [i.itemId, i.receivedQuantity]),
    );
    for (const item of transfer.items) {
      const qty = received.get(item.id);
      if (qty === undefined) {
        throw new BadRequestException(
          `Falta indicar cuánto llegó de ${item.product.code}`,
        );
      }
      if (qty > item.quantity) {
        throw new BadRequestException(
          `${item.product.code}: no puede llegar más de lo enviado (${item.quantity})`,
        );
      }
    }
    const hasDifferences = transfer.items.some(
      (i) => received.get(i.id)! < i.quantity,
    );
    const ref = transferNumber(transfer.number);
    const note = dto.note ?? null;

    await this.prisma.$transaction(async (tx) => {
      await this.close(
        tx,
        id,
        TransferStatus.RECEIVED,
        actor,
        note,
        hasDifferences,
      );
      const movements: Prisma.StockMovementCreateManyInput[] = [];
      for (const item of transfer.items) {
        const qty = received.get(item.id)!;
        await tx.transferItem.update({
          where: { id: item.id },
          data: { receivedQuantity: qty },
        });
        if (qty === 0) continue;
        const balance = await addStock(
          tx,
          item.productId,
          transfer.destinationId,
          qty,
        );
        movements.push({
          productId: item.productId,
          locationId: transfer.destinationId,
          type: MovementType.TRANSFER_IN,
          quantity: qty,
          balanceAfter: balance,
          pieces: qty,
          reason: `ENVÍO ${ref} DE ${transfer.origin.name.toUpperCase()}`,
          note:
            qty < item.quantity
              ? `FALTANTE: ${item.quantity - qty} DE ${item.quantity}${note ? ` · ${note}` : ''}`
              : note,
          userId: actor.id,
          transferId: transfer.id,
        });
      }
      if (movements.length)
        await tx.stockMovement.createMany({ data: movements });
    }, TX_OPTIONS);

    await this.audit.logFor(actor, ctx, {
      action: AuditAction.TRANSFER_RECEIVED,
      entity: 'Transfer',
      entityId: transfer.id,
      details: {
        target: ref,
        origin: transfer.origin.name,
        destination: transfer.destination.name,
        hasDifferences,
        missing: transfer.items
          .filter((i) => received.get(i.id)! < i.quantity)
          .map(
            (i) =>
              `${i.product.code}: llegó ${received.get(i.id)} de ${i.quantity}`,
          ),
      },
    });
    return this.findOne(actor, id);
  }

  async reject(
    actor: AuthUser,
    id: string,
    dto: RejectTransferDto,
    ctx: RequestContext,
  ) {
    const transfer = await this.findOne(actor, id);
    if (!transfer.canReceive) {
      throw new ForbiddenException(
        'Solo la sede de destino puede rechazar este envío',
      );
    }
    await this.returnToOrigin(
      actor,
      transfer,
      TransferStatus.REJECTED,
      dto.note,
    );
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.TRANSFER_REJECTED,
      entity: 'Transfer',
      entityId: transfer.id,
      details: { target: transferNumber(transfer.number), reason: dto.note },
    });
    return this.findOne(actor, id);
  }

  async cancel(
    actor: AuthUser,
    id: string,
    dto: CancelTransferDto,
    ctx: RequestContext,
  ) {
    const transfer = await this.findOne(actor, id);
    if (!transfer.canCancel) {
      throw new ForbiddenException(
        'Solo la sede de origen puede cancelar este envío',
      );
    }
    await this.returnToOrigin(
      actor,
      transfer,
      TransferStatus.CANCELLED,
      dto.note ?? null,
    );
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.TRANSFER_CANCELLED,
      entity: 'Transfer',
      entityId: transfer.id,
      details: {
        target: transferNumber(transfer.number),
        reason: dto.note ?? null,
      },
    });
    return this.findOne(actor, id);
  }

  /** Rechazo o cancelación: todo vuelve al stock del origen */
  private async returnToOrigin(
    actor: AuthUser,
    transfer: Awaited<ReturnType<TransfersService['findOne']>>,
    status: TransferStatus,
    note: string | null,
  ) {
    const ref = transferNumber(transfer.number);
    const why = status === TransferStatus.REJECTED ? 'RECHAZADO' : 'CANCELADO';
    await this.prisma.$transaction(async (tx) => {
      await this.close(tx, transfer.id, status, actor, note);
      const movements: Prisma.StockMovementCreateManyInput[] = [];
      for (const item of transfer.items) {
        const balance = await addStock(
          tx,
          item.productId,
          transfer.originId,
          item.quantity,
        );
        movements.push({
          productId: item.productId,
          locationId: transfer.originId,
          type: MovementType.TRANSFER_RETURN,
          quantity: item.quantity,
          balanceAfter: balance,
          pieces: item.quantity,
          reason: `ENVÍO ${ref} ${why}`,
          note,
          userId: actor.id,
          transferId: transfer.id,
        });
      }
      await tx.stockMovement.createMany({ data: movements });
    }, TX_OPTIONS);
  }

  allLocations() {
    return this.prisma.location.findMany({
      where: { isActive: true },
      select: locationSelect,
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
    });
  }

  /** Envíos que esperan confirmación en las sedes del usuario (campanita) */
  incomingCount(actor: AuthUser) {
    return this.prisma.transfer.count({
      where: {
        status: TransferStatus.IN_TRANSIT,
        ...(actor.role === Role.ADMIN
          ? {}
          : { destinationId: actor.locationId }),
      },
    });
  }
}
