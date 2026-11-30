import { Role } from '@prisma/client';
import type { Request } from 'express';

/** Usuario autenticado que se adjunta a cada request */
export interface AuthUser {
  id: string;
  username: string;
  role: Role;
  locationId: string;
  sessionId: string;
}

export interface JwtPayload {
  sub: string;
  sid: string;
}

export interface AuthenticatedRequest extends Request {
  user: AuthUser;
}

/** Datos del cliente para la auditoría */
export interface RequestContext {
  ipAddress?: string;
  userAgent?: string;
}
