import { Prisma } from '@prisma/client';

/** Campos públicos de un usuario (nunca incluye la contraseña) */
export const publicUserSelect = {
  id: true,
  username: true,
  firstName: true,
  lastName: true,
  secondLastName: true,
  ciNumber: true,
  ciComplement: true,
  ciExtension: true,
  email: true,
  phone: true,
  address: true,
  role: true,
  isActive: true,
  lastLoginAt: true,
  lockedUntil: true,
  createdAt: true,
  updatedAt: true,
  locationId: true,
  location: { select: { id: true, code: true, name: true, type: true } },
  createdBy: {
    select: { id: true, username: true, firstName: true, lastName: true },
  },
} satisfies Prisma.UserSelect;

export type PublicUser = Prisma.UserGetPayload<{
  select: typeof publicUserSelect;
}>;
