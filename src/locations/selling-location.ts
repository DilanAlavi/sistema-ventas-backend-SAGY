import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { LocationType, Role } from '@prisma/client';
import type { AuthUser } from '../common/types/auth-user';
import type { PrismaService } from '../prisma/prisma.service';

/** Sede donde el usuario vende (el Admin puede elegir otra) ya validada */
export async function resolveSellingLocation(
  prisma: PrismaService,
  actor: AuthUser,
  requested?: string,
) {
  if (
    actor.role !== Role.ADMIN &&
    requested &&
    requested !== actor.locationId
  ) {
    throw new ForbiddenException('Solo puedes vender en tu sede');
  }
  const id =
    actor.role === Role.ADMIN
      ? (requested ?? actor.locationId)
      : actor.locationId;
  const location = await prisma.location.findUnique({
    where: { id },
    include: { priceZone: true },
  });
  if (!location || !location.isActive)
    throw new BadRequestException('La sede no existe o está desactivada');
  if (location.type === LocationType.WAREHOUSE)
    throw new BadRequestException('Los almacenes no venden');
  if (!location.priceZone || !location.priceZone.isActive) {
    throw new BadRequestException(
      `${location.name} no tiene zona de precios. Configúrala en Precios → Configuración.`,
    );
  }
  return { ...location, priceZone: location.priceZone };
}
