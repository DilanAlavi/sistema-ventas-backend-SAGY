import {
  type PdfCompany,
  PDF_BLUE,
  dateTime,
  drawHeader,
  money,
} from '../common/pdf';
import { buildDocument, type Column } from '../common/pdf-document';
import { paymentNumber, purchaseNumber } from './purchase-math';
import type { PurchasesService } from './purchases.service';
import type { SupplierPaymentsService } from './supplier-payments.service';

type Purchase = Awaited<ReturnType<PurchasesService['findOne']>>;
type Account = Awaited<ReturnType<SupplierPaymentsService['account']>>;

const RED = '#dc2626';
const GRAY = '#94a3b8';
const dmy = (day: string) => day.split('-').reverse().join('/');
const STATUS = {
  ORDERED: 'PEDIDA',
  RECEIVED: 'RECIBIDA',
  CANCELLED: 'ANULADA',
};
const PAYMENT = { PAID: 'PAGADA', PARTIAL: 'PARCIAL', PENDING: 'PENDIENTE' };
const METHOD = {
  CASH: 'Efectivo',
  TRANSFER: 'Transferencia',
  QR: 'QR',
  CHECK: 'Cheque',
};
const bs = (v: string | null | undefined) => (v ? `Bs ${money(v)}` : '-');

/** Compra: productos, lo que llegó y, para el Admin, costos y pagos */
export function buildPurchasePdf(c: Purchase, company: PdfCompany) {
  const number = purchaseNumber(c.number);
  const withCosts = c.total !== undefined;
  return buildDocument(`Compra ${number}`, (p) => {
    const { doc, left, width } = p;
    drawHeader(doc, company, {
      title: 'COMPRA',
      number,
      subtitle: `${dmy(c.date)} · ${STATUS[c.status]}`,
    });
    p.box([
      { label: 'PROVEEDOR', value: c.supplier.name },
      { label: 'NIT / CI', value: c.supplier.documentNumber ?? '-' },
      { label: 'CELULAR', value: c.supplier.phone ?? '-' },
    ]);
    p.box([
      { label: 'DESTINO', value: c.location.name },
      { label: 'N° FACTURA O NOTA', value: c.invoiceNumber ?? '-' },
      {
        label: 'LLEGÓ',
        value: c.receivedAt ? dateTime(c.receivedAt) : 'Todavía no',
      },
    ]);
    if (c.status === 'CANCELLED') {
      doc.font('Helvetica-Bold').fontSize(10).fillColor(RED);
      doc.text(`COMPRA ANULADA: ${c.cancelReason}`, left, p.y, { width });
      p.y = doc.y + 10;
    }
    const received = !!c.receivedAt;
    const cols: Column[] = [
      { title: 'PRODUCTO', w: 0, align: 'left' },
      { title: 'PEDIDO', w: 88, align: 'left' },
      { title: 'LLEGÓ', w: 66, align: 'right' },
      ...(withCosts
        ? ([
            { title: 'COSTO UNIT. (Bs)', w: 84, align: 'right' },
            { title: 'SUBTOTAL (Bs)', w: 84, align: 'right' },
          ] satisfies Column[])
        : []),
    ];
    cols[0].w = width - cols.reduce((s, x) => s + x.w, 0);
    p.table(
      cols,
      c.items.map((i) => {
        const unit = i.product.baseUnit === 'PIEZA' ? 'pzas' : 'unid.';
        const word =
          i.unit === 'PIEZA' ? unit : `${i.unit}${i.quantity > 1 ? 'S' : ''}`;
        const short = received && i.receivedQuantity !== i.baseQuantity;
        return {
          cells: [
            `${i.product.code} · ${i.product.name}`,
            `${i.quantity} ${word}${i.unit === 'PIEZA' ? '' : `\n= ${i.baseQuantity} ${unit}`}`,
            received ? `${i.receivedQuantity} ${unit}` : '-',
            ...(withCosts
              ? [
                  i.unitCost ? money(i.unitCost) : 'Falta',
                  i.subtotal ? money(i.subtotal) : 'Falta',
                ]
              : []),
          ],
          color: short ? RED : undefined,
        };
      }),
    );
    if (withCosts) {
      if (c.payments.length) {
        p.title('Pagos');
        p.table(
          [
            { title: 'PAGO', w: 80, align: 'left' },
            { title: 'FECHA', w: 80, align: 'left' },
            { title: 'MÉTODO Y REFERENCIA', w: width - 260, align: 'left' },
            { title: 'MONTO (Bs)', w: 100, align: 'right' },
          ],
          c.payments.map((x) => ({
            cells: [
              paymentNumber(x.number),
              dmy(x.date),
              `${METHOD[x.method]}${x.reference ? ` · ${x.reference}` : ''}${x.cancelledAt ? ' (ANULADO)' : ''}`,
              money(x.amount),
            ],
            color: x.cancelledAt ? GRAY : undefined,
          })),
        );
      }
      p.box([
        {
          label: 'TOTAL',
          value: c.total ? bs(c.total) : 'Faltan costos',
        },
        { label: 'PAGADO', value: bs(c.paid) },
        {
          label: 'POR PAGAR',
          value: c.status === 'CANCELLED' ? '-' : bs(c.due),
          color:
            c.status !== 'CANCELLED' && Number(c.due) > 0 ? RED : undefined,
        },
        {
          label: 'ESTADO',
          value: c.paymentState ? PAYMENT[c.paymentState] : '-',
        },
      ]);
    }
    p.ensure(70);
    doc.font('Helvetica').fontSize(9).fillColor('#444');
    const person = (u: { firstName: string; lastName: string }) =>
      `${u.firstName} ${u.lastName}`;
    const lines = [
      c.notes && `Notas: ${c.notes}`,
      c.receiveNote && `Al recibir: ${c.receiveNote}`,
      `Registrada por ${person(c.createdBy)}${c.receivedBy ? ` · Recibida por ${person(c.receivedBy)}` : ''}`,
    ].filter(Boolean) as string[];
    doc.text(lines.join('\n'), left, p.y, { width, lineGap: 3 });
  });
}

/** Estado de cuenta con un proveedor: qué se le compró, se le pagó y se le debe */
export function buildSupplierPdf(a: Account, company: PdfCompany) {
  return buildDocument(`Estado de cuenta ${a.supplier.name}`, (p) => {
    const { doc, left, width } = p;
    drawHeader(doc, company, {
      title: 'CUENTA DE PROVEEDOR',
      number: `Debemos Bs ${money(a.due)}`,
      subtitle: `Al ${dateTime(new Date())}`,
    });
    p.box([
      { label: 'PROVEEDOR', value: a.supplier.name },
      { label: 'NIT / CI', value: a.supplier.documentNumber ?? '-' },
      { label: 'CELULAR', value: a.supplier.phone ?? '-' },
      { label: 'CIUDAD O PAÍS', value: a.supplier.city ?? '-' },
    ]);
    p.box([
      { label: 'TOTAL COMPRADO', value: bs(a.purchased) },
      { label: 'PAGADO', value: bs(a.paid) },
      {
        label: 'SALDO QUE DEBEMOS',
        value: bs(a.due),
        color: Number(a.due) > 0 ? RED : undefined,
      },
    ]);
    const notes = [
      Number(a.advances) > 0 &&
        `Lo pagado incluye Bs ${money(a.advances)} adelantados por pedidos que todavía no llegaron.`,
      Number(a.overpaid) > 0 &&
        `Se pagaron Bs ${money(a.overpaid)} de más: llegó menos de lo pagado.`,
      a.withoutCost > 0 &&
        `${a.withoutCost} compra(s) todavía no tienen costos y no están en los totales.`,
    ].filter(Boolean) as string[];
    if (notes.length) {
      doc.font('Helvetica').fontSize(9).fillColor('#92400e');
      doc.text(notes.join('\n'), left, p.y, { width, lineGap: 2 });
      p.y = doc.y + 12;
    }
    const empty = (text: string) => {
      doc.font('Helvetica').fontSize(9).fillColor('#64748b');
      doc.text(text, left, p.y);
      p.y += 24;
    };
    p.title('Compras');
    if (!a.purchases.length) empty('Todavía no tiene compras.');
    else
      p.table(
        [
          { title: 'COMPRA', w: 74, align: 'left' },
          { title: 'FECHA', w: 62, align: 'left' },
          { title: 'FACTURA', w: 78, align: 'left' },
          { title: 'DESTINO', w: width - 434, align: 'left' },
          { title: 'TOTAL (Bs)', w: 74, align: 'right' },
          { title: 'PAGADO (Bs)', w: 74, align: 'right' },
          { title: 'SALDO (Bs)', w: 72, align: 'right' },
        ],
        a.purchases.map((x) => ({
          cells: [
            purchaseNumber(x.number),
            dmy(x.date),
            x.invoiceNumber ?? '-',
            `${x.location}${x.status === 'ORDERED' ? '\nPedida, en camino' : ''}`,
            x.total ? money(x.total) : 'Faltan costos',
            money(x.paid),
            x.status === 'ORDERED' ? '-' : x.total ? money(x.balance) : '-',
          ],
        })),
      );
    p.title('Pagos');
    if (!a.payments.length) return empty('Todavía no se le hizo ningún pago.');
    p.table(
      [
        { title: 'PAGO', w: 74, align: 'left' },
        { title: 'FECHA', w: 62, align: 'left' },
        { title: 'MÉTODO Y REFERENCIA', w: 150, align: 'left' },
        { title: 'COMPRAS PAGADAS', w: width - 366, align: 'left' },
        { title: 'MONTO (Bs)', w: 80, align: 'right' },
      ],
      a.payments.map((x) => ({
        cells: [
          paymentNumber(x.number),
          dmy(x.date),
          `${METHOD[x.method]}${x.reference ? ` · ${x.reference}` : ''}`,
          x.cancelledAt
            ? `ANULADO: ${x.cancelReason}`
            : x.purchases
                .map((y) => `${purchaseNumber(y.number)}: ${money(y.amount)}`)
                .join('\n'),
          money(x.amount),
        ],
        color: x.cancelledAt ? GRAY : undefined,
      })),
    );
    p.ensure(30);
    doc.font('Helvetica-Bold').fontSize(12).fillColor(PDF_BLUE);
    doc.text(`SALDO QUE DEBEMOS: Bs ${money(a.due)}`, left, p.y, {
      width,
      align: 'right',
    });
  });
}
