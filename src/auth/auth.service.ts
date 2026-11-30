import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { SessionEndReason } from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import { SessionsService } from '../audit/sessions.service';
import type {
  AuthUser,
  JwtPayload,
  RequestContext,
} from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { publicUserSelect } from '../users/user.select';
import { LoginDto } from './dto/login.dto';

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;
const INVALID_CREDENTIALS = 'Usuario o contraseña incorrectos';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly sessions: SessionsService,
    private readonly audit: AuditService,
  ) {}

  async login(dto: LoginDto, ctx: RequestContext) {
    const user = await this.prisma.user.findUnique({
      where: { username: dto.username },
    });

    if (!user) {
      await this.audit.log({
        action: AuditAction.LOGIN_FAILED,
        details: { username: dto.username, reason: 'USER_NOT_FOUND' },
        ctx,
      });
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    const base = {
      userId: user.id,
      locationId: user.locationId,
      entity: 'User',
      entityId: user.id,
      ctx,
    };

    if (!user.isActive) {
      await this.audit.log({
        ...base,
        action: AuditAction.LOGIN_FAILED,
        details: { reason: 'USER_INACTIVE' },
      });
      throw new UnauthorizedException(
        'Tu usuario está desactivado. Contacta al administrador.',
      );
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      const minutes = Math.ceil(
        (user.lockedUntil.getTime() - Date.now()) / 60_000,
      );
      await this.audit.log({
        ...base,
        action: AuditAction.LOGIN_FAILED,
        details: { reason: 'ACCOUNT_LOCKED' },
      });
      throw new UnauthorizedException(
        `Cuenta bloqueada por intentos fallidos. Intenta de nuevo en ${minutes} minuto(s).`,
      );
    }

    const validPassword = await bcrypt.compare(dto.password, user.passwordHash);
    if (!validPassword) {
      const attempts = user.failedLoginAttempts + 1;
      const lock = attempts >= MAX_FAILED_ATTEMPTS;
      await this.prisma.user.update({
        where: { id: user.id },
        data: lock
          ? {
              failedLoginAttempts: 0,
              lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000),
            }
          : { failedLoginAttempts: attempts },
      });
      await this.audit.log({
        ...base,
        action: AuditAction.LOGIN_FAILED,
        details: { reason: 'WRONG_PASSWORD', attempt: attempts },
      });
      if (lock) {
        await this.audit.log({
          ...base,
          action: AuditAction.ACCOUNT_LOCKED,
          details: { minutes: LOCK_MINUTES },
        });
        throw new UnauthorizedException(
          `Demasiados intentos fallidos. Tu cuenta quedó bloqueada ${LOCK_MINUTES} minutos.`,
        );
      }
      throw new UnauthorizedException(INVALID_CREDENTIALS);
    }

    const session = await this.sessions.create(user.id, ctx);
    const profile = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLoginAt: new Date(),
      },
      select: publicUserSelect,
    });

    await this.audit.log({
      ...base,
      sessionId: session.id,
      action: AuditAction.LOGIN,
    });

    const payload: JwtPayload = { sub: user.id, sid: session.id };
    return {
      accessToken: await this.jwt.signAsync(payload),
      user: profile,
    };
  }

  async logout(user: AuthUser, ctx: RequestContext) {
    await this.sessions.end(user.sessionId, SessionEndReason.MANUAL);
    await this.audit.logFor(user, ctx, { action: AuditAction.LOGOUT });
    return { message: 'Sesión cerrada' };
  }

  me(user: AuthUser) {
    return this.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
      select: publicUserSelect,
    });
  }
}
