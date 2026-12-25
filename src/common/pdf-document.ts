import PDFDocument from 'pdfkit';
import { PDF_BLUE } from './pdf';

export type Column = { title: string; w: number; align: 'left' | 'right' };

/** Documento carta con las piezas que comparten los estados de cuenta, recibos y reportes */
export function buildDocument(
  title: string,
  draw: (p: ReturnType<typeof documentTools>) => void,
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
    draw(documentTools(doc));
    doc.end();
  });
}

export function documentTools(doc: PDFKit.PDFDocument) {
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
    table(
      cols: Column[],
      rows: { cells: string[]; color?: string; bold?: boolean }[],
    ) {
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
        doc.font('Helvetica-Bold').fontSize(8);
        // Un título largo ocupa dos líneas o más
        const h = Math.max(
          20,
          ...cols.map(
            (c) => doc.heightOfString(c.title, { width: c.w - 10 }) + 10,
          ),
        );
        doc.rect(left, p.y, width, h).fill(PDF_BLUE);
        doc.fillColor('#fff');
        line(
          cols.map((c) => c.title),
          6,
        );
        p.y += h;
      };
      p.ensure(50);
      header();
      for (const r of rows) {
        const font = r.bold ? 'Helvetica-Bold' : 'Helvetica';
        doc.font(font).fontSize(8.5);
        const h =
          Math.max(
            ...r.cells.map((t, i) =>
              doc.heightOfString(t, { width: cols[i].w - 10 }),
            ),
          ) + 10;
        if (p.ensure(h)) header();
        doc
          .font(font)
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
