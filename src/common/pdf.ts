/** Piezas comunes de los comprobantes en PDF (tamaño carta, margen 40) */
export type Amount = { toString(): string };

export interface PdfCompany {
  name: string;
  address: string | null;
  phone: string | null;
  logo: string | null;
}

export const PDF_BLUE = '#1e3a8a';

export const money = (v: Amount) =>
  Number(v.toString()).toLocaleString('es-BO', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

export const dateTime = (d: Date) =>
  new Intl.DateTimeFormat('es-BO', {
    timeZone: 'America/La_Paz',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);

/** Empresa a la izquierda; tipo de documento y número a la derecha */
export function drawHeader(
  doc: PDFKit.PDFDocument,
  company: PdfCompany,
  document: { title: string; number: string; subtitle: string },
) {
  let x = 40;
  if (company.logo) {
    try {
      const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(company.logo);
      if (m) {
        doc.image(Buffer.from(m[2], 'base64'), 40, 40, { fit: [56, 56] });
        x = 106;
      }
    } catch {
      /* logo no compatible: se omite */
    }
  }
  doc
    .fillColor(PDF_BLUE)
    .font('Helvetica-Bold')
    .fontSize(16)
    .text(company.name, x, 42, { width: 260 });
  doc.fillColor('#444').font('Helvetica').fontSize(9);
  if (company.address) doc.text(company.address, x, doc.y + 2, { width: 260 });
  if (company.phone)
    doc.text(`Tel.: ${company.phone}`, x, doc.y + 1, { width: 260 });

  const rx = doc.page.width - 260;
  const options = { width: 220, align: 'right' as const };
  doc
    .fillColor(PDF_BLUE)
    .font('Helvetica-Bold')
    .fontSize(15)
    .text(document.title, rx, 42, options);
  doc
    .fillColor('#111')
    .fontSize(12)
    .text(document.number, rx, doc.y + 2, options);
  doc
    .font('Helvetica')
    .fontSize(9)
    .fillColor('#444')
    .text(document.subtitle, rx, doc.y + 2, options);
}
