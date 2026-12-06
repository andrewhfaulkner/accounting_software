require('./bootstrap-vendor');

const fs = require('fs');
const PDFDocument = require('pdfkit');
const db = require('./db');

function formatMoney(value) {
  return `$${Number(value || 0).toFixed(2)}`;
}

function safeClientSlug(invoice) {
  return (
    String(invoice.client_name || 'client')
      .replace(/[<>:"/\\|?*]+/g, '-')
      .trim()
      .slice(0, 40) || 'client'
  );
}

function suggestedPdfName(invoice) {
  return `invoice-${invoice.id}-${safeClientSlug(invoice)}.pdf`;
}

function drawInvoice(doc, invoice) {
  doc
    .fontSize(22)
    .fillColor('#1f6b4a')
    .text('Ledger Local', { continued: false });
  doc.fontSize(10).fillColor('#5f6f66').text('Invoice').moveDown(1.2);

  doc.fillColor('#1d2a24').fontSize(12);
  doc.text(`Invoice #${invoice.id}`);
  doc.text(`Issue date: ${invoice.issue_date}`);
  doc.text(`Status: ${String(invoice.status || '').toUpperCase()}`);
  doc.moveDown();

  doc.fontSize(14).text('Bill to');
  doc.fontSize(12).text(invoice.client_name || '—');
  if (invoice.client?.contact) {
    doc.text(invoice.client.contact);
  }
  if (invoice.client?.address) {
    doc.text(invoice.client.address);
  }
  if (invoice.notes) {
    doc.moveDown(0.4);
    doc.fillColor('#5f6f66').text(invoice.notes);
    doc.fillColor('#1d2a24');
  }
  doc.moveDown(1);

  const tableTop = doc.y;
  const cols = {
    description: 50,
    quantity: 320,
    unit: 390,
    total: 470,
  };

  doc.fontSize(10).fillColor('#5f6f66');
  doc.text('Description', cols.description, tableTop);
  doc.text('Qty', cols.quantity, tableTop, { width: 50, align: 'right' });
  doc.text('Unit', cols.unit, tableTop, { width: 60, align: 'right' });
  doc.text('Total', cols.total, tableTop, { width: 70, align: 'right' });
  doc
    .moveTo(50, tableTop + 14)
    .lineTo(545, tableTop + 14)
    .strokeColor('#d8ddd6')
    .stroke();

  let y = tableTop + 24;
  doc.fillColor('#1d2a24').fontSize(11);

  (invoice.items || []).forEach((item) => {
    const lineTotal = Number(item.quantity) * Number(item.unit_price);
    doc.text(item.description || '', cols.description, y, { width: 250 });
    doc.text(String(item.quantity), cols.quantity, y, { width: 50, align: 'right' });
    doc.text(formatMoney(item.unit_price), cols.unit, y, { width: 60, align: 'right' });
    doc.text(formatMoney(lineTotal), cols.total, y, { width: 70, align: 'right' });
    y += 22;
    if (y > 700) {
      doc.addPage();
      y = 50;
    }
  });

  doc
    .moveTo(50, y + 4)
    .lineTo(545, y + 4)
    .strokeColor('#d8ddd6')
    .stroke();

  doc
    .fontSize(13)
    .fillColor('#1d2a24')
    .text(`Total due: ${formatMoney(invoice.total)}`, 50, y + 16, {
      align: 'right',
    });

  doc
    .fontSize(9)
    .fillColor('#5f6f66')
    .text('Generated locally by Ledger Local. No cloud services used.', 50, 720, {
      align: 'center',
    });
}

function generateInvoicePdfBuffer(invoiceId) {
  const invoice = db.getInvoice(invoiceId);
  if (!invoice) {
    throw new Error('Invoice not found');
  }

  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'LETTER' });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => {
      resolve({
        buffer: Buffer.concat(chunks),
        invoice,
        fileName: suggestedPdfName(invoice),
      });
    });
    doc.on('error', reject);

    drawInvoice(doc, invoice);
    doc.end();
  });
}

async function generateInvoicePdf(invoiceId, filePath) {
  const { buffer, invoice } = await generateInvoicePdfBuffer(invoiceId);
  fs.writeFileSync(filePath, buffer);
  return { ok: true, path: filePath, invoiceId: invoice.id };
}

module.exports = {
  generateInvoicePdf,
  generateInvoicePdfBuffer,
  suggestedPdfName,
};
