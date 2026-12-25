import PDFDocument from 'pdfkit';
import { cashNumber } from './cash-math';
import type { CashSummary } from './cash.service';

type Amount = { toString(): string };
type Person = { firstName: string; lastName: string };

interface PdfCashSession {
  number: number;
  status: string;
  openedAt: Date;
  closedAt: Date | null;
  openingAmount: Amount;
  countedAmount: Amount | null;
  difference: Amount | null;
  closingNote: string | null;
  adminNote: string | null;
  adminNoteAt: Date | null;
  adminNoteBy: Person | null;
  location: { name: string };
  user: Person;
  summary: CashSummary;
  movements: {
    type: string;
    amount: Amount;
    reason: string;
    createdAt: Date;
    user: Person;
  }[];
}

interface PdfCompany {
  name: string;
  address: string | null;
  phone: string | null;
  logo: string | null;
}

const MOVEMENT_LABELS: Record<string, string> = {
  INCOME: 'Entrada',
  WITHDRAWAL: 'Retiro',
  REFUND: 'Devolución',
  CREDIT_PAYMENT: 'Cobro de crédito',
};
const OUTGOING = ['WITHDRAWAL', 'REFUND'];

const money = (v: Amount) =>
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

const name = (p: Person) => `${p.firstName} ${p.lastName}`;

/** Arqueo de caja en PDF (tamaño carta) */
export function buildCashPdf(
  session: PdfCashSession,
  company: PdfCompany,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 40,
      info: { Title: `Arqueo ${cashNumber(session.number)}` },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = 40;
    const right = doc.page.width - 40;
    const width = right - left;
    const bottom = doc.page.height - 60;
    const blue = '#1e3a8a';
    const closed = session.status === 'CLOSED';
    const s = session.summary;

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
      .text(company.name, x, 42, { width: 260 });
    doc.fillColor('#444').font('Helvetica').fontSize(9);
    if (company.address)
      doc.text(company.address, x, doc.y + 2, { width: 260 });
    if (company.phone)
      doc.text(`Tel.: ${company.phone}`, x, doc.y + 1, { width: 260 });
    const headRight = { width: 220, align: 'right' as const };
    doc
      .fillColor(blue)
      .font('Helvetica-Bold')
      .fontSize(15)
      .text(
        closed ? 'CIERRE DE CAJA' : 'CAJA ABIERTA (PARCIAL)',
        right - 220,
        42,
        headRight,
      );
    doc
      .fillColor('#111')
      .fontSize(12)
      .text(cashNumber(session.number), right - 220, doc.y + 2, headRight);
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#444')
      .text(session.location.name, right - 220, doc.y + 2, headRight);

    // ─── Datos del turno ───
    let y = 118;
    doc
      .roundedRect(left, y, width, 42, 6)
      .lineWidth(0.8)
      .strokeColor('#cbd5e1')
      .stroke();
    const info = [
      ['CAJERO', name(session.user)],
      ['APERTURA', dateTime(session.openedAt)],
      ['CIERRE', session.closedAt ? dateTime(session.closedAt) : '—'],
    ];
    info.forEach(([label, value], i) => {
      const lx = left + 12 + (i * width) / 3;
      doc.font('Helvetica').fontSize(8).fillColor('#64748b');
      doc.text(label, lx, y + 9);
      doc.font('Helvetica-Bold').fontSize(10).fillColor('#111');
      doc.text(value, lx, y + 21, {
        width: width / 3 - 20,
        height: 12,
        ellipsis: true,
      });
    });
    y += 60;

    const ensure = (h: number) => {
      if (y + h > bottom) {
        doc.addPage();
        y = 40;
      }
    };
    const title = (t: string) => {
      ensure(50);
      doc.font('Helvetica-Bold').fontSize(11).fillColor(blue);
      doc.text(t, left, y);
      y += 18;
    };
    const row = (
      label: string,
      value: string,
      bold = false,
      color = '#111',
    ) => {
      ensure(20);
      doc
        .font(bold ? 'Helvetica-Bold' : 'Helvetica')
        .fontSize(bold ? 11 : 10)
        .fillColor(color);
      doc.text(label, left + 8, y + 4, { width: width - 160 });
      doc.text(value, right - 150, y + 4, { width: 142, align: 'right' });
      y += 20;
      doc
        .moveTo(left, y)
        .lineTo(right, y)
        .lineWidth(0.5)
        .strokeColor('#e2e8f0')
        .stroke();
    };

    // ─── Resumen ───
    title('Resumen del turno (Bs)');
    row('Monto inicial', money(session.openingAmount));
    row(`+ Ventas (${s.salesCount})`, money(s.salesTotal));
    row('- Devoluciones', money(s.refunds));
    row('+ Cobros de crédito', money(s.creditPayments));
    row('+ Entradas de efectivo', money(s.income));
    row('- Retiros de efectivo', money(s.withdrawals));
    row('Efectivo esperado', money(s.expected), true, blue);
    if (closed && session.countedAmount && session.difference) {
      const diff = Number(session.difference.toString());
      row('Efectivo contado', money(session.countedAmount), true);
      row(
        diff === 0 ? 'Diferencia (cuadra)' : diff > 0 ? 'Sobra' : 'Falta',
        money(Math.abs(diff)),
        true,
        diff < 0 ? '#dc2626' : '#047857',
      );
    }
    y += 6;
    ensure(20);
    doc.font('Helvetica').fontSize(9).fillColor('#64748b');
    doc.text(
      `Ventas anuladas en el turno: ${s.cancelledCount} (Bs ${money(s.cancelledTotal)}). No suman al efectivo esperado.`,
      left,
      y,
      { width },
    );
    y += 24;

    // ─── Movimientos ───
    if (session.movements.length) {
      title('Movimientos de efectivo');
      for (const m of session.movements) {
        const out = OUTGOING.includes(m.type);
        const text = `${MOVEMENT_LABELS[m.type] ?? m.type}: ${m.reason}`;
        doc.font('Helvetica').fontSize(9);
        const h = doc.heightOfString(text, { width: width - 200 }) + 10;
        ensure(h);
        doc.fillColor('#64748b').text(dateTime(m.createdAt), left + 8, y + 5);
        doc.fillColor('#111').text(text, left + 105, y + 5, {
          width: width - 200,
        });
        doc
          .font('Helvetica-Bold')
          .fillColor(out ? '#dc2626' : '#047857')
          .text(`${out ? '-' : '+'} ${money(m.amount)}`, right - 90, y + 5, {
            width: 82,
            align: 'right',
          });
        y += h;
      }
      y += 12;
    }

    // ─── Notas ───
    const note = (label: string, text: string) => {
      doc.font('Helvetica').fontSize(9);
      const h = doc.heightOfString(text, { width }) + 26;
      ensure(h);
      doc.font('Helvetica-Bold').fillColor('#111').text(label, left, y);
      doc
        .font('Helvetica')
        .fillColor('#444')
        .text(text, left, y + 13, {
          width,
        });
      y += h;
    };
    if (session.closingNote) note('Nota de cierre', session.closingNote);
    if (session.adminNote)
      note(
        `Nota del administrador${session.adminNoteBy ? ` · ${name(session.adminNoteBy)}` : ''}${session.adminNoteAt ? ` · ${dateTime(session.adminNoteAt)}` : ''}`,
        session.adminNote,
      );

    // ─── Firmas ───
    if (closed) {
      ensure(70);
      y += 45;
      const w = 190;
      [
        [left + 30, `Cajero: ${name(session.user)}`],
        [right - 30 - w, 'Revisado por'],
      ].forEach(([sx, label]) => {
        const lx = sx as number;
        doc
          .moveTo(lx, y)
          .lineTo(lx + w, y)
          .lineWidth(0.8)
          .strokeColor('#94a3b8')
          .stroke();
        doc
          .font('Helvetica')
          .fontSize(9)
          .fillColor('#444')
          .text(label as string, lx, y + 5, { width: w, align: 'center' });
      });
    }
    doc.end();
  });
}
