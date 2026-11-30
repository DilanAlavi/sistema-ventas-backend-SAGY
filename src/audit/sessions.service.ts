import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SessionEndReason } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import type { RequestContext } from '../common/types/auth-user';

/** Frecuencia mínima para actualizar "última actividad" (evita escribir en cada request) */
const TOUCH_INTERVAL_MS = 60_000;
/** Cada cuánto se cierran automáticamente las sesiones abandonadas */
const CLEANUP_INTERVAL_MS = 10 * 60_000;

/**
 * Ciclo de vida de las sesiones: hora de entrada, última actividad y salida.
 */
@Injectable()
export class SessionsService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionsService.name);
  private cleanupTimer?: NodeJS.Timeout;
  private lastCleanupAt = 0;

  readonly inactivityMinutes: number;
  readonly maxSessionHours: number;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.inactivityMinutes = Number(
      config.get('SESSION_INACTIVITY_MINUTES', 240),
    );
    this.maxSessionHours = Number(config.get('JWT_EXPIRES_HOURS', 12));
  }

  onModuleInit() {
    this.cleanupTimer = setInterval(() => {
      this.closeStaleSessions().catch((e) =>
        this.logger.error('Error cerrando sesiones inactivas', e),
      );
    }, CLEANUP_INTERVAL_MS);
  }

  onModuleDestroy() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  create(userId: string, ctx: RequestContext) {
    return this.prisma.userSession.create({
      data: { userId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent },
    });
  }

  findActive(sessionId: string) {
    return this.prisma.userSession.findUnique({
      where: { id: sessionId },
      include: {
        user: {
          select: {
            id: true,
            username: true,
            role: true,
            locationId: true,
            isActive: true,
          },
        },
      },
    });
  }

  isInactive(lastActivityAt: Date) {
    return (
      Date.now() - lastActivityAt.getTime() > this.inactivityMinutes * 60_000
    );
  }

  /** Actualiza "última actividad" como máximo una vez por minuto */
  async touch(sessionId: string, lastActivityAt: Date) {
    if (Date.now() - lastActivityAt.getTime() < TOUCH_INTERVAL_MS) return;
    await this.prisma.userSession.update({
      where: { id: sessionId },
      data: { lastActivityAt: new Date() },
    });
  }

  /**
   * Cierra una sesión. Para inactividad, la hora de salida real es
   * la última actividad registrada.
   */
  end(sessionId: string, reason: SessionEndReason, endedAt?: Date) {
    return this.prisma.userSession.updateMany({
      where: { id: sessionId, endedAt: null },
      data: { endedAt: endedAt ?? new Date(), endReason: reason },
    });
  }

  /** Cierra todas las sesiones abiertas de un usuario (ej: al desactivarlo) */
  endAllForUser(userId: string, reason: SessionEndReason) {
    return this.prisma.userSession.updateMany({
      where: { userId, endedAt: null },
      data: { endedAt: new Date(), endReason: reason },
    });
  }

  /**
   * Cierra las sesiones abandonadas (navegador cerrado sin "Cerrar sesión"):
   *  - sin actividad por más del límite → INACTIVITY (salida = última actividad)
   *  - más largas que la duración máxima → EXPIRED
   */
  async closeStaleSessions() {
    // Como máximo una vez por minuto (se llama al consultar sesiones)
    if (Date.now() - this.lastCleanupAt < TOUCH_INTERVAL_MS) return;
    this.lastCleanupAt = Date.now();

    const [inactive, expired] = await Promise.all([
      this.prisma.$executeRaw`
      UPDATE "user_sessions"
      SET "ended_at" = "last_activity_at",
          "end_reason" = 'INACTIVITY'::"SessionEndReason"
      WHERE "ended_at" IS NULL
        AND "last_activity_at" < now() - make_interval(mins => ${this.inactivityMinutes}::int)`,
      this.prisma.$executeRaw`
      UPDATE "user_sessions"
      SET "ended_at" = "started_at" + make_interval(hours => ${this.maxSessionHours}::int),
          "end_reason" = 'EXPIRED'::"SessionEndReason"
      WHERE "ended_at" IS NULL
        AND "started_at" < now() - make_interval(hours => ${this.maxSessionHours}::int)`,
    ]);

    if (inactive + expired > 0) {
      this.logger.log(
        `Sesiones cerradas automáticamente: ${inactive} por inactividad, ${expired} expiradas`,
      );
    }
  }
}
