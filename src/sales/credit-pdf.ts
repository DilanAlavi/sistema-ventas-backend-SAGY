import { dayOf } from '../common/dates';
import {
  type PdfCompany,
  PDF_BLUE,
  dateTime,
  drawHeader,
  money,
} from '../common/pdf';
import { buildDocument } from '../common/pdf-document';
import type { CreditService } from './credit.service';
import { receiptNumber, saleNumber } from './numbers';

type Account = Awaited<ReturnType<CreditService['account']>>;
type Payment = Awaited<ReturnType<CreditService['payment']>>;

const RED = '#dc2626';
const dmy = (day: string) => day.split('-').reverse().join('/');

/** Estado de cuenta de un cliente */
export function buildStatementPdf(a: Account, company: PdfCompany) {
  return buildDocument(`Estado de cuenta ${a.customer.name}`, (p) => {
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
  return buildDocument(`Recibo ${receiptNumber(r.number)}`, (p) => {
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
