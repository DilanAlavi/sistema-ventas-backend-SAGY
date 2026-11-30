/**
 * Seed de datos iniciales (staging).
 * Es idempotente: se puede ejecutar varias veces sin duplicar datos.
 *   npm run prisma:seed
 */
import {
  BaseUnit,
  CiExtension,
  LocationType,
  PrismaClient,
  Role,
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
];

const prisma = new PrismaClient();

const DEFAULT_PASSWORD = '12345678';

const locations = [
  { code: 'CEN-A', name: 'Central A', type: LocationType.HEADQUARTERS },
  { code: 'CEN-B', name: 'Central B', type: LocationType.HEADQUARTERS },
  { code: 'SUC-A', name: 'Sucursal A', type: LocationType.BRANCH },
  { code: 'SUC-B', name: 'Sucursal B', type: LocationType.BRANCH },
  { code: 'ALM-A', name: 'Almacén A', type: LocationType.WAREHOUSE },
  { code: 'ALM-B', name: 'Almacén B', type: LocationType.WAREHOUSE },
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
    locationCode: 'CEN-A',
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
    locationCode: 'SUC-A',
  },
  {
    username: 'adminsucursal2',
    firstName: 'Jorge',
    lastName: 'Vargas',
    secondLastName: null,
    ciNumber: '1000003',
    ciExtension: CiExtension.CB,
    email: 'adminsucursal2@sagy.test',
    phone: '70000003',
    address: 'Av. Heroínas #300, Cochabamba',
    role: Role.BRANCH_ADMIN,
    locationCode: 'SUC-B',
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
    locationCode: 'SUC-A',
  },
  {
    username: 'vendedor2',
    firstName: 'Luis',
    lastName: 'Fernández',
    secondLastName: null,
    ciNumber: '1000005',
    ciExtension: CiExtension.CB,
    email: 'vendedor2@sagy.test',
    phone: '70000005',
    address: 'Av. América #500, Cochabamba',
    role: Role.SELLER,
    locationCode: 'SUC-B',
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
    locationCode: 'ALM-A',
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
