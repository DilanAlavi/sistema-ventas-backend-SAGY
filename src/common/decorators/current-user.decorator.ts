import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type {
  AuthenticatedRequest,
  AuthUser,
  RequestContext,
} from '../types/auth-user';

/** Inyecta el usuario autenticado */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser =>
    ctx.switchToHttp().getRequest<AuthenticatedRequest>().user,
);

/** Inyecta IP y navegador del cliente (para auditoría) */
export const ReqContext = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): RequestContext => {
    const req = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    return {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent']?.slice(0, 500),
    };
  },
);
