import { Injectable } from '@nestjs/common';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';

/** Configuración general del sistema (clave → valor) */
export const SETTING_DEFAULTS = {
  /** Las ventas descuentan stock (apagado hasta confirmar el inventario real) */
  deductStockOnSale: false,
} as const;

export type SettingKey = keyof typeof SETTING_DEFAULTS;
export type Settings = {
  -readonly [K in SettingKey]: (typeof SETTING_DEFAULTS)[K] | boolean;
};

@Injectable()
export class SettingsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async all(): Promise<Settings> {
    const rows = await this.prisma.appSetting.findMany();
    const values: Record<string, unknown> = { ...SETTING_DEFAULTS };
    for (const r of rows)
      if (r.key in SETTING_DEFAULTS) values[r.key] = r.value;
    return values as Settings;
  }

  async get<K extends SettingKey>(key: K): Promise<Settings[K]> {
    const row = await this.prisma.appSetting.findUnique({ where: { key } });
    return (row?.value ?? SETTING_DEFAULTS[key]) as Settings[K];
  }

  async set(
    actor: AuthUser,
    key: SettingKey,
    value: boolean,
    ctx: RequestContext,
  ) {
    const before = await this.get(key);
    await this.prisma.appSetting.upsert({
      where: { key },
      update: { value: value },
      create: { key, value: value },
    });
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.SETTINGS_UPDATED,
      entity: 'Settings',
      entityId: key,
      details: {
        target: key,
        before: { [key]: before },
        after: { [key]: value },
      },
    });
    return this.all();
  }
}
