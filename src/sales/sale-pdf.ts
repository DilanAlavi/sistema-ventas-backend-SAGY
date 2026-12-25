import PDFDocument from 'pdfkit';
import { dayOf } from '../common/dates';
import { saleNumber } from './numbers';

interface PdfSale {
  number: number;
  createdAt: Date;
  zoneName: string;
  customerName: string;
  customerDocument: string | null;
  priceListName: string;
  total: { toString(): string };
  paid: { toString(): string };
  change: { toString(): string };
  creditAmount: { toString(): string };
  dueDate: Date | null;
  status: string;
  cancelReason: string | null;
  cancelledAt: Date | null;
  location: { name: string };
  seller: { firstName: string; lastName: string };
  cancelledBy: { firstName: string; lastName: string } | null;
  items: {
    productCode: string;
    productName: string;
    presentationName: string;
    units: number;
    quantity: number;
    unitPrice: { toString(): string };
    subtotal: { toString(): string };
  }[];
}

interface PdfCompany {
  name: string;
  address: string | null;
  phone: string | null;
  logo: string | null;
}

const money = (v: { toString(): string }) =>
  Number(v.toString()).toLocaleString('es-BO', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

const dateTime = (d: Date) =>
  new Intl.DateTimeFormat('es-BO', {
    timeZone: 'America/La_Paz',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);

/** Nota de venta en PDF (tamaño carta) */
export function buildSalePdf(
  sale: PdfSale,
  company: PdfCompany,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 40,
      info: { Title: `Nota de venta ${saleNumber(sale.number)}` },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 40;
    const right = doc.page.width - 40;
    const width = right - left;
    const blue = '#1e3a8a';

    // ─── Encabezado ───
    let x = left;
    if (company.logo) {
      try {
        const m = /^data:image\/(png|jpeg);base64,(.+)$/.exec(company.logo);
        if (m) {
          doc.image(Buffer.from(m[2], 'base64'), left, 40, { fit: [56, 56] });
          x = left + 66;
        }
      } catch {
        /* logo no compatible: se omite */
      }
    }
    doc
      .fillColor(blue)
      .font('Helvetica-Bold')
      .fontSize(16)
      .text(company.name, x, 42, { width: 280 });
    doc.fillColor('#444').font('Helvetica').fontSize(9);
    if (company.address)
      doc.text(company.address, x, doc.y + 2, { width: 280 });
    if (company.phone)
      doc.text(`Tel.: ${company.phone}`, x, doc.y + 1, { width: 280 });

    doc
      .fillColor(blue)
      .font('Helvetica-Bold')
      .fontSize(15)
      .text('NOTA DE VENTA', right - 200, 42, { width: 200, align: 'right' });
    doc
      .fillColor('#111')
      .fontSize(12)
      .text(saleNumber(sale.number), right - 200, doc.y + 2, {
        width: 200,
        align: 'right',
      });
    doc.font('Helvetica').fontSize(9).fillColor('#444');
    doc.text(dateTime(sale.createdAt), right - 200, doc.y + 2, {
      width: 200,
      align: 'right',
    });
    doc.text(
      `${sale.location.name} · zona ${sale.zoneName}`,
      right - 200,
      doc.y + 1,
      { width: 200, align: 'right' },
    );

    // ─── Cliente ───
    const boxTop = 118;
    doc
      .roundedRect(left, boxTop, width, 52, 6)
      .lineWidth(0.8)
      .strokeColor('#cbd5e1')
      .stroke();
    const label = (t: string, lx: number, ly: number) =>
      doc.font('Helvetica').fontSize(8).fillColor('#64748b').text(t, lx, ly);
    const value = (t: string, lx: number, ly: number, w: number) =>
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .fillColor('#111')
        .text(t, lx, ly, { width: w, ellipsis: true });
    label('CLIENTE', left + 12, boxTop + 9);
    value(sale.customerName, left + 12, boxTop + 20, 250);
    label('CI / NIT', left + 280, boxTop + 9);
    value(sale.customerDocument ?? '—', left + 280, boxTop + 20, 100);
    label('TIPO DE CLIENTE', left + 390, boxTop + 9);
    value(sale.priceListName, left + 390, boxTop + 20, 140);
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#64748b')
      .text(
        `Vendedor: ${sale.seller.firstName} ${sale.seller.lastName}`,
        left + 12,
        boxTop + 36,
      );

    // ─── Detalle ───
    const cols = [
      { title: 'CANT.', w: 45, align: 'center' as const },
      { title: 'PRESENTACIÓN', w: 95, align: 'left' as const },
      {
        title: 'DESCRIPCIÓN',
        w: width - 45 - 95 - 80 - 90,
        align: 'left' as const,
      },
      { title: 'P. UNIT. (Bs)', w: 80, align: 'right' as const },
      { title: 'SUBTOTAL (Bs)', w: 90, align: 'right' as const },
    ];
    let y = boxTop + 68;
    const header = () => {
      doc.rect(left, y, width, 20).fill(blue);
      let cx = left;
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#fff');
      for (const c of cols) {
        doc.text(c.title, cx + 6, y + 6, { width: c.w - 12, align: c.align });
        cx += c.w;
      }
      y += 20;
    };
    header();

    sale.items.forEach((item, i) => {
      const desc = `${item.productName}\n${item.productCode}`;
      doc.font('Helvetica').fontSize(9);
      const h = Math.max(
        26,
        doc.heightOfString(desc, { width: cols[2].w - 12 }) + 10,
      );
      if (y + h > doc.page.height - 150) {
        doc.addPage();
        y = 40;
        header();
      }
      if (i % 2 === 1) doc.rect(left, y, width, h).fill('#f1f5f9');
      let cx = left;
      const cells = [
        String(item.quantity),
        `${item.presentationName}${item.units > 1 ? ` (${item.units})` : ''}`,
        desc,
        money(item.unitPrice),
        money(item.subtotal),
      ];
      cells.forEach((text, ci) => {
        doc
          .font(ci === 4 ? 'Helvetica-Bold' : 'Helvetica')
          .fontSize(9)
          .fillColor('#111')
          .text(text, cx + 6, y + 6, {
            width: cols[ci].w - 12,
            align: cols[ci].align,
          });
        cx += cols[ci].w;
      });
      y += h;
    });
    doc
      .moveTo(left, y)
      .lineTo(right, y)
      .lineWidth(0.8)
      .strokeColor('#cbd5e1')
      .stroke();

    // ─── Totales ───
    y += 12;
    const totalRow = (t: string, v: string, bold = false, size = 10) => {
      doc
        .font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(size)
        .fillColor(bold ? blue : '#111');
      doc.text(t, right - 260, y, { width: 150, align: 'right' });
      doc.text(v, right - 105, y, { width: 105, align: 'right' });
      y += size + 8;
    };
    totalRow('TOTAL Bs', money(sale.total), true, 14);
    totalRow('Recibido (efectivo)', money(sale.paid));
    totalRow('Cambio', money(sale.change));
    if (Number(sale.creditAmount.toString()) > 0 && sale.dueDate) {
      const [yy, mm, dd] = dayOf(sale.dueDate).split('-');
      totalRow('A CRÉDITO Bs', money(sale.creditAmount), true, 11);
      totalRow('Vence', `${dd}/${mm}/${yy}`);
      if (sale.status !== 'CANCELLED') {
        const sy = Math.max(y + 40, doc.page.height - 120);
        doc
          .moveTo(left + 30, sy)
          .lineTo(left + 230, sy)
          .lineWidth(0.8)
          .strokeColor('#94a3b8')
          .stroke();
        doc.font('Helvetica').fontSize(9).fillColor('#444');
        doc.text('Recibí conforme y me comprometo a pagar', left + 30, sy + 5, {
          width: 200,
          align: 'center',
        });
      }
    }

    // ─── Anulada ───
    if (sale.status === 'CANCELLED') {
      doc.save();
      doc.rotate(-25, { origin: [doc.page.width / 2, 400] });
      doc
        .font('Helvetica-Bold')
        .fontSize(90)
        .fillColor('#dc2626')
        .opacity(0.18)
        .text('ANULADA', 60, 360, {
          width: doc.page.width - 120,
          align: 'center',
        });
      doc.restore();
      doc.opacity(1);
      y += 10;
      doc
        .font('Helvetica-Bold')
        .fontSize(10)
        .fillColor('#dc2626')
        .text('VENTA ANULADA', left, y);
      doc
        .font('Helvetica')
        .fontSize(9)
        .fillColor('#444')
        .text(
          `Motivo: ${sale.cancelReason ?? '—'}${sale.cancelledBy ? ` · por ${sale.cancelledBy.firstName} ${sale.cancelledBy.lastName}` : ''}${sale.cancelledAt ? ` · ${dateTime(sale.cancelledAt)}` : ''}`,
          left,
          doc.y + 2,
          { width },
        );
    }

    // ─── Pie ───
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor('#94a3b8')
      .text(
        'Documento sin valor fiscal · Gracias por su compra',
        left,
        doc.page.height - 50,
        { width, align: 'center' },
      );

    doc.end();
  });
}
