import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PresentationKind, PriceMode, Prisma, Role } from '@prisma/client';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { paginate } from '../common/dto/pagination.dto';
import { normalizeKey, upperClean } from '../common/text';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { ProductsService } from '../products/products.service';
import {
  CreatePriceListDto,
  CreateZoneDto,
  QueryPricesDto,
  SaveProductPricesDto,
  UpdatePriceListDto,
  UpdateZoneDto,
} from './dto/prices.dto';
import {
  KIND_LABEL,
  KIND_UNITS,
  type ListLike,
  type PresentationLike,
  type PriceRowLike,
  fromCents,
  presentationUnits,
  resolvePrice,
  toCents,
} from './pricing';

const productSelect = {
  id: true,
  code: true,
  name: true,
  baseUnit: true,
  unitsPerPackage: true,
  packagesPerBox: true,
  unitsPerBox: true,
  saleMultiple: true,
  wholesaleClosedOnly: true,
  isActive: true,
  brand: { select: { id: true, name: true } },
  category: { select: { id: true, name: true } },
} satisfies Prisma.ProductSelect;

const KIND_ORDER: Record<PresentationKind, number> = {
  PIEZA: 0,
  PAR: 1,
  MEDIA_DOCENA: 2,
  JUEGO: 3,
  DOCENA: 4,
  OTRO: 5,
  PAQUETE: 6,
  CAJA: 7,
};

type DbPresentation = {
  id: string;
  kind: PresentationKind;
  name: string;
  units: number | null;
  costPrice: Prisma.Decimal | null;
  sortOrder: number;
  isActive: boolean;
};
type DbPrice = {
  presentationId: string;
  zoneId: string;
  priceListId: string;
  mode: PriceMode;
  amount: Prisma.Decimal | null;
  sourcePresentationId: string | null;
};

type PriceTierDtoLike = {
  presentationId: string;
  zoneId: string;
  priceListId: string;
  minUnits: number;
};

@Injectable()
export class PricesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly products: ProductsService,
  ) {}

  // ───────────────────────────── Configuración ─────────────────────────────

  async config() {
    const [zones, lists, locations] = await Promise.all([
      this.prisma.priceZone.findMany({
        orderBy: { name: 'asc' },
        include: {
          locations: {
            select: {
              id: true,
              code: true,
              name: true,
              type: true,
              isActive: true,
            },
          },
        },
      }),
      this.prisma.priceList.findMany({
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        include: { fallback: { select: { id: true, name: true } } },
      }),
      this.prisma.location.findMany({
        where: { isActive: true, type: { not: 'WAREHOUSE' } },
        select: {
          id: true,
          code: true,
          name: true,
          type: true,
          priceZoneId: true,
        },
        orderBy: { name: 'asc' },
      }),
    ]);
    return { zones, lists, sellingLocations: locations };
  }

  async createList(
    actor: AuthUser,
    dto: CreatePriceListDto,
    ctx: RequestContext,
  ) {
    const name = upperClean(dto.name);
    await this.assertListNameFree(name);
    if (dto.fallbackListId) await this.assertListExists(dto.fallbackListId);
    const list = await this.prisma.priceList.create({
      data: {
        name,
        normalizedName: normalizeKey(name),
        sortOrder: dto.sortOrder ?? 0,
        isWholesale: dto.isWholesale ?? false,
        isSpecial: dto.isSpecial ?? false,
        fallbackListId: dto.fallbackListId ?? null,
      },
    });
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.PRICE_LIST_CREATED,
      entity: 'PriceList',
      entityId: list.id,
      details: { target: list.name },
    });
    return list;
  }

  async updateList(
    actor: AuthUser,
    id: string,
    dto: UpdatePriceListDto,
    ctx: RequestContext,
  ) {
    const current = await this.prisma.priceList.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Tipo de cliente no encontrado');
    const data: Prisma.PriceListUncheckedUpdateInput = {};
    if (dto.name !== undefined) {
      const name = upperClean(dto.name);
      if (normalizeKey(name) !== current.normalizedName)
        await this.assertListNameFree(name);
      data.name = name;
      data.normalizedName = normalizeKey(name);
    }
    if (dto.sortOrder !== undefined) data.sortOrder = dto.sortOrder;
    if (dto.isWholesale !== undefined) data.isWholesale = dto.isWholesale;
    if (dto.isSpecial !== undefined) data.isSpecial = dto.isSpecial;
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    if (dto.fallbackListId !== undefined) {
      if (dto.fallbackListId) {
        await this.assertListExists(dto.fallbackListId);
        await this.assertNoFallbackCycle(id, dto.fallbackListId);
      }
      data.fallbackListId = dto.fallbackListId;
    }
    const list = await this.prisma.priceList.update({ where: { id }, data });
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.PRICE_LIST_UPDATED,
      entity: 'PriceList',
      entityId: id,
      details: { target: list.name },
    });
    return list;
  }

  async createZone(actor: AuthUser, dto: CreateZoneDto, ctx: RequestContext) {
    const name = upperClean(dto.name);
    await this.assertZoneNameFree(name);
    const zone = await this.prisma.priceZone.create({
      data: { name, normalizedName: normalizeKey(name) },
    });
    if (dto.locationIds) await this.assignLocations(zone.id, dto.locationIds);
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.PRICE_ZONE_CREATED,
      entity: 'PriceZone',
      entityId: zone.id,
      details: { target: zone.name },
    });
    return zone;
  }

  async updateZone(
    actor: AuthUser,
    id: string,
    dto: UpdateZoneDto,
    ctx: RequestContext,
  ) {
    const current = await this.prisma.priceZone.findUnique({ where: { id } });
    if (!current) throw new NotFoundException('Zona no encontrada');
    const data: Prisma.PriceZoneUpdateInput = {};
    if (dto.name !== undefined) {
      const name = upperClean(dto.name);
      if (normalizeKey(name) !== current.normalizedName)
        await this.assertZoneNameFree(name);
      data.name = name;
      data.normalizedName = normalizeKey(name);
    }
    if (dto.isActive !== undefined) data.isActive = dto.isActive;
    const zone = await this.prisma.priceZone.update({ where: { id }, data });
    if (dto.locationIds) await this.assignLocations(id, dto.locationIds);
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.PRICE_ZONE_UPDATED,
      entity: 'PriceZone',
      entityId: id,
      details: { target: zone.name },
    });
    return zone;
  }

  /** Las sedes indicadas pasan a esta zona; las que ya no están, quedan sin zona */
  private async assignLocations(zoneId: string, locationIds: string[]) {
    await this.prisma.$transaction([
      this.prisma.location.updateMany({
        where: { priceZoneId: zoneId, id: { notIn: locationIds } },
        data: { priceZoneId: null },
      }),
      this.prisma.location.updateMany({
        where: { id: { in: locationIds }, type: { not: 'WAREHOUSE' } },
        data: { priceZoneId: zoneId },
      }),
    ]);
  }

  // ───────────────────────────── Consultas ─────────────────────────────

  /** Zona que ve el usuario: Admin elige; el resto, la zona de su sede */
  private async zoneFor(actor: AuthUser, requested?: string) {
    if (actor.role === Role.ADMIN) {
      if (requested) return requested;
      const first = await this.prisma.priceZone.findFirst({
        where: { isActive: true },
        orderBy: { name: 'asc' },
      });
      return first?.id ?? null;
    }
    const location = await this.prisma.location.findUnique({
      where: { id: actor.locationId },
      select: { priceZoneId: true },
    });
    return location?.priceZoneId ?? null;
  }

  private async activeLists() {
    const lists = await this.prisma.priceList.findMany({
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    return lists;
  }

  /** Tabla de precios vigentes de una zona (todas las presentaciones × tipos de cliente) */
  effectiveTable(
    product: { unitsPerPackage: number | null; unitsPerBox: number | null },
    presentations: DbPresentation[],
    rows: DbPrice[],
    lists: ListLike[],
    isAdmin: boolean,
  ) {
    const pres = new Map<string, PresentationLike>(
      presentations.map((p) => [
        p.id,
        { id: p.id, kind: p.kind, name: p.name, units: p.units },
      ]),
    );
    const listMap = new Map(lists.map((l) => [l.id, l]));
    const priceRows: PriceRowLike[] = rows.map((r) => ({
      presentationId: r.presentationId,
      priceListId: r.priceListId,
      mode: r.mode,
      amountCents: toCents(r.amount),
      sourcePresentationId: r.sourcePresentationId,
    }));
    const ctx = {
      presentations: pres,
      rows: priceRows,
      lists: listMap,
      pack: product,
    };

    return presentations
      .filter((p) => p.isActive)
      .map((p) => {
        const units = presentationUnits(p, product);
        const cost = isAdmin ? toCents(p.costPrice) : null;
        return {
          id: p.id,
          kind: p.kind,
          name: p.name,
          units,
          costPrice: isAdmin ? fromCents(cost) : undefined,
          prices: Object.fromEntries(
            lists.map((l) => {
              const eff = resolvePrice(p.id, l.id, ctx);
              return [
                l.id,
                eff
                  ? {
                      amount: fromCents(eff.cents),
                      perUnit: units
                        ? (eff.cents / 100 / units).toFixed(2)
                        : null,
                      mode: eff.mode,
                      inherited:
                        eff.fromListId !== l.id
                          ? listMap.get(eff.fromListId)?.name
                          : null,
                      derivedFrom: eff.derivedFromId
                        ? pres.get(eff.derivedFromId)?.name
                        : null,
                      belowCost: cost !== null && eff.cents < cost,
                    }
                  : null,
              ];
            }),
          ),
        };
      });
  }

  /** Lista de precios por producto para una zona */
  async findAll(actor: AuthUser, q: QueryPricesDto) {
    const isAdmin = actor.role === Role.ADMIN;
    const zoneId = await this.zoneFor(actor, q.zoneId);
    const lists = (await this.activeLists()).filter(
      (l) => l.isActive && !l.isSpecial,
    );
    if (!zoneId) {
      return { ...paginate([], 0, q), zoneId: null, lists };
    }

    const where: Prisma.ProductWhereInput = this.products.buildWhere({
      search: q.search,
      categoryId: q.categoryId,
      brandId: q.brandId,
      status: 'active',
    });
    // Los que no son Admin solo ven lo que se vende en su sucursal
    if (q.priced === 'with' || !isAdmin) {
      where.presentations = { some: { prices: { some: { zoneId } } } };
    } else if (q.priced === 'without') {
      where.presentations = { none: { prices: { some: { zoneId } } } };
    }

    const [products, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        select: {
          ...productSelect,
          presentations: {
            orderBy: { sortOrder: 'asc' },
            include: { prices: { where: { zoneId } } },
          },
        },
        orderBy: { code: 'asc' },
        skip: (q.page - 1) * q.pageSize,
        take: q.pageSize,
      }),
      this.prisma.product.count({ where }),
    ]);

    const data = products.map(({ presentations, ...p }) => ({
      ...p,
      presentations: this.effectiveTable(
        p,
        presentations,
        presentations.flatMap((x) => x.prices),
        lists,
        isAdmin,
      ),
    }));
    return { ...paginate(data, total, q), zoneId, lists };
  }

  /** Todo lo necesario para el editor de precios de un producto */
  async findOne(actor: AuthUser, productId: string) {
    const isAdmin = actor.role === Role.ADMIN;
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: {
        ...productSelect,
        presentations: {
          orderBy: { sortOrder: 'asc' },
          include: { prices: true, tiers: true },
        },
      },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    const [lists, zones, history] = await Promise.all([
      this.activeLists(),
      this.prisma.priceZone.findMany({
        where: { isActive: true },
        orderBy: { name: 'asc' },
      }),
      isAdmin
        ? this.prisma.priceHistory.findMany({
            where: { productId },
            include: {
              user: {
                select: {
                  id: true,
                  username: true,
                  firstName: true,
                  lastName: true,
                },
              },
            },
            orderBy: { createdAt: 'desc' },
            take: 60,
          })
        : Promise.resolve([]),
    ]);
    // Admin ve todas las zonas; el resto solo la zona de su sede
    const myZone = isAdmin ? null : await this.zoneFor(actor);
    // Los precios Plus solo los ve el Admin
    const visibleLists = isAdmin ? lists : lists.filter((l) => !l.isSpecial);
    const zonesOut = isAdmin ? zones : zones.filter((z) => z.id === myZone);

    const { presentations, ...p } = product;
    const rows = presentations.flatMap((x) => x.prices);
    return {
      product: p,
      presentations: presentations.map((x) => ({
        id: x.id,
        kind: x.kind,
        name: x.name,
        units: x.units,
        effectiveUnits: presentationUnits(x, p),
        costPrice: isAdmin ? fromCents(toCents(x.costPrice)) : undefined,
        sortOrder: x.sortOrder,
        isActive: x.isActive,
      })),
      prices: isAdmin
        ? rows.map((r) => ({
            presentationId: r.presentationId,
            zoneId: r.zoneId,
            priceListId: r.priceListId,
            mode: r.mode,
            amount: fromCents(toCents(r.amount)),
            sourcePresentationId: r.sourcePresentationId,
          }))
        : [],
      effective: Object.fromEntries(
        zonesOut.map((z) => [
          z.id,
          this.effectiveTable(
            p,
            presentations,
            rows.filter((r) => r.zoneId === z.id),
            visibleLists.filter((l) => l.isActive),
            isAdmin,
          ),
        ]),
      ),
      tiers: isAdmin
        ? presentations.flatMap((x) =>
            x.tiers.map((t) => ({
              presentationId: t.presentationId,
              zoneId: t.zoneId,
              priceListId: t.priceListId,
              minUnits: t.minUnits,
              amount: fromCents(toCents(t.amount)),
            })),
          )
        : [],
      lists: visibleLists,
      zones: zonesOut,
      history,
    };
  }

  // ───────────────────────────── Guardar ─────────────────────────────

  async save(
    actor: AuthUser,
    productId: string,
    dto: SaveProductPricesDto,
    ctx: RequestContext,
  ) {
    await this.applyPrices(actor, productId, dto, ctx);
    return this.findOne(actor, productId);
  }

  /** Valida y guarda presentaciones + precios de un producto (con historial) */
  async applyPrices(
    actor: AuthUser,
    productId: string,
    dto: SaveProductPricesDto,
    ctx: RequestContext,
    audit = true,
  ) {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: {
        presentations: {
          include: {
            prices: { include: { zone: true, priceList: true } },
            tiers: { include: { zone: true, priceList: true } },
          },
        },
      },
    });
    if (!product) throw new NotFoundException('Producto no encontrado');

    // 1) Presentaciones
    const seenKinds = new Set<PresentationKind>();
    const seenNames = new Set<string>();
    const presentations = dto.presentations.map((p, index) => {
      if (['PIEZA', 'PAQUETE', 'CAJA'].includes(p.kind)) {
        if (seenKinds.has(p.kind)) {
          throw new BadRequestException(`${KIND_LABEL[p.kind]} está repetida`);
        }
        seenKinds.add(p.kind);
      }
      if (p.kind === 'PAQUETE' && !product.unitsPerPackage) {
        throw new BadRequestException(
          'Este producto no viene en paquetes (revisa su empaque)',
        );
      }
      if (p.kind === 'CAJA' && !product.unitsPerBox) {
        throw new BadRequestException(
          'Este producto no viene en cajas (revisa su empaque)',
        );
      }
      const fixedUnits = KIND_UNITS[p.kind];
      const needsUnits = p.kind === 'JUEGO' || p.kind === 'OTRO';
      if (needsUnits && !p.units) {
        throw new BadRequestException(
          `Indica cuántas piezas trae ${p.name || KIND_LABEL[p.kind]}`,
        );
      }
      const name = upperClean(
        p.name ||
          (p.kind === 'JUEGO' ? `JUEGO DE ${p.units}` : KIND_LABEL[p.kind]),
      );
      if (seenNames.has(name))
        throw new BadRequestException(`La presentación ${name} está repetida`);
      seenNames.add(name);
      const units = needsUnits ? p.units! : null;
      const effectiveUnits =
        p.kind === 'PAQUETE'
          ? product.unitsPerPackage
          : p.kind === 'CAJA'
            ? product.unitsPerBox
            : (fixedUnits ?? units);
      if (effectiveUnits && effectiveUnits % dto.saleMultiple !== 0) {
        throw new BadRequestException(
          `${name} (${effectiveUnits}) no es múltiplo de ${dto.saleMultiple}: este producto se vende de ${dto.saleMultiple} en ${dto.saleMultiple}`,
        );
      }
      return {
        id: p.id,
        kind: p.kind,
        name,
        units,
        costPrice: p.costPrice ?? null,
        sortOrder: KIND_ORDER[p.kind] * 100 + index,
      };
    });
    const presIds = new Set(presentations.map((p) => p.id));

    // 2) Precios
    const tiers = dto.tiers;
    const zoneIds = [
      ...new Set([...dto.prices, ...(tiers ?? [])].map((c) => c.zoneId)),
    ];
    const listIds = [
      ...new Set([...dto.prices, ...(tiers ?? [])].map((c) => c.priceListId)),
    ];
    const [zones, lists] = await Promise.all([
      this.prisma.priceZone.findMany({ where: { id: { in: zoneIds } } }),
      this.prisma.priceList.findMany({ where: { id: { in: listIds } } }),
    ]);
    if (zones.length !== zoneIds.length)
      throw new BadRequestException('Zona no válida');
    if (lists.length !== listIds.length)
      throw new BadRequestException('Tipo de cliente no válido');

    const cellKey = (c: {
      presentationId: string;
      zoneId: string;
      priceListId: string;
    }) => `${c.presentationId}|${c.zoneId}|${c.priceListId}`;
    const cells = new Map<string, (typeof dto.prices)[number]>();
    for (const c of dto.prices) {
      if (!presIds.has(c.presentationId))
        throw new BadRequestException('Precio de una presentación inexistente');
      if (c.mode === 'DERIVED') {
        if (!c.sourcePresentationId || !presIds.has(c.sourcePresentationId)) {
          throw new BadRequestException(
            'Un precio calculado no tiene presentación de origen',
          );
        }
        if (c.sourcePresentationId === c.presentationId) {
          throw new BadRequestException(
            'Un precio no puede calcularse desde sí mismo',
          );
        }
      }
      cells.set(cellKey(c), c);
    }
    // Ciclos en precios calculados (A desde B y B desde A)
    for (const c of cells.values()) {
      const seen = new Set<string>();
      let cur: (typeof dto.prices)[number] | undefined = c;
      while (cur && cur.mode === 'DERIVED') {
        if (seen.has(cur.presentationId)) {
          throw new BadRequestException(
            'Hay precios calculados en círculo; revisa las presentaciones de origen',
          );
        }
        seen.add(cur.presentationId);
        cur = cells.get(
          cellKey({ ...cur, presentationId: cur.sourcePresentationId! }),
        );
      }
    }

    // 2b) Precios por cantidad: sobre un precio propio, más barato que el normal
    const tierKey = (t: PriceTierDtoLike) =>
      `${t.presentationId}|${t.zoneId}|${t.priceListId}|${t.minUnits}`;
    if (tiers) {
      const seenTiers = new Set<string>();
      for (const t of tiers) {
        if (!presIds.has(t.presentationId))
          throw new BadRequestException(
            'Precio por cantidad de una presentación inexistente',
          );
        if (seenTiers.has(tierKey(t)))
          throw new BadRequestException(
            'Hay dos precios por cantidad iguales (misma presentación, tipo de cliente y cantidad)',
          );
        seenTiers.add(tierKey(t));
        if (!cells.has(cellKey(t)))
          throw new BadRequestException(
            'Pon primero el precio normal de la presentación antes de su precio por cantidad',
          );
      }
    }

    // 3) Historial: qué cambió
    const zoneName = new Map(zones.map((z) => [z.id, z.name]));
    const listName = new Map(lists.map((l) => [l.id, l.name]));
    const oldPres = new Map(product.presentations.map((p) => [p.id, p]));
    const newPresName = new Map(presentations.map((p) => [p.id, p.name]));
    const describe = (
      mode: PriceMode,
      amount: number | Prisma.Decimal | null | undefined,
      source: string | null | undefined,
      names: Map<string, string>,
    ) =>
      mode === 'FIXED'
        ? Number(amount).toFixed(2)
        : `AUTO desde ${names.get(source ?? '') ?? '?'}`;
    const oldNames = new Map(product.presentations.map((p) => [p.id, p.name]));

    const history: Prisma.PriceHistoryCreateManyInput[] = [];
    const oldCells = new Map(
      product.presentations.flatMap((p) =>
        p.prices.map((r) => [
          cellKey(r),
          {
            text: describe(r.mode, r.amount, r.sourcePresentationId, oldNames),
            presentation: p.name,
            zone: r.zone.name,
            list: r.priceList.name,
          },
        ]),
      ),
    );
    for (const [key, c] of cells) {
      const text = describe(
        c.mode,
        c.amount,
        c.sourcePresentationId,
        newPresName,
      );
      const old = oldCells.get(key);
      if (!old || old.text !== text) {
        history.push({
          productId,
          presentation: newPresName.get(c.presentationId)!,
          zone: zoneName.get(c.zoneId),
          priceList: listName.get(c.priceListId),
          field: 'PRECIO',
          oldValue: old?.text ?? null,
          newValue: text,
          userId: actor.id,
        });
      }
    }
    for (const [key, old] of oldCells) {
      if (!cells.has(key)) {
        history.push({
          productId,
          presentation: old.presentation,
          zone: old.zone,
          priceList: old.list,
          field: 'PRECIO',
          oldValue: old.text,
          newValue: null,
          userId: actor.id,
        });
      }
    }
    if (tiers) {
      const tierLabel = (presName: string, minUnits: number) =>
        `${presName} desde ${minUnits} pzas`;
      const oldTiers = new Map(
        product.presentations.flatMap((p) =>
          p.tiers.map((t) => [
            tierKey(t),
            {
              presentation: tierLabel(p.name, t.minUnits),
              zone: t.zone.name,
              list: t.priceList.name,
              text: Number(t.amount).toFixed(2),
            },
          ]),
        ),
      );
      const newTiers = new Set<string>();
      for (const t of tiers) {
        const key = tierKey(t);
        newTiers.add(key);
        const text = Number(t.amount).toFixed(2);
        const old = oldTiers.get(key);
        if (!old || old.text !== text)
          history.push({
            productId,
            presentation: tierLabel(
              newPresName.get(t.presentationId)!,
              t.minUnits,
            ),
            zone: zoneName.get(t.zoneId),
            priceList: listName.get(t.priceListId),
            field: 'PRECIO',
            oldValue: old?.text ?? null,
            newValue: text,
            userId: actor.id,
          });
      }
      for (const [key, old] of oldTiers)
        if (!newTiers.has(key))
          history.push({
            productId,
            presentation: old.presentation,
            zone: old.zone,
            priceList: old.list,
            field: 'PRECIO',
            oldValue: old.text,
            newValue: null,
            userId: actor.id,
          });
    }
    for (const p of presentations) {
      const before = oldPres.get(p.id);
      const oldCost = before?.costPrice
        ? Number(before.costPrice).toFixed(2)
        : null;
      const newCost =
        p.costPrice !== null ? Number(p.costPrice).toFixed(2) : null;
      if (oldCost !== newCost) {
        history.push({
          productId,
          presentation: p.name,
          field: 'COSTO',
          oldValue: oldCost,
          newValue: newCost,
          userId: actor.id,
        });
      }
    }

    // 4) Guardar todo en una transacción (se reemplazan los precios del producto)
    const removed = product.presentations
      .filter((p) => !presIds.has(p.id))
      .map((p) => p.id);
    await this.prisma.$transaction([
      this.prisma.product.update({
        where: { id: productId },
        data: {
          saleMultiple: dto.saleMultiple,
          wholesaleClosedOnly: dto.wholesaleClosedOnly,
        },
      }),
      this.prisma.price.deleteMany({ where: { presentation: { productId } } }),
      this.prisma.productPresentation.deleteMany({
        where: { id: { in: removed } },
      }),
      ...presentations.map((p) =>
        this.prisma.productPresentation.upsert({
          where: { id: p.id },
          update: {
            kind: p.kind,
            name: p.name,
            units: p.units,
            costPrice: p.costPrice,
            sortOrder: p.sortOrder,
            isActive: true,
          },
          create: { ...p, productId },
        }),
      ),
      this.prisma.price.createMany({
        data: [...cells.values()].map((c) => ({
          presentationId: c.presentationId,
          zoneId: c.zoneId,
          priceListId: c.priceListId,
          mode: c.mode,
          amount: c.mode === 'FIXED' ? c.amount : null,
          sourcePresentationId:
            c.mode === 'DERIVED' ? c.sourcePresentationId : null,
        })),
      }),
      ...(tiers
        ? [
            this.prisma.priceTier.deleteMany({
              where: { presentation: { productId } },
            }),
            this.prisma.priceTier.createMany({
              data: tiers.map((t) => ({
                presentationId: t.presentationId,
                zoneId: t.zoneId,
                priceListId: t.priceListId,
                minUnits: t.minUnits,
                amount: t.amount,
              })),
            }),
          ]
        : []),
      ...(history.length
        ? [this.prisma.priceHistory.createMany({ data: history })]
        : []),
    ]);

    if (history.length && audit) {
      await this.audit.logFor(actor, ctx, {
        action: AuditAction.PRICES_UPDATED,
        entity: 'Product',
        entityId: productId,
        details: {
          target: `${product.code} · ${product.name}`,
          changes: history.length,
        },
      });
    }
    return history.length;
  }

  // ───────────────────────────── Utilidades ─────────────────────────────

  private async assertListNameFree(name: string) {
    const exists = await this.prisma.priceList.findUnique({
      where: { normalizedName: normalizeKey(name) },
    });
    if (exists)
      throw new ConflictException(
        `Ya existe el tipo de cliente ${exists.name}`,
      );
  }

  private async assertZoneNameFree(name: string) {
    const exists = await this.prisma.priceZone.findUnique({
      where: { normalizedName: normalizeKey(name) },
    });
    if (exists) throw new ConflictException(`Ya existe la zona ${exists.name}`);
  }

  private async assertListExists(id: string) {
    const exists = await this.prisma.priceList.findUnique({ where: { id } });
    if (!exists)
      throw new BadRequestException('La lista de respaldo no existe');
  }

  private async assertNoFallbackCycle(listId: string, fallbackId: string) {
    let current: string | null = fallbackId;
    for (let i = 0; i < 10 && current; i++) {
      if (current === listId) {
        throw new BadRequestException(
          'Esa lista de respaldo formaría un círculo',
        );
      }
      const next: { fallbackListId: string | null } | null =
        await this.prisma.priceList.findUnique({
          where: { id: current },
          select: { fallbackListId: true },
        });
      current = next?.fallbackListId ?? null;
    }
  }
}
