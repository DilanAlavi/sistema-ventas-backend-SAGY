import { dayOf } from '../common/dates';
import {
  PDF_BLUE,
  dateTime,
  drawHeader,
  money,
  type Amount,
  type PdfCompany,
} from '../common/pdf';
import { buildDocument } from '../common/pdf-document';
import { quoteNumber } from '../sales/numbers';
import type { QuoteState } from './quote-math';

interface PdfQuote {
  number: number;
  createdAt: Date;
  state: QuoteState;
  validUntil: Date;
  customerName: string;
  customerDocument: string | null;
  phone: string | null;
  total: Amount;
  note: string | null;
  cancelReason: string | null;
  location: { name: string };
  user: { firstName: string; lastName: string };
  items: {
    productCode: string;
    productName: string;
    presentationName: string;
    units: number;
    quantity: number;
    unitPrice: Amount;
    subtotal: Amount;
  }[];
}

const LEGEND = 'Precios sujetos a cambio después de la vigencia';
const RED = '#dc2626';

const day = (d: Date) => dayOf(d).split('-').reverse().join('/');
const presentation = (i: PdfQuote['items'][number]) =>
  `${i.presentationName}${i.units > 1 ? ` (${i.units})` : ''}`;

export function buildQuotePdf(quote: PdfQuote, company: PdfCompany) {
  const number = quoteNumber(quote.number);
  return buildDocument(`Cotización ${number}`, (p) => {
    const { doc, left, right, width } = p;
    drawHeader(doc, company, {
      title: 'COTIZACIÓN',
      number,
      subtitle: `${dateTime(quote.createdAt)} · ${quote.location.name}`,
    });
    p.box([
      { label: 'CLIENTE', value: quote.customerName },
      {
        label: 'CI / NIT · CELULAR',
        value:
          [quote.customerDocument, quote.phone].filter(Boolean).join(' · ') ||
          '—',
      },
    ]);
    p.box([
      {
        label: quote.state === 'EXPIRED' ? 'VENCIÓ EL' : 'VÁLIDA HASTA',
        value: day(quote.validUntil),
        color: quote.state === 'EXPIRED' ? RED : undefined,
      },
      {
        label: 'ATENDIDO POR',
        value: `${quote.user.firstName} ${quote.user.lastName}`,
      },
    ]);
    if (quote.state === 'CANCELLED') {
      doc.font('Helvetica-Bold').fontSize(11).fillColor(RED);
      doc.text(`COTIZACIÓN ANULADA · ${quote.cancelReason ?? ''}`, left, p.y, {
        width,
      });
      p.y = doc.y + 10;
    }

    p.table(
      [
        { title: 'CANT.', w: 45, align: 'right' },
        { title: 'PRESENTACIÓN', w: 105, align: 'left' },
        { title: 'DESCRIPCIÓN', w: width - 320, align: 'left' },
        { title: 'P. UNIT. (Bs)', w: 80, align: 'right' },
        { title: 'SUBTOTAL (Bs)', w: 90, align: 'right' },
      ],
      quote.items.map((i) => ({
        cells: [
          String(i.quantity),
          presentation(i),
          `${i.productName}\n${i.productCode}`,
          money(i.unitPrice),
          money(i.subtotal),
        ],
      })),
    );

    p.ensure(30);
    doc.font('Helvetica-Bold').fontSize(14).fillColor(PDF_BLUE);
    doc.text(`TOTAL Bs ${money(quote.total)}`, left, p.y, {
      width: width - 5,
      align: 'right',
    });
    p.y += 30;
    if (quote.note) {
      doc.font('Helvetica').fontSize(9);
      p.ensure(doc.heightOfString(`Nota: ${quote.note}`, { width }) + 10);
      doc.fillColor('#111').text(`Nota: ${quote.note}`, left, p.y, { width });
      p.y = doc.y + 10;
    }
    p.ensure(40);
    doc
      .moveTo(left, p.y)
      .lineTo(right, p.y)
      .lineWidth(0.5)
      .strokeColor('#cbd5e1')
      .stroke();
    doc.font('Helvetica-Bold').fontSize(9).fillColor('#444');
    doc.text(`${LEGEND} (${day(quote.validUntil)}).`, left, p.y + 8, { width });
    doc.font('Helvetica').fontSize(8).fillColor('#64748b');
    doc.text(
      'No es una venta ni reserva mercadería. Documento sin valor fiscal.',
      left,
      doc.y + 3,
      { width },
    );
  });
}

/** Más productos harían un enlace demasiado largo: para eso está el PDF */
const MAX_TEXT_LINES = 25;

export function quoteText(quote: PdfQuote, company: string) {
  const extra = quote.items.length - MAX_TEXT_LINES;
  return [
    `*${company}* · Cotización ${quoteNumber(quote.number)}`,
    `Cliente: ${quote.customerName}`,
    '',
    ...quote.items
      .slice(0, MAX_TEXT_LINES)
      .map(
        (i) =>
          `• ${i.quantity} ${presentation(i)} ${i.productName}: ${i.quantity} x ${money(i.unitPrice)} = Bs ${money(i.subtotal)}`,
      ),
    ...(extra > 0 ? [`… y ${extra} producto(s) más`] : []),
    '',
    `*TOTAL: Bs ${money(quote.total)}*`,
    `Válida hasta el ${day(quote.validUntil)}. ${LEGEND}.`,
    ...(quote.note ? [`Nota: ${quote.note}`] : []),
  ].join('\n');
}
