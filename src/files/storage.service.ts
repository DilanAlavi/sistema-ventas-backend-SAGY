import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

export type Bucket = 'product-images' | 'purchase-files';

const TIMEOUT_MS = 20_000;
/** Las fotos de producto se reutilizan (así el navegador las guarda en caché) */
const LIFETIME_S: Record<Bucket, number> = {
  'product-images': 24 * 3600,
  'purchase-files': 15 * 60,
};

/**
 * Supabase Storage con la service key. La clave solo vive en el servidor:
 * el navegador recibe direcciones firmadas que vencen.
 */
@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly signed = new Map<string, { url: string; until: number }>();
  /** Si Storage no responde, no se le espera en cada pantalla */
  private pausedUntil = 0;

  private get base() {
    const url = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
    return url ? `${url}/storage/v1` : null;
  }
  private get key() {
    return process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || null;
  }
  get configured() {
    return !!this.base && !!this.key;
  }

  private request(path: string, init: RequestInit, timeout = TIMEOUT_MS) {
    return fetch(`${this.base}${path}`, {
      ...init,
      headers: {
        ...(init.headers as Record<string, string>),
        apikey: this.key!,
        Authorization: `Bearer ${this.key}`,
      },
      signal: AbortSignal.timeout(timeout),
    });
  }

  async upload(bucket: Bucket, path: string, body: Buffer, mimeType: string) {
    if (!this.configured)
      throw new ServiceUnavailableException(
        'Falta configurar las fotos en el servidor (SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY)',
      );
    let error: unknown;
    try {
      const res = await this.request(`/object/${bucket}/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': mimeType, 'Cache-Control': 'max-age=86400' },
        body: new Uint8Array(body),
      });
      if (res.ok) return;
      error = `${res.status} ${(await res.text()).slice(0, 300)}`;
    } catch (e) {
      error = e;
    }
    this.logger.error(`No se pudo subir a ${bucket}`, error);
    throw new ServiceUnavailableException(
      'No se pudo guardar el archivo en Supabase. Intenta de nuevo',
    );
  }

  /** Quita un archivo que se subió pero no se llegó a registrar */
  async discard(bucket: Bucket, paths: string[]) {
    try {
      await this.request(`/object/${bucket}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: paths }),
      });
    } catch (e) {
      this.logger.warn(`Quedaron archivos sin registrar en ${bucket}`, e);
    }
  }

  /** Direcciones temporales. Si Storage falla, la pantalla se ve sin fotos */
  async sign(bucket: Bucket, paths: string[]): Promise<Map<string, string>> {
    const now = Date.now();
    const out = new Map<string, string>();
    const missing: string[] = [];
    for (const path of new Set(paths)) {
      const hit = this.signed.get(`${bucket}/${path}`);
      if (hit && hit.until > now) out.set(path, hit.url);
      else missing.push(path);
    }
    if (!missing.length || !this.configured || now < this.pausedUntil)
      return out;
    try {
      const expiresIn = LIFETIME_S[bucket];
      const res = await this.request(
        `/object/sign/${bucket}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expiresIn, paths: missing }),
        },
        5_000,
      );
      if (!res.ok) throw new Error(`${res.status} ${await res.text()}`);
      const rows = (await res.json()) as {
        path: string;
        signedURL: string | null;
      }[];
      if (this.signed.size > 20_000) this.signed.clear();
      for (const r of rows) {
        if (!r.signedURL) continue;
        const url = `${this.base}${r.signedURL}`;
        out.set(r.path, url);
        // Se deja de reutilizar a la mitad: la que se entrega nunca está por vencer
        this.signed.set(`${bucket}/${r.path}`, {
          url,
          until: now + expiresIn * 500,
        });
      }
    } catch (e) {
      this.pausedUntil = now + 30_000;
      this.logger.error(`No se pudieron firmar fotos de ${bucket}`, e);
    }
    return out;
  }
}
