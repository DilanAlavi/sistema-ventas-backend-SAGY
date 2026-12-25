import PDFDocument from 'pdfkit';
import { dayOf } from '../common/dates';
import {
  type PdfCompany,
  PDF_BLUE,
  dateTime,
  drawHeader,
  money,
} from '../common/pdf';
import type { CreditService } from './credit.service';
import { receiptNumber, saleNumber } from './numbers';

type Account = Awaited<ReturnType<CreditService['account']>>;
type Payment = Awaited<ReturnType<CreditService['payment']>>;
type Column = { title: string; w: number; align: 'left' | 'right' };

const RED = '#dc2626';
const dmy = (day: string) => day.split('-').reverse().join('/');

/** Documento carta con las piezas que comparten el estado de cuenta y el recibo */
function build(
  title: string,
  draw: (p: ReturnType<typeof tools>) => void,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      margin: 40,
      info: { Title: title },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    draw(tools(doc));
    doc.end();
  });
}

function tools(doc: PDFKit.PDFDocument) {
  const left = 40;
  const right = doc.page.width - 40;
  const width = right - left;
  const bottom = doc.page.height - 60;
  const p = {
    doc,
    left,
    right,
    width,
    y: 118,
    ensure(h: number) {
      if (p.y + h <= bottom) return false;
      doc.addPage();
      p.y = 40;
      return true;
    },
    title(text: string) {
      p.ensure(60);
      doc.font('Helvetica-Bold').fontSize(11).fillColor(PDF_BLUE);
      doc.text(text, left, p.y);
      p.y += 18;
    },
    /** Recuadro con datos en columnas iguales */
    box(items: { label: string; value: string; color?: string }[]) {
      doc
        .roundedRect(left, p.y, width, 42, 6)
        .lineWidth(0.8)
        .strokeColor('#cbd5e1')
        .stroke();
      const w = width / items.length;
      items.forEach((i, n) => {
        doc.font('Helvetica').fontSize(8).fillColor('#64748b');
        doc.text(i.label, left + 12 + n * w, p.y + 9);
        doc
          .font('Helvetica-Bold')
          .fontSize(10)
          .fillColor(i.color ?? '#111');
        doc.text(i.value, left + 12 + n * w, p.y + 21, {
          width: w - 18,
          height: 12,
          ellipsis: true,
        });
      });
      p.y += 54;
    },
    table(cols: Column[], rows: { cells: string[]; color?: string }[]) {
      const line = (cells: string[], dy: number) => {
        let x = left;
        cells.forEach((text, i) => {
          doc.text(text, x + 5, p.y + dy, {
            width: cols[i].w - 10,
            align: cols[i].align,
          });
          x += cols[i].w;
        });
      };
      const header = () => {
        doc.rect(left, p.y, width, 20).fill(PDF_BLUE);
        doc.font('Helvetica-Bold').fontSize(8).fillColor('#fff');
        line(
          cols.map((c) => c.title),
          6,
        );
        p.y += 20;
      };
      p.ensure(50);
      header();
      for (const r of rows) {
        doc.font('Helvetica').fontSize(8.5);
        const h =
          Math.max(
            ...r.cells.map((t, i) =>
              doc.heightOfString(t, { width: cols[i].w - 10 }),
            ),
          ) + 10;
        if (p.ensure(h)) header();
        doc
          .font('Helvetica')
          .fontSize(8.5)
          .fillColor(r.color ?? '#111');
        line(r.cells, 5);
        p.y += h;
        doc
          .moveTo(left, p.y)
          .lineTo(right, p.y)
          .lineWidth(0.5)
          .strokeColor('#e2e8f0')
          .stroke();
      }
      p.y += 14;
    },
  };
  return p;
}

/** Estado de cuenta de un cliente */
export function buildStatementPdf(a: Account, company: PdfCompany) {
  return build(`Estado de cuenta ${a.customer.name}`, (p) => {
    drawHeader(p.doc, company, {
      title: 'ESTADO DE CUENTA',
      number: `Debe Bs ${money(a.balance)}`,
      subtitle: `Al ${dateTime(new Date())}`,
    });
    p.box([
      { label: 'CLIENTE', value: a.customer.name },
      { label: 'CI / NIT', value: a.customer.documentNumber ?? '—' },
      { label: 'CELULAR', value: a.customer.phone ?? '—' },
    ]);
    const late = Number(a.overdue) > 0;
    p.box([
      { label: 'SALDO', value: `Bs ${money(a.balance)}` },
      {
        label: 'VENCIDO',
        value: `Bs ${money(a.overdue)}`,
        color: late ? RED : undefined,
      },
      {
        label: 'LÍMITE DE CRÉDITO',
        value: a.customer.creditEnabled
          ? `Bs ${money(a.customer.creditLimit)}`
          : 'Sin crédito',
      },
      { label: 'DISPONIBLE', value: `Bs ${money(a.available)}` },
    ]);

    if (a.debts.length) {
      p.title('Ventas por pagar');
      p.table(
        [
          { title: 'VENTA', w: 75, align: 'left' },
          { title: 'FECHA', w: 100, align: 'left' },
          { title: 'SEDE', w: p.width - 455, align: 'left' },
          { title: 'VENCE', w: 110, align: 'left' },
          { title: 'A CRÉDITO (Bs)', w: 85, align: 'right' },
          { title: 'SALDO (Bs)', w: 85, align: 'right' },
        ],
        a.debts.map((d) => ({
          cells: [
            saleNumber(d.number),
            dateTime(d.createdAt),
            d.location,
            d.daysLate
              ? `${dmy(d.dueDate)}\n${d.daysLate} día(s) de atraso`
              : dmy(d.dueDate),
            money(d.credit),
            money(d.balance),
          ],
          color: d.daysLate ? RED : undefined,
        })),
      );
    }

    p.title('Movimientos');
    if (!a.statement.length) {
      p.doc.font('Helvetica').fontSize(9).fillColor('#64748b');
      p.doc.text('Todavía no tiene ventas a crédito.', p.left, p.y);
      return;
    }
    p.table(
      [
        { title: 'FECHA', w: 88, align: 'left' },
        { title: 'N°', w: 64, align: 'left' },
        { title: 'DETALLE', w: p.width - 362, align: 'left' },
        { title: 'VENTA + (Bs)', w: 70, align: 'right' },
        { title: 'ABONO - (Bs)', w: 70, align: 'right' },
        { title: 'SALDO (Bs)', w: 70, align: 'right' },
      ],
      a.statement.map((e) => ({
        cells: [
          dateTime(e.date),
          e.number,
          `${e.detail}\n${e.location}`,
          e.charge ? money(e.charge) : '',
          e.credit ? money(e.credit) : '',
          money(e.balance),
        ],
      })),
    );
  });
}

/** Recibo de un abono */
export function buildReceiptPdf(r: Payment, company: PdfCompany) {
  return build(`Recibo ${receiptNumber(r.number)}`, (p) => {
    const { doc, left, right, width } = p;
    drawHeader(doc, company, {
      title: 'RECIBO DE PAGO',
      number: receiptNumber(r.number),
      subtitle: `${dateTime(r.createdAt)} · ${r.location.name}`,
    });
    p.box([
      { label: 'RECIBIMOS DE', value: r.customer.name },
      { label: 'CI / NIT', value: r.customer.documentNumber ?? '—' },
    ]);
    p.table(
      [
        { title: 'VENTA PAGADA', w: 130, align: 'left' },
        { title: 'FECHA DE VENTA', w: 140, align: 'left' },
        { title: 'VENCIMIENTO', w: width - 380, align: 'left' },
        { title: 'ABONADO (Bs)', w: 110, align: 'right' },
      ],
      r.allocations.map((a) => ({
        cells: [
          saleNumber(a.sale.number),
          dateTime(a.sale.createdAt),
          a.sale.dueDate ? dmy(dayOf(a.sale.dueDate)) : '—',
          money(a.amount),
        ],
      })),
    );
    p.ensure(150);
    doc.font('Helvetica-Bold').fontSize(14).fillColor(PDF_BLUE);
    doc.text(`ABONO EN EFECTIVO Bs ${money(r.amount)}`, left, p.y, {
      width,
      align: 'right',
    });
    doc.font('Helvetica').fontSize(10).fillColor('#111');
    doc.text(
      Number(r.balanceAfter) > 0
        ? `Saldo pendiente después de este pago: Bs ${money(r.balanceAfter)}`
        : 'Cuenta al día: no queda saldo pendiente',
      left,
      doc.y + 5,
      { width, align: 'right' },
    );
    doc.fontSize(9).fillColor('#444');
    if (r.note) doc.text(`Nota: ${r.note}`, left, doc.y + 10, { width });
    doc.text(
      `Cobrado por: ${r.user.firstName} ${r.user.lastName}`,
      left,
      doc.y + 6,
      { width },
    );
    const y = doc.y + 55;
    for (const [x, label] of [
      [left + 30, 'Recibí el efectivo'],
      [right - 220, 'Entregué conforme (cliente)'],
    ] as [number, string][]) {
      doc
        .moveTo(x, y)
        .lineTo(x + 190, y)
        .lineWidth(0.8)
        .strokeColor('#94a3b8')
        .stroke();
      doc.text(label, x, y + 5, { width: 190, align: 'center' });
    }
  });
}
