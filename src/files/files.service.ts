import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FileKind, Prisma, Role, type StoredFile } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditAction } from '../audit/audit-actions';
import { AuditService } from '../audit/audit.service';
import type { AuthUser, RequestContext } from '../common/types/auth-user';
import { PrismaService } from '../prisma/prisma.service';
import { paymentNumber, purchaseNumber } from '../purchases/purchase-math';
import { IMAGE_MAX, PDF_MAX, detectType, extensionOf } from './file-type';
import { StorageService, type Bucket } from './storage.service';

const MAX_PER_OWNER = 12;
const OWNER = {
  PRODUCT_IMAGE: 'productId',
  PURCHASE_INVOICE: 'purchaseId',
  PURCHASE_GOODS: 'purchaseId',
  PAYMENT_RECEIPT: 'paymentId',
} as const satisfies Record<FileKind, 'productId' | 'purchaseId' | 'paymentId'>;
const bucketOf = (kind: FileKind): Bucket =>
  kind === FileKind.PRODUCT_IMAGE ? 'product-images' : 'purchase-files';

type Upload = Pick<Express.Multer.File, 'buffer' | 'originalname'>;

/** Fotos de productos y compras, y comprobantes de pago */
@Injectable()
export class FilesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  // ───────────────────────────── Permisos ─────────────────────────────

  /** Comprueba que exista y que el usuario pueda usarlo; devuelve su nombre */
  private async owner(
    actor: AuthUser,
    kind: FileKind,
    id: string,
    write: boolean,
  ): Promise<string> {
    const isAdmin = actor.role === Role.ADMIN;
    const canManage = isAdmin || actor.role === Role.INVENTORY;
    if (kind === FileKind.PRODUCT_IMAGE) {
      if (write && !canManage)
        throw new ForbiddenException('No puedes cambiar fotos de productos');
      const p = await this.prisma.product.findUnique({
        where: { id },
        select: { code: true, name: true },
      });
      if (!p) throw new NotFoundException('Producto no encontrado');
      return `${p.code} · ${p.name}`;
    }
    if (kind === FileKind.PAYMENT_RECEIPT) {
      if (!isAdmin)
        throw new ForbiddenException('Solo el Administrador ve los pagos');
      const p = await this.prisma.supplierPayment.findUnique({
        where: { id },
        select: { number: true },
      });
      if (!p) throw new NotFoundException('Pago no encontrado');
      return paymentNumber(p.number);
    }
    if (!canManage) throw new ForbiddenException('No puedes ver las compras');
    const p = await this.prisma.purchase.findUnique({
      where: { id },
      select: { number: true, locationId: true },
    });
    if (!p || (!isAdmin && p.locationId !== actor.locationId))
      throw new NotFoundException('Compra no encontrada');
    return purchaseNumber(p.number);
  }

  // ───────────────────────────── Consultas ─────────────────────────────

  async list(actor: AuthUser, kind: FileKind, ownerId: string) {
    await this.owner(actor, kind, ownerId, false);
    const files = await this.prisma.storedFile.findMany({
      where: {
        kind,
        [OWNER[kind]]: ownerId,
        deletedAt: null,
        // La factura muestra costos: Inventario solo ve la que subió
        ...(kind === FileKind.PURCHASE_INVOICE && actor.role !== Role.ADMIN
          ? { userId: actor.id }
          : {}),
      },
      include: {
        user: { select: { id: true, firstName: true, lastName: true } },
      },
      orderBy: [{ isMain: 'desc' }, { createdAt: 'asc' }],
    });
    return {
      configured: this.storage.configured,
      files: await this.present(files),
    };
  }

  /** Miniatura de la foto principal de cada producto */
  async mainImages(productIds: string[]): Promise<Map<string, string>> {
    if (!productIds.length || !this.storage.configured) return new Map();
    const files = await this.prisma.storedFile.findMany({
      where: { productId: { in: productIds }, isMain: true, deletedAt: null },
      select: { productId: true, path: true, thumbPath: true },
    });
    const urls = await this.storage.sign(
      'product-images',
      files.map((f) => f.thumbPath ?? f.path),
    );
    return new Map(
      files.flatMap((f) => {
        const url = urls.get(f.thumbPath ?? f.path);
        return url ? [[f.productId!, url] as [string, string]] : [];
      }),
    );
  }

  /** Agrega `imageUrl` a una lista de productos */
  async withImages<T extends { id: string }>(products: T[]) {
    const images = await this.mainImages(products.map((p) => p.id));
    return products.map((p) => ({ ...p, imageUrl: images.get(p.id) ?? null }));
  }

  private async present<
    T extends StoredFile & { user?: { firstName: string; lastName: string } },
  >(files: T[]) {
    if (!files.length) return [];
    const urls = await this.storage.sign(
      bucketOf(files[0].kind),
      files.flatMap((f) => (f.thumbPath ? [f.path, f.thumbPath] : [f.path])),
    );
    return files.map((f) => ({
      id: f.id,
      kind: f.kind,
      name: f.name,
      mimeType: f.mimeType,
      size: f.size,
      isMain: f.isMain,
      createdAt: f.createdAt,
      user: f.user ?? null,
      url: urls.get(f.path) ?? null,
      thumbUrl:
        (f.thumbPath ? urls.get(f.thumbPath) : null) ??
        (f.mimeType === 'application/pdf' ? null : (urls.get(f.path) ?? null)),
    }));
  }

  // ───────────────────────────── Subir ─────────────────────────────

  async upload(
    actor: AuthUser,
    kind: FileKind,
    ownerId: string,
    file: Upload | undefined,
    thumb: Upload | undefined,
    ctx: RequestContext,
  ) {
    if (!file) throw new BadRequestException('Elige un archivo');
    const target = await this.owner(actor, kind, ownerId, true);
    const type = detectType(file.buffer);
    const isPdf = type === 'application/pdf';
    if (!type || (isPdf && kind === FileKind.PRODUCT_IMAGE))
      throw new BadRequestException(
        kind === FileKind.PRODUCT_IMAGE
          ? 'La foto debe ser JPG, PNG o WebP'
          : 'El archivo debe ser JPG, PNG, WebP o PDF',
      );
    if (isPdf && file.buffer.length > PDF_MAX)
      throw new BadRequestException('El PDF puede pesar hasta 3 MB');
    if (!isPdf && file.buffer.length > IMAGE_MAX)
      throw new BadRequestException('La foto puede pesar hasta 300 KB');
    const thumbType = thumb ? detectType(thumb.buffer) : null;
    if (
      thumb &&
      (!thumbType ||
        thumbType === 'application/pdf' ||
        thumb.buffer.length > IMAGE_MAX)
    )
      throw new BadRequestException('La miniatura no es válida');

    const bucket = bucketOf(kind);
    const base = `${ownerId}/${randomUUID()}`;
    const path = `${base}.${extensionOf(type)}`;
    const thumbPath =
      thumb && thumbType ? `${base}-mini.${extensionOf(thumbType)}` : null;
    await this.storage.upload(bucket, path, file.buffer, type);
    let saved: StoredFile;
    try {
      if (thumb && thumbPath)
        await this.storage.upload(bucket, thumbPath, thumb.buffer, thumbType!);
      saved = await this.prisma.$transaction(async (tx) => {
        await this.lockOwner(tx, kind, ownerId);
        const active = {
          [OWNER[kind]]: ownerId,
          kind,
          deletedAt: null,
        } satisfies Prisma.StoredFileWhereInput;
        const count = await tx.storedFile.count({ where: active });
        if (count >= MAX_PER_OWNER)
          throw new ConflictException(`Máximo ${MAX_PER_OWNER} archivos`);
        return tx.storedFile.create({
          data: {
            kind,
            [OWNER[kind]]: ownerId,
            path,
            thumbPath,
            name: this.cleanName(file.originalname, extensionOf(type)),
            mimeType: type,
            size: file.buffer.length,
            // La primera foto del producto queda como principal
            isMain: kind === FileKind.PRODUCT_IMAGE && count === 0,
            userId: actor.id,
          },
        });
      });
    } catch (e) {
      await this.storage.discard(
        bucket,
        thumbPath ? [path, thumbPath] : [path],
      );
      throw e;
    }
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.FILE_UPLOADED,
      entity: 'File',
      entityId: saved.id,
      details: { target, kind, name: saved.name, size: saved.size },
    });
    return (await this.present([saved]))[0];
  }

  /** Dos subidas a la vez no deben quedar ambas como foto principal */
  private lockOwner(
    tx: Prisma.TransactionClient,
    kind: FileKind,
    ownerId: string,
  ) {
    return tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${kind}:${ownerId}`}))`;
  }

  private cleanName(raw: string, extension: string) {
    // multer entrega el nombre en latin1: así se recuperan tildes y Ñ
    const name = Buffer.from(raw, 'latin1')
      .toString('utf8')
      .replace(/[^\p{L}\p{N} ._()-]/gu, '')
      .trim()
      .slice(-120);
    return name || `archivo.${extension}`;
  }

  // ───────────────────────────── Principal y borrar ─────────────────────────────

  private async active(actor: AuthUser, id: string) {
    const file = await this.prisma.storedFile.findFirst({
      where: { id, deletedAt: null },
    });
    if (!file) throw new NotFoundException('Archivo no encontrado');
    const ownerId = file[OWNER[file.kind]]!;
    const target = await this.owner(actor, file.kind, ownerId, true);
    return { file, ownerId, target };
  }

  async setMain(actor: AuthUser, id: string) {
    const { file, ownerId } = await this.active(actor, id);
    if (file.kind !== FileKind.PRODUCT_IMAGE)
      throw new BadRequestException('Solo los productos tienen foto principal');
    await this.prisma.$transaction(async (tx) => {
      await this.lockOwner(tx, file.kind, ownerId);
      await tx.storedFile.updateMany({
        where: { productId: ownerId, isMain: true, deletedAt: null },
        data: { isMain: false },
      });
      const { count } = await tx.storedFile.updateMany({
        where: { id, deletedAt: null },
        data: { isMain: true },
      });
      if (!count) throw new NotFoundException('Archivo no encontrado');
    });
    return { ok: true };
  }

  /** Se oculta: el archivo y su registro se conservan */
  async remove(actor: AuthUser, id: string, ctx: RequestContext) {
    const { file, ownerId, target } = await this.active(actor, id);
    if (
      actor.role !== Role.ADMIN &&
      file.purchaseId &&
      file.userId !== actor.id
    )
      throw new ForbiddenException('Solo puedes quitar lo que tú subiste');
    await this.prisma.$transaction(async (tx) => {
      await this.lockOwner(tx, file.kind, ownerId);
      const now = await tx.storedFile.findFirst({
        where: { id, deletedAt: null },
      });
      if (!now) throw new NotFoundException('Archivo no encontrado');
      await tx.storedFile.update({
        where: { id },
        data: { deletedAt: new Date(), deletedById: actor.id, isMain: false },
      });
      if (!now.isMain) return;
      const next = await tx.storedFile.findFirst({
        where: { productId: ownerId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
      });
      if (next)
        await tx.storedFile.update({
          where: { id: next.id },
          data: { isMain: true },
        });
    });
    await this.audit.logFor(actor, ctx, {
      action: AuditAction.FILE_DELETED,
      entity: 'File',
      entityId: id,
      details: { target, kind: file.kind, name: file.name },
    });
    return { ok: true };
  }
}
