import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService, TokenExpiredError } from '@nestjs/jwt';
import { SessionEndReason } from '@prisma/client';
import { SessionsService } from '../audit/sessions.service';
import { IS_PUBLIC_KEY } from '../common/decorators/public.decorator';
import type {
  AuthenticatedRequest,
  JwtPayload,
} from '../common/types/auth-user';

/** Códigos que el frontend usa para mostrar el motivo del cierre de sesión */
export const AuthErrorCode = {
  NO_TOKEN: 'NO_TOKEN',
  INVALID_TOKEN: 'INVALID_TOKEN',
  SESSION_EXPIRED: 'SESSION_EXPIRED',
  SESSION_INACTIVE: 'SESSION_INACTIVE',
  SESSION_ENDED: 'SESSION_ENDED',
  USER_INACTIVE: 'USER_INACTIVE',
} as const;

function unauthorized(code: string, message: string) {
  return new UnauthorizedException({ statusCode: 401, code, message });
}

/**
 * Guard global: valida el token, que la sesión siga abierta,
 * que no haya pasado el tiempo de inactividad y que el usuario esté activo.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwt: JwtService,
    private readonly sessions: SessionsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const [type, token] = req.headers.authorization?.split(' ') ?? [];
    if (type !== 'Bearer' || !token) {
      throw unauthorized(AuthErrorCode.NO_TOKEN, 'Debes iniciar sesión');
    }

    let payload: JwtPayload;
    try {
      payload = await this.jwt.verifyAsync<JwtPayload>(token);
    } catch (e) {
      if (e instanceof TokenExpiredError) {
        const expired = this.jwt.decode<JwtPayload | null>(token);
        if (expired?.sid) {
          await this.sessions.end(expired.sid, SessionEndReason.EXPIRED);
        }
        throw unauthorized(
          AuthErrorCode.SESSION_EXPIRED,
          'Tu sesión expiró. Vuelve a iniciar sesión.',
        );
      }
      throw unauthorized(AuthErrorCode.INVALID_TOKEN, 'Sesión no válida');
    }

    const session = await this.sessions.findActive(payload.sid);
    if (!session || session.userId !== payload.sub) {
      throw unauthorized(AuthErrorCode.INVALID_TOKEN, 'Sesión no válida');
    }
    if (session.endedAt) {
      throw unauthorized(
        AuthErrorCode.SESSION_ENDED,
        'Tu sesión fue cerrada. Vuelve a iniciar sesión.',
      );
    }
    if (!session.user.isActive) {
      await this.sessions.end(session.id, SessionEndReason.FORCED);
      throw unauthorized(
        AuthErrorCode.USER_INACTIVE,
        'Tu usuario fue desactivado. Contacta al administrador.',
      );
    }
    if (this.sessions.isInactive(session.lastActivityAt)) {
      await this.sessions.end(
        session.id,
        SessionEndReason.INACTIVITY,
        session.lastActivityAt,
      );
      throw unauthorized(
        AuthErrorCode.SESSION_INACTIVE,
        'Tu sesión se cerró por inactividad. Vuelve a iniciar sesión.',
      );
    }

    await this.sessions.touch(session.id, session.lastActivityAt);

    req.user = {
      id: session.user.id,
      username: session.user.username,
      role: session.user.role,
      locationId: session.user.locationId,
      sessionId: session.id,
    };
    return true;
  }
}
