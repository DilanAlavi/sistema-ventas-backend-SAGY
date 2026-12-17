import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { normalizeKey, upperClean } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { fromCents, toCents } from './pricing';

/** Qué productos reciben precio Plus para un cliente */
export interface PlusContext {
  plusListId: string;
  /** Está en el PLUS principal: todos los productos con precio Plus */
  all: boolean;
  productIds: Set<string>;
}

const customerSelect = {
  id: true,
  name: true,
  documentNumber: true,
  phone: true,
  isActive: true,
  priceList: { select: { id: true, name: true } },
} as const;

/**
 * Precios Plus. El precio Plus vive en la lista especial PLUS (una columna en la
 * matriz de cada producto, igual en todas las zonas). Los "estados" dicen QUIÉN lo
 * recibe y EN QUÉ productos. Solo aplica a clientes mayoristas.
 */
@Injectable()
export class PlusService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async plusList() {
    return this.prisma.priceList.findFirst({
      where: { isSpecial: true, isActive: true },
      orderBy: { createdAt: 'asc' },
    });
  }

  /** Para la caja y la venta: null si el cliente no recibe precio Plus */
  async contextFor(
    customer: { id: string; priceList: { isWholesale: boolean } } | null,
  ): Promise<PlusContext | null> {
    if (!customer || !customer.priceList.isWholesale) return null;
    const [list, memberships] = await Promise.all([
      this.plusList(),
      this.prisma.plusGroupCustomer.findMany({
        where: { customerId: customer.id },
        include: {
          group: {
            select: { isMain: true, products: { select: { productId: true } } },
          },
        },
      }),
    ]);
    if (!list || memberships.length === 0) return null;
    return {
      plusListId: list.id,
      all: memberships.some((m) => m.group.isMain),
      productIds: new Set(
        memberships.flatMap((m) => m.group.products.map((p) => p.productId)),
      ),
    };
  }

  static applies(ctx: PlusContext | null, productId: string) {
    return !!ctx && (ctx.all || ctx.productIds.has(productId));
  }

  // ───────────────────────────── Pantalla ─────────────────────────────

  /** Productos con precio Plus (uno por presentación: es igual en todas las zonas) */
  private async plusProducts(plusListId: string) {
    const prices = await this.prisma.price.findMany({
      where: { priceListId: plusListId },
      include: {
        presentation: {
          select: {
            id: true,
            name: true,
            sortOrder: true,
            product: {
              select: { id: true, code: true, name: true, isActive: true },
            },
          },
        },
      },
    });
    const byProduct = new Map<
      string,
      {
        id: string;
        code: string;
        name: string;
        isActive: boolean;
        prices: {
          presentation: string;
          sortOrder: number;
          amount: string | null;
          derived: boolean;
        }[];
      }
    >();
    for (const r of prices) {
      const p = r.presentation.product;
      const g = byProduct.get(p.id) ?? { ...p, prices: [] };
      if (!g.prices.some((x) => x.presentation === r.presentation.name)) {
        g.prices.push({
          presentation: r.presentation.name,
          sortOrder: r.presentation.sortOrder,
          amount: r.amount === null ? null : fromCents(toCents(r.amount)),
          derived: r.mode === 'DERIVED',
        });
      }
      byProduct.set(p.id, g);
    }
    return [...byProduct.values()]
      .map((g) => ({
        ...g,
        prices: g.prices.sort((a, b) => a.sortOrder - b.sortOrder),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async overview() {
    const list = await this.plusList();
    const [products, groups] = await Promise.all([
      list ? this.plusProducts(list.id) : Promise.resolve([]),
      this.prisma.plusGroup.findMany({
        orderBy: [{ isMain: 'desc' }, { name: 'asc' }],
        include: {
          customers: {
            include: { customer: { select: customerSelect } },
            orderBy: { customer: { name: 'asc' } },
          },
          products: {
            include: {
              product: { select: { id: true, code: true, name: true } },
            },
            orderBy: { product: { name: 'asc' } },
          },
        },
      }),
    ]);
    const plusIds = new Set(products.map((p) => p.id));
    return {
      plusListId: list?.id ?? null,
      products,
      groups: groups.map((g) => ({
        id: g.id,
        name: g.name,
        isMain: g.isMain,
        customers: g.customers.map((c) => c.customer),
        // Un producto al que le quitaron el precio Plus ya no cuenta
        products: g.isMain
          ? []
          : g.products.map((p) => p.product).filter((p) => plusIds.has(p.id)),
      })),
    };
  }

  // ───────────────────────────── Estados ─────────────────────────────

  async createGroup(actor: AuthUser, name: string, ctx: RequestContext) {
    const clean = upperClean(name);
    if (!clean) throw new BadRequestException('El nombre es obligatorio');
    await this.assertNameFree(clean);
    const group = await this.prisma.plusGroup.create({
      data: { name: clean, normalizedName: normalizeKey(clean) },
    });
    await this.log(actor, ctx, AuditAction.PLUS_GROUP_CREATED, group.id, {
      target: clean,
    });
    return group;
  }

  async renameGroup(
    actor: AuthUser,
    id: string,
    name: string,
    ctx: RequestContext,
  ) {
    const group = await this.group(id);
    const clean = upperClean(name);
    if (!clean) throw new BadRequestException('El nombre es obligatorio');
    if (normalizeKey(clean) !== group.normalizedName)
      await this.assertNameFree(clean);
    await this.prisma.plusGroup.update({
      where: { id },
      data: { name: clean, normalizedName: normalizeKey(clean) },
    });
    await this.log(actor, ctx, AuditAction.PLUS_GROUP_UPDATED, id, {
      target: clean,
      before: group.name,
    });
  }

  async deleteGroup(actor: AuthUser, id: string, ctx: RequestContext) {
    const group = await this.group(id);
    if (group.isMain)
      throw new BadRequestException('El PLUS principal no se puede eliminar');
    await this.prisma.plusGroup.delete({ where: { id } });
    await this.log(actor, ctx, AuditAction.PLUS_GROUP_DELETED, id, {
      target: group.name,
    });
  }

  async addCustomer(
    actor: AuthUser,
    id: string,
    customerId: string,
    ctx: RequestContext,
  ) {
    const group = await this.group(id);
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      include: { priceList: true },
    });
    if (!customer || !customer.isActive)
      throw new NotFoundException('Cliente no encontrado');
    if (!customer.priceList.isWholesale)
      throw new BadRequestException(
        `${customer.name} es ${customer.priceList.name}: el precio Plus es solo para clientes mayoristas`,
      );
    await this.prisma.plusGroupCustomer.upsert({
      where: { groupId_customerId: { groupId: id, customerId } },
      create: { groupId: id, customerId },
      update: {},
    });
    await this.log(actor, ctx, AuditAction.PLUS_GROUP_UPDATED, id, {
      target: group.name,
      addedCustomer: customer.name,
    });
  }

  async removeCustomer(
    actor: AuthUser,
    id: string,
    customerId: string,
    ctx: RequestContext,
  ) {
    const group = await this.group(id);
    const res = await this.prisma.plusGroupCustomer.deleteMany({
      where: { groupId: id, customerId },
    });
    if (res.count)
      await this.log(actor, ctx, AuditAction.PLUS_GROUP_UPDATED, id, {
        target: group.name,
        removedCustomer: customerId,
      });
  }

  async addProduct(
    actor: AuthUser,
    id: string,
    productId: string,
    ctx: RequestContext,
  ) {
    const group = await this.group(id);
    if (group.isMain)
      throw new BadRequestException(
        'El PLUS principal ya incluye todos los productos con precio Plus',
      );
    const list = await this.plusList();
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');
    const hasPlus =
      !!list &&
      (await this.prisma.price.count({
        where: { priceListId: list.id, presentation: { productId } },
      })) > 0;
    if (!hasPlus)
      throw new BadRequestException(
        `${product.code} no tiene precio Plus: ponlo primero en su matriz de precios`,
      );
    await this.prisma.plusGroupProduct.upsert({
      where: { groupId_productId: { groupId: id, productId } },
      create: { groupId: id, productId },
      update: {},
    });
    await this.log(actor, ctx, AuditAction.PLUS_GROUP_UPDATED, id, {
      target: group.name,
      addedProduct: product.code,
    });
  }

  async removeProduct(
    actor: AuthUser,
    id: string,
    productId: string,
    ctx: RequestContext,
  ) {
    const group = await this.group(id);
    const res = await this.prisma.plusGroupProduct.deleteMany({
      where: { groupId: id, productId },
    });
    if (res.count)
      await this.log(actor, ctx, AuditAction.PLUS_GROUP_UPDATED, id, {
        target: group.name,
        removedProduct: productId,
      });
  }

  /** Quitar un producto del Plus: borra su precio Plus y lo saca de todos los estados */
  async removePlusPrice(
    actor: AuthUser,
    productId: string,
    ctx: RequestContext,
  ) {
    const list = await this.plusList();
    if (!list) return;
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');
    const prices = await this.prisma.price.findMany({
      where: { priceListId: list.id, presentation: { productId } },
      include: { presentation: true, zone: true },
    });
    await this.prisma.$transaction([
      this.prisma.price.deleteMany({
        where: { id: { in: prices.map((p) => p.id) } },
      }),
      this.prisma.plusGroupProduct.deleteMany({ where: { productId } }),
      ...(prices.length
        ? [
            this.prisma.priceHistory.createMany({
              data: prices.map((p) => ({
                productId,
                presentation: p.presentation.name,
                zone: p.zone.name,
                priceList: list.name,
                field: 'PRECIO',
                oldValue:
                  p.amount === null
                    ? 'CALCULADO'
                    : String(fromCents(toCents(p.amount))),
                newValue: null,
                userId: actor.id,
              })),
            }),
          ]
        : []),
    ]);
    await this.log(actor, ctx, AuditAction.PLUS_PRODUCT_REMOVED, productId, {
      target: `${product.code} ${product.name}`,
    });
  }

  // ───────────────────────────── Ayudas ─────────────────────────────

  private async group(id: string) {
    const group = await this.prisma.plusGroup.findUnique({ where: { id } });
    if (!group) throw new NotFoundException('Estado Plus no encontrado');
    return group;
  }

  private async assertNameFree(name: string) {
    const exists = await this.prisma.plusGroup.findUnique({
      where: { normalizedName: normalizeKey(name) },
    });
    if (exists)
      throw new ConflictException(`Ya existe un estado llamado ${name}`);
  }

  private log(
    actor: AuthUser,
    ctx: RequestContext,
    action: (typeof AuditAction)[keyof typeof AuditAction],
    entityId: string,
    details: Record<string, string>,
  ) {
    return this.audit.logFor(actor, ctx, {
      action,
      entity: 'PlusGroup',
      entityId,
      details,
    });
  }
}
