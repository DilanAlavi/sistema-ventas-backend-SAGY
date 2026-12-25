import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { fromCents, presentationUnits, toCents } from '../prices/pricing';
import { PlusService } from '../prices/plus.service';
import { PricesService } from '../prices/prices.service';
import { PrismaService } from '../prisma/prisma.service';
import { lineKey, type MixItem } from '../quotes/quote-math';

/** Lo que la caja necesita de un producto en una zona */
export const catalogInclude = (zoneId: string) =>
  ({
    brand: { select: { name: true } },
    presentations: {
      where: { isActive: true },
      orderBy: { sortOrder: 'asc' },
      include: {
        prices: { where: { zoneId } },
        tiers: { where: { zoneId }, orderBy: { minUnits: 'asc' } },
      },
    },
  }) satisfies Prisma.ProductInclude;

type CatalogProduct = Prisma.ProductGetPayload<{
  include: ReturnType<typeof catalogInclude>;
}>;

interface PricedLine {
  productId: string;
  productCode: string;
  productName: string;
  presentationId: string;
  presentationName: string;
  units: number;
  quantity: number;
  unitPrice: number;
  subtotal: number;
}

/** Cálculo de precios único para ventas y cotizaciones: las dos dan siempre lo mismo */
@Injectable()
export class SalePricingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly prices: PricesService,
    private readonly plus: PlusService,
  ) {}

  /** Tipo de cliente por defecto (CLIENTE GENERAL): el primer minorista activo, ej. MENOR 1 */
  async defaultList() {
    const list = await this.prisma.priceList.findFirst({
      where: { isActive: true, isWholesale: false, isSpecial: false },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    if (!list)
      throw new BadRequestException('No hay tipos de cliente configurados');
    return list;
  }

  allLists() {
    return this.prisma.priceList.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
  }

  /** Productos como los usa la caja, con precios de TODOS los tipos de cliente */
  catalogItems(
    products: CatalogProduct[],
    lists: Awaited<ReturnType<SalePricingService['allLists']>>,
  ) {
    const activeLists = lists.filter((l) => l.isActive);
    return products.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      barcode: p.barcode,
      brand: p.brand,
      baseUnit: p.baseUnit,
      saleMultiple: p.saleMultiple,
      wholesaleClosedOnly: p.wholesaleClosedOnly,
      /** Unidades mínimas de un empaque cerrado (para la regla de mayoristas) */
      minClosedUnits: p.unitsPerPackage ?? p.unitsPerBox ?? null,
      presentations: this.prices
        .effectiveTable(
          p,
          p.presentations,
          p.presentations.flatMap((x) => x.prices),
          lists,
          false,
        )
        .map((x) => ({
          ...x,
          prices: Object.fromEntries(
            activeLists.map((l) => [l.id, x.prices[l.id] ?? null]),
          ),
          /** Precio por cantidad de cada tipo de cliente (con su respaldo) */
          tiers: Object.fromEntries(
            activeLists.map((l) => [
              l.id,
              this.tiersFor(
                p.presentations.find((pp) => pp.id === x.id),
                l.id,
                lists,
              ).map((t) => ({
                minUnits: t.minUnits,
                amount: fromCents(toCents(t.amount)),
              })),
            ]),
          ),
        })),
    }));
  }

  /**
   * Precios por cantidad que aplican a un tipo de cliente: los de la lista que da
   * el precio normal (la propia o su respaldo, ej. MENOR 2 → MENOR 1).
   * Ordenados de menor a mayor cantidad.
   */
  private tiersFor<
    T extends { priceListId: string; minUnits: number; amount: Prisma.Decimal },
  >(
    pres: { prices: { priceListId: string }[]; tiers: T[] } | undefined,
    listId: string,
    lists: { id: string; fallbackListId: string | null }[],
  ): T[] {
    if (!pres) return [];
    const byId = new Map(lists.map((l) => [l.id, l]));
    const seen = new Set<string>();
    let cur = byId.get(listId);
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (pres.prices.some((p) => p.priceListId === cur!.id)) {
        const id = cur.id;
        return pres.tiers
          .filter((t) => t.priceListId === id)
          .sort((a, b) => a.minUnits - b.minUnits);
      }
      cur = cur.fallbackListId ? byId.get(cur.fallbackListId) : undefined;
    }
    return [];
  }

  /**
   * Valida el cliente y los productos y calcula cada línea: tipo de cliente, Plus,
   * precio por cantidad, venta de N en N y mayoristas solo por cerrado.
   * `kept`: precios de una cotización que se respetan (centavos por línea).
   */
  async price(
    zone: { id: string; name: string },
    customerId: string | null | undefined,
    items: MixItem[],
    kept: Map<string, number> = new Map(),
  ) {
    const customer = customerId
      ? await this.prisma.customer.findUnique({
          where: { id: customerId },
          include: { priceList: true },
        })
      : null;
    if (customerId && (!customer || !customer.isActive)) {
      throw new BadRequestException('El cliente no existe o está desactivado');
    }
    const list = customer ? customer.priceList : await this.defaultList();
    const plus = await this.plus.contextFor(customer);
    if (!list.isActive)
      throw new BadRequestException(
        `El tipo de cliente ${list.name} está desactivado`,
      );

    const zoneId = zone.id;
    const productIds = [...new Set(items.map((i) => i.productId))];
    const [lists, products] = await Promise.all([
      this.allLists(),
      this.prisma.product.findMany({
        where: { id: { in: productIds } },
        include: {
          presentations: {
            include: {
              prices: { where: { zoneId } },
              tiers: { where: { zoneId } },
            },
          },
        },
      }),
    ]);
    const productMap = new Map(products.map((p) => [p.id, p]));
    const tables = new Map<
      string,
      ReturnType<PricesService['effectiveTable']>
    >();

    // Juntar líneas repetidas (mismo producto y presentación)
    const merged = new Map<string, MixItem>();
    for (const i of items) {
      const key = lineKey(i);
      const prev = merged.get(key);
      merged.set(
        key,
        prev ? { ...prev, quantity: prev.quantity + i.quantity } : { ...i },
      );
    }

    // Piezas de cada producto en toda la venta (para el precio por cantidad)
    const productUnits = new Map<string, number>();
    for (const item of merged.values()) {
      const product = productMap.get(item.productId);
      const pres = product?.presentations.find(
        (p) => p.id === item.presentationId,
      );
      if (!product || !pres) continue;
      const units = presentationUnits(pres, product) ?? 0;
      productUnits.set(
        product.id,
        (productUnits.get(product.id) ?? 0) + units * item.quantity,
      );
    }

    const lines: PricedLine[] = [];
    let totalCents = 0;
    for (const [key, item] of merged) {
      const product = productMap.get(item.productId);
      if (!product || !product.isActive)
        throw new BadRequestException(
          'Uno de los productos no existe o está desactivado',
        );
      const pres = product.presentations.find(
        (p) => p.id === item.presentationId && p.isActive,
      );
      if (!pres)
        throw new BadRequestException(
          `${product.code}: presentación no válida`,
        );

      if (!tables.has(product.id)) {
        tables.set(
          product.id,
          this.prices.effectiveTable(
            product,
            product.presentations,
            product.presentations.flatMap((x) => x.prices),
            lists,
            false,
          ),
        );
      }
      const row = tables.get(product.id)!.find((x) => x.id === pres.id);
      // Precio Plus: cliente mayorista en un estado que incluye este producto y
      // la presentación tiene precio Plus propio (ej. solo la caja cerrada)
      const plusEff =
        plus && PlusService.applies(plus, product.id)
          ? row?.prices[plus.plusListId]
          : undefined;
      const eff =
        plusEff && !plusEff.inherited ? plusEff : row?.prices[list.id];
      if (!row || !eff || !row.units) {
        throw new BadRequestException(
          `${product.code} ${product.name}: no se vende por ${pres.name} a ${list.name} en la zona ${zone.name}`,
        );
      }
      // Al por mayor solo paquetes/cajas cerrados (si el producto lo pide)
      const minClosed = product.unitsPerPackage ?? product.unitsPerBox;
      if (
        list.isWholesale &&
        product.wholesaleClosedOnly &&
        minClosed &&
        row.units < minClosed
      ) {
        throw new BadRequestException(
          `${product.code}: al por mayor solo se vende por paquete o caja cerrada (no por ${pres.name})`,
        );
      }
      // Se vende de N en N (ej: solo en pares)
      if ((row.units * item.quantity) % product.saleMultiple !== 0) {
        throw new BadRequestException(
          `${product.code}: se vende de ${product.saleMultiple} en ${product.saleMultiple}`,
        );
      }
      // Precio por cantidad (no aplica sobre un precio Plus)
      const tier =
        eff === plusEff
          ? undefined
          : this.tiersFor(pres, list.id, lists)
              .filter((t) => t.minUnits <= (productUnits.get(product.id) ?? 0))
              .at(-1);
      const todayCents = tier ? toCents(tier.amount)! : toCents(eff.amount)!;
      const unitCents = kept.get(key) ?? todayCents;
      const subtotalCents = unitCents * item.quantity;
      totalCents += subtotalCents;
      lines.push({
        productId: product.id,
        productCode: product.code,
        productName: product.name,
        presentationId: pres.id,
        presentationName: pres.name,
        units: row.units,
        quantity: item.quantity,
        unitPrice: unitCents / 100,
        subtotal: subtotalCents / 100,
      });
    }
    return { customer, list, plus, lines, totalCents };
  }
}
