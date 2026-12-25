import { StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import type { PrismaService } from '../prisma/prisma.service';
import type { PdfCompany } from './pdf';

/** Datos de la empresa para el encabezado de los PDF */
export async function pdfCompany(prisma: PrismaService): Promise<PdfCompany> {
  const c = await prisma.company.findUnique({ where: { id: 1 } });
  return {
    name: c?.name ?? 'SAGY',
    address: c?.address ?? null,
    phone: c?.phone ?? null,
    logo: c?.logo ?? null,
  };
}

export function sendPdf(res: Response, name: string, buffer: Buffer) {
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Disposition': `attachment; filename="${name}.pdf"`,
    'Access-Control-Expose-Headers': 'Content-Disposition',
  });
  return new StreamableFile(buffer);
}
