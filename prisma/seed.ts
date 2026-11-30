/**
 * Seed de datos iniciales (staging).
 * Es idempotente: se puede ejecutar varias veces sin duplicar datos.
 *   npm run prisma:seed
 */
import {
  BaseUnit,
  CiExtension,
  LocationType,
  MovementType,
  PresentationKind,
  PriceMode,
  Prisma,
  PrismaClient,
  Role,
  StockUnit,
} from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { normalizeKey } from '../src/common/text';
import { buildInternalEan13 } from '../src/products/barcode';
import { buildSearchText } from '../src/products/products.service';

/** Categorías generales según los clientes de la empresa */
const categories = [
  'ELECTRICIDAD',
  'PLOMERÍA',
  'CARPINTERÍA',
  'FERRETERÍA',
  'MECÁNICA',
  'HERRAMIENTAS',
  'CONSTRUCCIÓN',
  'PINTURA',
  'SEGURIDAD INDUSTRIAL',
  'SUJECIÓN Y FIJACIÓN',
];

/** Productos de ejemplo con los tres tipos de empaque */
const products = [
  {
    code: 'COD-PVC-12',
    name: 'CODO PVC 1/2"',
    alternativeNames: ['CODO MEDIA', 'CODO 1/2 PULGADA'],
    brand: 'TIGRE',
    category: 'PLOMERÍA',
    baseUnit: BaseUnit.PIEZA,
    unitsPerPackage: 50,
    packagesPerBox: 17,
    unitsPerBox: 850,
  },
  {
    code: 'GRA-500',
    name: 'GRASA MULTIUSO 500G',
    alternativeNames: ['GRASA AUTOMOTRIZ'],
    brand: 'SHELL',
    category: 'MECÁNICA',
    baseUnit: BaseUnit.UNIDAD,
    unitsPerPackage: 24,
    packagesPerBox: null,
    unitsPerBox: null,
  },
  {
    code: 'BOM-05HP',
    name: 'BOMBA DE AGUA 0.5 HP',
    alternativeNames: ['BOMBA PERIFÉRICA'],
    brand: 'PEDROLLO',
    category: 'PLOMERÍA',
    baseUnit: BaseUnit.PIEZA,
    unitsPerPackage: null,
    packagesPerBox: null,
    unitsPerBox: 1,
  },
  {
    code: 'TOM-DOB',
    name: 'TOMACORRIENTE DOBLE',
    alternativeNames: ['ENCHUFE DOBLE'],
    brand: 'BTICINO',
    category: 'ELECTRICIDAD',
    baseUnit: BaseUnit.PIEZA,
    unitsPerPackage: null,
    packagesPerBox: null,
    unitsPerBox: null,
  },
  ...(
    [
      // código, nombre, alternativos, marca, categoría, unidad, unid/paq, paq/caja, unid/caja
      [
        'TUB-PVC-12',
        'TUBO PVC 1/2" X 6M',
        ['TUBO MEDIA'],
        'TIGRE',
        'PLOMERÍA',
        'PIEZA',
        10,
        null,
        null,
      ],
      [
        'LLA-PASO-12',
        'LLAVE DE PASO 1/2"',
        ['LLAVE CORTE'],
        'FV',
        'PLOMERÍA',
        'PIEZA',
        null,
        null,
        12,
      ],
      [
        'CEM-PVC-125',
        'CEMENTO PVC 125ML',
        ['PEGAMENTO PVC'],
        'TIGRE',
        'PLOMERÍA',
        'UNIDAD',
        24,
        null,
        null,
      ],
      [
        'FOC-LED-9W',
        'FOCO LED 9W LUZ BLANCA',
        ['BOMBILLA LED', 'FOCO AHORRADOR'],
        'PHILIPS',
        'ELECTRICIDAD',
        'UNIDAD',
        10,
        10,
        100,
      ],
      [
        'INT-SIM',
        'INTERRUPTOR SIMPLE',
        ['LLAVE DE LUZ'],
        'BTICINO',
        'ELECTRICIDAD',
        'PIEZA',
        null,
        null,
        20,
      ],
      [
        'CAB-THW-14',
        'CABLE THW 14 AWG ROLLO 100M',
        ['CABLE 14'],
        'GENERAL CABLE',
        'ELECTRICIDAD',
        'UNIDAD',
        null,
        null,
        null,
      ],
      [
        'TOR-MAD-1',
        'TORNILLO PARA MADERA 1"',
        ['TORNILLO 1 PULGADA'],
        'FIXSER',
        'SUJECIÓN Y FIJACIÓN',
        'PIEZA',
        100,
        20,
        2000,
      ],
      [
        'CLA-2',
        'CLAVO DE 2"',
        ['CLAVO 2 PULGADAS'],
        'FIXSER',
        'SUJECIÓN Y FIJACIÓN',
        'PIEZA',
        100,
        25,
        2500,
      ],
      [
        'PER-HEX-38',
        'PERNO HEXAGONAL 3/8" X 2"',
        ['PERNO TRES OCTAVOS'],
        'FIXSER',
        'SUJECIÓN Y FIJACIÓN',
        'PIEZA',
        50,
        null,
        null,
      ],
      [
        'DES-PH2',
        'DESARMADOR PHILLIPS #2',
        ['DESTORNILLADOR ESTRELLA'],
        'STANLEY',
        'HERRAMIENTAS',
        'PIEZA',
        null,
        null,
        6,
      ],
      [
        'ALI-UNI-8',
        'ALICATE UNIVERSAL 8"',
        ['PINZA UNIVERSAL'],
        'TRUPER',
        'HERRAMIENTAS',
        'PIEZA',
        null,
        null,
        6,
      ],
      [
        'SIE-CIR-714',
        'SIERRA CIRCULAR 7 1/4"',
        ['CIRCULAR'],
        'DEWALT',
        'CARPINTERÍA',
        'PIEZA',
        null,
        null,
        1,
      ],
      [
        'COL-BLA-1L',
        'COLA BLANCA 1L',
        ['PEGAMENTO MADERA'],
        'TRUPER',
        'CARPINTERÍA',
        'UNIDAD',
        null,
        null,
        12,
      ],
      [
        'LIJ-AGUA-120',
        'LIJA AL AGUA #120',
        ['LIJA 120'],
        '3M',
        'PINTURA',
        'UNIDAD',
        50,
        null,
        null,
      ],
      [
        'PIN-LAT-4L',
        'PINTURA LÁTEX BLANCO 4L',
        ['PINTURA AL AGUA'],
        'MONOPOL',
        'PINTURA',
        'UNIDAD',
        null,
        null,
        4,
      ],
      [
        'CAS-SEG-BL',
        'CASCO DE SEGURIDAD BLANCO',
        ['CASCO OBRA'],
        '3M',
        'SEGURIDAD INDUSTRIAL',
        'UNIDAD',
        null,
        null,
        10,
      ],
      [
        'GUA-NIT-M',
        'GUANTES DE NITRILO TALLA M',
        ['GUANTES'],
        '3M',
        'SEGURIDAD INDUSTRIAL',
        'UNIDAD',
        12,
        null,
        null,
      ],
      [
        'ACE-20W50',
        'ACEITE DE MOTOR 20W50 1L',
        ['ACEITE MOTOR'],
        'CASTROL',
        'MECÁNICA',
        'UNIDAD',
        null,
        null,
        12,
      ],
      [
        'SIL-TRA-280',
        'SILICONA TRANSPARENTE 280ML',
        ['SELLADOR'],
        'SIKA',
        'CONSTRUCCIÓN',
        'UNIDAD',
        null,
        null,
        24,
      ],
      // Productos de ejemplo del módulo de precios
      [
        'DIS-CORTE-4',
        'DISCO DE CORTE METAL 4"',
        ['DISCO 4', 'DISCO DE CORTE'],
        'NORTON',
        'HERRAMIENTAS',
        'PIEZA',
        10,
        40,
        400,
      ],
      [
        'BIS-4',
        'BISAGRA 4"',
        ['BISAGRA CUATRO PULGADAS'],
        'STANLEY',
        'CARPINTERÍA',
        'PIEZA',
        null,
        null,
        12,
      ],
      [
        'TEF-12',
        'CINTA TEFLÓN 1/2"',
        ['TEFLÓN', 'CINTA TEFLON'],
        'TIGRE',
        'PLOMERÍA',
        'PIEZA',
        12,
        100,
        1200,
      ],
      [
        'RUE-3',
        'RUEDA GIRATORIA 3"',
        ['RODACHINA'],
        'TRUPER',
        'FERRETERÍA',
        'PIEZA',
        null,
        null,
        100,
      ],
      [
        'BRO-2',
        'BROCHA 2"',
        ['BROCHA DOS PULGADAS'],
        'TRUPER',
        'PINTURA',
        'PIEZA',
        null,
        null,
        null,
      ],
    ] as const
  ).map(
    ([code, name, alternativeNames, brand, category, unit, upp, ppb, upb]) => ({
      code,
      name,
      alternativeNames: [...alternativeNames],
      brand,
      category,
      baseUnit: unit === 'PIEZA' ? BaseUnit.PIEZA : BaseUnit.UNIDAD,
      unitsPerPackage: upp,
      packagesPerBox: ppb,
      unitsPerBox: upb,
    }),
  ),
];

/** Número pseudoaleatorio estable (mismo resultado en cada ejecución) */
function stableRandom(seed: string) {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) % 10_000) / 10_000;
}

/** Stock inicial inventado (staging): algunos agotados y otros en bajo stock */
function initialStock(
  p: {
    code: string;
    unitsPerPackage: number | null;
    unitsPerBox: number | null;
  },
  location: { code: string; type: LocationType },
) {
  // Ejemplos fijos del codo, como en la conversación con la empresa
  const fixed: Record<string, number> = {
    'COD-PVC-12@CEN-BAR': 500,
    'COD-PVC-12@CEN-CAN': 1000,
    'COD-PVC-12@ALM-CAN1': 0,
  };
  const key = `${p.code}@${location.code}`;
  const r = stableRandom(key);
  const r2 = stableRandom(`${key}#min`);
  const big = p.unitsPerBox ?? (p.unitsPerPackage ? p.unitsPerPackage * 5 : 40);
  const factor = location.type === LocationType.WAREHOUSE ? 6 : 3;
  const quantity =
    fixed[key] ??
    (r < 0.12 ? 0 : Math.round(r * big * factor) + (r > 0.5 ? 3 : 0));

  // Mínimo: en la unidad más natural del producto
  let minQty: number | null = null;
  let minUnit: StockUnit | null = null;
  let minBase: number | null = null;
  if (r2 < 0.8) {
    if (p.unitsPerBox && p.unitsPerBox > 1) {
      minUnit = StockUnit.CAJA;
      minQty = 1;
      minBase = p.unitsPerBox;
    } else if (p.unitsPerPackage) {
      minUnit = StockUnit.PAQUETE;
      minQty = 1 + Math.floor(r2 * 3);
      minBase = minQty * p.unitsPerPackage;
    } else {
      minUnit = StockUnit.PIEZA;
      minQty = 5 + Math.floor(r2 * 15);
      minBase = minQty;
    }
  }
  return { quantity, minQty, minUnit, minBase };
}

const prisma = new PrismaClient();

const DEFAULT_PASSWORD = '12345678';

const locations = [
  { code: 'CEN-CAN', name: 'Central Cancha', type: LocationType.HEADQUARTERS },
  {
    code: 'CEN-BAR',
    name: 'Central Barrientos',
    type: LocationType.HEADQUARTERS,
  },
  { code: 'ALM-CAN1', name: 'Almacén Cancha 1', type: LocationType.WAREHOUSE },
  { code: 'ALM-CAN2', name: 'Almacén Cancha 2', type: LocationType.WAREHOUSE },
  {
    code: 'ALM-BAR1',
    name: 'Almacén Barrientos 1',
    type: LocationType.WAREHOUSE,
  },
];

const users = [
  {
    username: 'admin1',
    firstName: 'Carlos',
    lastName: 'Mendoza',
    secondLastName: 'Rojas',
    ciNumber: '1000001',
    ciExtension: CiExtension.LP,
    email: 'admin1@sagy.test',
    phone: '70000001',
    address: 'Av. Arce #100, La Paz',
    role: Role.ADMIN,
    locationCode: 'CEN-CAN',
  },
  {
    username: 'adminsucursal1',
    firstName: 'María',
    lastName: 'Quispe',
    secondLastName: 'Mamani',
    ciNumber: '1000002',
    ciExtension: CiExtension.LP,
    email: 'adminsucursal1@sagy.test',
    phone: '70000002',
    address: 'Calle Comercio #200, La Paz',
    role: Role.BRANCH_ADMIN,
    locationCode: 'CEN-BAR',
  },
  {
    username: 'vendedor1',
    firstName: 'Ana',
    lastName: 'Gutiérrez',
    secondLastName: 'Flores',
    ciNumber: '1000004',
    ciExtension: CiExtension.LP,
    email: 'vendedor1@sagy.test',
    phone: '70000004',
    address: 'Zona Sopocachi #400, La Paz',
    role: Role.SELLER,
    locationCode: 'CEN-BAR',
  },
  {
    username: 'inventario1',
    firstName: 'Pedro',
    lastName: 'Choque',
    secondLastName: 'Limachi',
    ciNumber: '1000006',
    ciExtension: CiExtension.LP,
    email: 'inventario1@sagy.test',
    phone: '70000006',
    address: 'El Alto, Zona 16 de Julio #600',
    role: Role.INVENTORY,
    locationCode: 'ALM-CAN1',
  },
];

async function main() {
  console.log('🌱 Ejecutando seed...');

  await prisma.company.upsert({
    where: { id: 1 },
    update: {},
    create: {
      id: 1,
      name: 'SAGY',
      address: 'La Paz, Bolivia',
      phone: '70000000',
    },
  });
  console.log('  ✔ Empresa');

  const locationIds: Record<string, string> = {};
  for (const loc of locations) {
    const saved = await prisma.location.upsert({
      where: { code: loc.code },
      update: { name: loc.name, type: loc.type },
      create: loc,
    });
    locationIds[loc.code] = saved.id;
  }
  console.log(`  ✔ ${locations.length} sedes`);

  const passwordHash = await bcrypt.hash(DEFAULT_PASSWORD, 10);
  for (const { locationCode, ...user } of users) {
    await prisma.user.upsert({
      where: { username: user.username },
      update: {},
      create: {
        ...user,
        passwordHash,
        locationId: locationIds[locationCode],
      },
    });
  }
  console.log(`  ✔ ${users.length} usuarios (contraseña: ${DEFAULT_PASSWORD})`);

  const categoryIds: Record<string, string> = {};
  for (const name of categories) {
    const normalizedName = normalizeKey(name);
    const saved = await prisma.category.upsert({
      where: { normalizedName },
      update: {},
      create: { name, normalizedName },
    });
    categoryIds[name] = saved.id;
  }
  console.log(`  ✔ ${categories.length} categorías`);

  let createdProducts = 0;
  for (const { brand, category, ...p } of products) {
    const exists = await prisma.product.findUnique({ where: { code: p.code } });
    if (exists) continue;
    const brandRow = await prisma.brand.upsert({
      where: { normalizedName: normalizeKey(brand) },
      update: {},
      create: { name: brand, normalizedName: normalizeKey(brand) },
    });
    const [{ seq }] = await prisma.$queryRaw<{ seq: bigint }[]>`
      SELECT nextval('product_barcode_seq') AS seq`;
    const barcode = buildInternalEan13(seq);
    await prisma.product.create({
      data: {
        ...p,
        barcode,
        searchText: buildSearchText({ ...p, barcode }),
        brandId: brandRow.id,
        categoryId: categoryIds[category],
      },
    });
    createdProducts++;
  }
  console.log(`  ✔ ${createdProducts} productos de ejemplo nuevos`);

  // Stock inicial: solo para combinaciones producto/sede que aún no tienen registro
  const [allProducts, allLocations, existingLevels, admin] = await Promise.all([
    prisma.product.findMany({ where: { isActive: true } }),
    prisma.location.findMany({ where: { isActive: true } }),
    prisma.stockLevel.findMany({
      select: { productId: true, locationId: true },
    }),
    prisma.user.findUnique({ where: { username: 'admin1' } }),
  ]);
  const existing = new Set(
    existingLevels.map((l) => `${l.productId}@${l.locationId}`),
  );
  const levels: Prisma.StockLevelCreateManyInput[] = [];
  const movements: Prisma.StockMovementCreateManyInput[] = [];
  for (const product of allProducts) {
    for (const location of allLocations) {
      if (existing.has(`${product.id}@${location.id}`)) continue;
      const s = initialStock(product, location);
      levels.push({ productId: product.id, locationId: location.id, ...s });
      if (s.quantity > 0) {
        movements.push({
          productId: product.id,
          locationId: location.id,
          type: MovementType.INITIAL,
          quantity: s.quantity,
          balanceAfter: s.quantity,
          pieces: s.quantity,
          reason: 'CARGA INICIAL',
          userId: admin?.id,
        });
      }
    }
  }
  if (levels.length) {
    await prisma.stockLevel.createMany({ data: levels, skipDuplicates: true });
    await prisma.stockMovement.createMany({ data: movements });
  }
  console.log(
    `  ✔ ${levels.length} registros de stock inicial (${movements.length} con cantidad)`,
  );

  // ─── Precios: zonas, tipos de cliente y ejemplos reales ───
  const zoneDefs = [
    { name: 'CANCHA', locations: ['CEN-CAN'] },
    { name: 'BARRIENTOS', locations: ['CEN-BAR'] },
  ];
  const zoneIds: Record<string, string> = {};
  for (const z of zoneDefs) {
    const zone = await prisma.priceZone.upsert({
      where: { normalizedName: normalizeKey(z.name) },
      update: {},
      create: { name: z.name, normalizedName: normalizeKey(z.name) },
    });
    zoneIds[z.name] = zone.id;
    await prisma.location.updateMany({
      where: { code: { in: z.locations }, priceZoneId: null },
      data: { priceZoneId: zone.id },
    });
  }

  const listDefs = [
    { name: 'MENOR 1', sortOrder: 1, isWholesale: false, fallback: null },
    { name: 'MENOR 2', sortOrder: 2, isWholesale: false, fallback: 'MENOR 1' },
    { name: 'MAYOR 1', sortOrder: 3, isWholesale: true, fallback: null },
    { name: 'MAYOR 2', sortOrder: 4, isWholesale: true, fallback: 'MAYOR 1' },
  ];
  const listIds: Record<string, string> = {};
  for (const l of listDefs) {
    const list = await prisma.priceList.upsert({
      where: { normalizedName: normalizeKey(l.name) },
      update: {},
      create: {
        name: l.name,
        normalizedName: normalizeKey(l.name),
        sortOrder: l.sortOrder,
        isWholesale: l.isWholesale,
        fallbackListId: l.fallback ? listIds[l.fallback] : null,
      },
    });
    listIds[l.name] = list.id;
  }
  console.log(
    `  ✔ ${zoneDefs.length} zonas y ${listDefs.length} tipos de cliente`,
  );

  type Cell = number | ['AUTO', string];
  type PriceDef = {
    code: string;
    saleMultiple?: number;
    wholesaleClosedOnly?: boolean;
    presentations: {
      key: string;
      kind: PresentationKind;
      name?: string;
      units?: number;
      cost?: number;
    }[];
    zones: Record<string, Record<string, Record<string, Cell>>>;
  };
  const both = (v: Record<string, Record<string, Cell>>) => ({
    CANCHA: v,
    BARRIENTOS: v,
  });
  const priceDefs: PriceDef[] = [
    {
      // Paquete 10 / caja 400. Caja cerrada a 3.15 c/u = 1260. Pieza solo en Barrientos.
      code: 'DIS-CORTE-4',
      wholesaleClosedOnly: true,
      presentations: [
        { key: 'P', kind: 'PIEZA' },
        { key: 'PQ', kind: 'PAQUETE' },
        { key: 'CJ', kind: 'CAJA' },
      ],
      zones: {
        CANCHA: {
          PQ: { 'MENOR 1': 35, 'MAYOR 1': 32 },
          CJ: { 'MAYOR 1': 1260 },
        },
        BARRIENTOS: {
          P: { 'MENOR 1': 5, 'MAYOR 1': 5 },
          PQ: { 'MENOR 1': 35, 'MAYOR 1': 32 },
          CJ: { 'MAYOR 1': 1260 },
        },
      },
    },
    {
      // Caja de 12. En Barrientos se vende por par (10) y la pieza sale del par (5).
      code: 'BIS-4',
      presentations: [
        { key: 'P', kind: 'PIEZA' },
        { key: 'PR', kind: 'PAR' },
        { key: 'CJ', kind: 'CAJA' },
      ],
      zones: {
        CANCHA: { CJ: { 'MENOR 1': 60, 'MAYOR 1': 55 } },
        BARRIENTOS: {
          PR: { 'MENOR 1': 10, 'MAYOR 1': 10 },
          P: { 'MENOR 1': ['AUTO', 'PR'], 'MAYOR 1': ['AUTO', 'PR'] },
          CJ: { 'MENOR 1': 60, 'MAYOR 1': 55 },
        },
      },
    },
    {
      // Paquete 12 / caja 100 paquetes. El MENOR cambia por zona (Cancha es más competitivo).
      code: 'TEF-12',
      wholesaleClosedOnly: true,
      presentations: [
        { key: 'P', kind: 'PIEZA' },
        { key: 'PQ', kind: 'PAQUETE' },
        { key: 'CJ', kind: 'CAJA' },
      ],
      zones: {
        CANCHA: {
          P: { 'MENOR 1': 2 },
          PQ: { 'MENOR 1': 15, 'MAYOR 1': 13 },
          CJ: { 'MAYOR 1': 1250, 'MAYOR 2': 1200 },
        },
        BARRIENTOS: {
          P: { 'MENOR 1': 2 },
          PQ: { 'MENOR 1': 18, 'MAYOR 1': 14 },
          CJ: { 'MAYOR 1': 1250, 'MAYOR 2': 1200 },
        },
      },
    },
    {
      // Juego de 4, siempre en pares. Caja cerrada = 25 juegos a 30 c/juego.
      code: 'RUE-3',
      saleMultiple: 2,
      presentations: [
        { key: 'PR', kind: 'PAR' },
        { key: 'JG', kind: 'JUEGO', name: 'JUEGO DE 4', units: 4 },
        { key: 'CJ', kind: 'CAJA' },
      ],
      zones: both({
        JG: { 'MENOR 1': 40, 'MENOR 2': 35, 'MAYOR 1': 32 },
        PR: {
          'MENOR 1': ['AUTO', 'JG'],
          'MENOR 2': ['AUTO', 'JG'],
          'MAYOR 1': ['AUTO', 'JG'],
        },
        CJ: { 'MAYOR 1': 750 },
      }),
    },
    {
      // Se compra la docena a 50 y se vende a 55. Media docena y pieza redondeadas arriba.
      code: 'BRO-2',
      presentations: [
        { key: 'P', kind: 'PIEZA' },
        { key: 'MD', kind: 'MEDIA_DOCENA' },
        { key: 'DZ', kind: 'DOCENA', cost: 50 },
      ],
      zones: both({
        DZ: { 'MAYOR 1': 55 },
        MD: { 'MAYOR 1': ['AUTO', 'DZ'] },
        P: { 'MENOR 1': 7, 'MAYOR 1': ['AUTO', 'DZ'] },
      }),
    },
    {
      // Paquete de 24 a 150; suelto = 150 / 24 = 6.25 → 7
      code: 'GRA-500',
      presentations: [
        { key: 'P', kind: 'PIEZA' },
        { key: 'PQ', kind: 'PAQUETE' },
      ],
      zones: both({
        PQ: { 'MENOR 1': 150, 'MAYOR 1': 150 },
        P: { 'MENOR 1': ['AUTO', 'PQ'], 'MAYOR 1': ['AUTO', 'PQ'] },
      }),
    },
  ];

  const kindLabel: Record<PresentationKind, string> = {
    PIEZA: 'PIEZA',
    PAR: 'PAR',
    DOCENA: 'DOCENA',
    MEDIA_DOCENA: 'MEDIA DOCENA',
    PAQUETE: 'PAQUETE',
    CAJA: 'CAJA',
    JUEGO: 'JUEGO',
    OTRO: 'OTRO',
  };
  let pricedProducts = 0;
  for (const def of priceDefs) {
    const product = await prisma.product.findUnique({
      where: { code: def.code },
      include: { presentations: true },
    });
    if (!product || product.presentations.length > 0) continue;
    const presIds: Record<string, string> = {};
    for (const [i, pr] of def.presentations.entries()) {
      const created = await prisma.productPresentation.create({
        data: {
          productId: product.id,
          kind: pr.kind,
          name: pr.name ?? kindLabel[pr.kind],
          units: pr.units ?? null,
          costPrice: pr.cost ?? null,
          sortOrder: i,
        },
      });
      presIds[pr.key] = created.id;
    }
    const rows: Prisma.PriceCreateManyInput[] = [];
    for (const [zone, byPres] of Object.entries(def.zones)) {
      for (const [presKey, byList] of Object.entries(byPres)) {
        for (const [list, cell] of Object.entries(byList)) {
          rows.push(
            Array.isArray(cell)
              ? {
                  presentationId: presIds[presKey],
                  zoneId: zoneIds[zone],
                  priceListId: listIds[list],
                  mode: PriceMode.DERIVED,
                  sourcePresentationId: presIds[cell[1]],
                }
              : {
                  presentationId: presIds[presKey],
                  zoneId: zoneIds[zone],
                  priceListId: listIds[list],
                  mode: PriceMode.FIXED,
                  amount: cell,
                },
          );
        }
      }
    }
    await prisma.price.createMany({ data: rows });
    await prisma.product.update({
      where: { id: product.id },
      data: {
        saleMultiple: def.saleMultiple ?? 1,
        wholesaleClosedOnly: def.wholesaleClosedOnly ?? false,
      },
    });
    pricedProducts++;
  }
  console.log(`  ✔ precios de ejemplo para ${pricedProducts} producto(s)`);

  console.log('✅ Seed completado');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => {
    void prisma.$disconnect();
  });
