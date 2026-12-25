import PDFDocument from 'pdfkit';
import {
  type Amount,
  type PdfCompany,
  PDF_BLUE,
  dateTime,
  drawHeader,
  money,
} from '../common/pdf';
import { returnNumber, saleNumber } from './numbers';

interface PdfSale {
  number: number;
  createdAt: Date;
  customerName: string;
  customerDocument: string | null;
  location: { name: string };
}

interface PdfReturn {
  number: number;
  createdAt: Date;
  reason: string;
  total: Amount;
  creditAmount: Amount;
  user: { firstName: string; lastName: string };
  items: {
    quantity: number;
    unitPrice: Amount;
    subtotal: Amount;
    saleItem: {
      productCode: string;
      productName: string;
      presentationName: string;
      units: number;
    };
  }[];
}

/** Comprobante de devolución en PDF (tamaño carta) */
export function buildReturnPdf(
  sale: PdfSale,
  ret: PdfReturn,
  company: PdfCompany,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 40,
      info: { Title: `Devolución ${returnNumber(ret.number)}` },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 40;
    const right = doc.page.width - 40;
    const width = right - left;
    const bottom = doc.page.height - 60;

    drawHeader(doc, company, {
      title: 'DEVOLUCIÓN',
      number: returnNumber(ret.number),
      subtitle: `${dateTime(ret.createdAt)} · ${sale.location.name}`,
    });

    // ─── Venta de origen ───
    let y = 118;
    doc
      .roundedRect(left, y, width, 42, 6)
      .lineWidth(0.8)
      .strokeColor('#cbd5e1')
      .stroke();
    [
      ['CLIENTE', sale.customerName, 0, 215],
      ['CI / NIT', sale.customerDocument ?? '—', 230, 100],
      [
        'VENTA ORIGINAL',
        `${saleNumber(sale.number)} · ${dateTime(sale.createdAt)}`,
        335,
        185,
      ],
    ].forEach(([label, value, dx, w]) => {
      const lx = left + 12 + (dx as number);
      doc.font('Helvetica').fontSize(8).fillColor('#64748b');
      doc.text(label as string, lx, y + 9);
      doc.font('Helvetica-Bold').fontSize(9).fillColor('#111');
      doc.text(value as string, lx, y + 21, {
        width: w as number,
        height: 11,
        ellipsis: true,
      });
    });
    y += 58;

    // ─── Productos devueltos ───
    const cols = [
      { title: 'CANT.', w: 45, align: 'center' as const },
      { title: 'PRESENTACIÓN', w: 95, align: 'left' as const },
      { title: 'DESCRIPCIÓN', w: width - 310, align: 'left' as const },
      { title: 'P. UNIT. (Bs)', w: 80, align: 'right' as const },
      { title: 'SUBTOTAL (Bs)', w: 90, align: 'right' as const },
    ];
    const row = (cells: string[], h: number, color: string, dy: number) => {
      let cx = left;
      doc.fillColor(color);
      cells.forEach((text, i) => {
        doc.text(text, cx + 6, y + dy, {
          width: cols[i].w - 12,
          align: cols[i].align,
        });
        cx += cols[i].w;
      });
      y += h;
    };
    const header = () => {
      doc.rect(left, y, width, 20).fill(PDF_BLUE);
      doc.font('Helvetica-Bold').fontSize(8);
      row(
        cols.map((c) => c.title),
        20,
        '#fff',
        6,
      );
      doc.font('Helvetica').fontSize(9);
    };
    const ensure = (h: number) => {
      if (y + h <= bottom) return false;
      doc.addPage();
      y = 40;
      return true;
    };
    header();
    for (const { saleItem: p, ...i } of ret.items) {
      const desc = `${p.productName}\n${p.productCode}`;
      const h = Math.max(
        26,
        doc.heightOfString(desc, { width: cols[2].w - 12 }) + 10,
      );
      if (ensure(h)) header();
      row(
        [
          String(i.quantity),
          `${p.presentationName}${p.units > 1 ? ` (${p.units})` : ''}`,
          desc,
          money(i.unitPrice),
          money(i.subtotal),
        ],
        h,
        '#111',
        6,
      );
      doc
        .moveTo(left, y)
        .lineTo(right, y)
        .lineWidth(0.5)
        .strokeColor('#cbd5e1')
        .stroke();
    }

    ensure(150);
    y += 12;
    doc.font('Helvetica-Bold').fontSize(14).fillColor(PDF_BLUE);
    doc.text(`TOTAL DEVUELTO Bs ${money(ret.total)}`, left, y, {
      width,
      align: 'right',
    });
    y += 22;
    const credit = Number(ret.creditAmount.toString());
    const cash = Number(ret.total.toString()) - credit;
    doc.font('Helvetica').fontSize(10).fillColor('#111');
    if (credit > 0) {
      doc.text(
        `Descontado de su deuda: Bs ${money(credit)}\nEntregado en efectivo: Bs ${money(cash)}`,
        left,
        y,
        { width, align: 'right', lineGap: 3 },
      );
      y = doc.y;
    }
    y += 6;
    doc.font('Helvetica').fontSize(9).fillColor('#444');
    doc.text(`Motivo: ${ret.reason}`, left, y, { width });
    doc.text(
      `Atendido por: ${ret.user.firstName} ${ret.user.lastName}`,
      left,
      doc.y + 3,
      { width },
    );

    // ─── Firmas ───
    y = doc.y + 55;
    for (const [lx, label] of [
      [left + 30, cash > 0 ? 'Entregué el efectivo' : 'Entregado por'],
      [right - 220, 'Recibí conforme (cliente)'],
    ] as [number, string][]) {
      doc
        .moveTo(lx, y)
        .lineTo(lx + 190, y)
        .lineWidth(0.8)
        .strokeColor('#94a3b8')
        .stroke();
      doc.text(label, lx, y + 5, { width: 190, align: 'center' });
    }
    doc.end();
  });
}
