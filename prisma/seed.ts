/**
 * Seed de datos iniciales (staging).
 * Es idempotente: se puede ejecutar varias veces sin duplicar datos.
 *   npm run prisma:seed
 */
import { CiExtension, LocationType, PrismaClient, Role } from '@prisma/client';
import * as bcrypt from 'bcryptjs';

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
