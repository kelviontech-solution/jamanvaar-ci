import PDFDocument from 'pdfkit';

const navy = '#0B253A';
const saffron = '#D97706';
const muted = '#5B6360';

export interface ReportPdfInput {
  title: string;
  subtitle: string;
  headers: string[];
  rows: (string | number)[][];
}

/** PDF twin of the CSV export, for a report meant to be printed or emailed rather than opened
 *  in a spreadsheet. Same column-aligned table renderer pattern as backup-pdf.util.ts, sized
 *  for however many columns a given report happens to have instead of a fixed layout. */
export function buildReportPdfBuffer({ title, subtitle, headers, rows }: ReportPdfInput): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 40, bufferPages: true });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    doc.fillColor(navy).font('Helvetica-Bold').fontSize(18).text('JAMANVAAR — ' + title, { align: 'center' });
    doc.font('Helvetica').fontSize(10).fillColor(muted).text(subtitle, { align: 'center' });
    doc.font('Helvetica-Oblique').fontSize(8).fillColor(muted).text(`Generated ${new Date().toLocaleString('en-IN')} · ${rows.length} row${rows.length === 1 ? '' : 's'}`, { align: 'center' });
    doc.moveDown(0.8);

    const left = 40;
    const pageWidth = 762; // A4 landscape usable width at 40pt margins
    const colWidth = pageWidth / headers.length;
    const bottomLimit = 540;

    const drawHeader = () => {
      const y = doc.y;
      doc.rect(left, y - 2, pageWidth, 18).fill(navy);
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8);
      headers.forEach((h, i) => doc.text(h, left + 4 + i * colWidth, y + 2, { width: colWidth - 6, ellipsis: true }));
      doc.moveDown(1.1);
    };

    drawHeader();
    doc.font('Helvetica').fontSize(8).fillColor(navy);
    if (rows.length === 0) {
      doc.font('Helvetica-Oblique').fillColor(muted).text('No rows match this date range.');
    }
    rows.forEach((row, idx) => {
      if (doc.y > bottomLimit) {
        doc.addPage();
        drawHeader();
        doc.font('Helvetica').fontSize(8).fillColor(navy);
      }
      const y = doc.y;
      if (idx % 2 === 1) doc.rect(left, y - 2, pageWidth, 14).fill('#F7F5F0').fillColor(navy);
      row.forEach((cell, i) => doc.text(String(cell ?? ''), left + 4 + i * colWidth, y, { width: colWidth - 6, ellipsis: true }));
      doc.moveDown(0.85);
    });

    doc.end();
  });
}
