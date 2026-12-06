require('./bootstrap-vendor');

const fs = require('fs');
const PDFDocument = require('pdfkit');
const db = require('./db');

function formatMoney(value) {
  return `$${Number(value || 0).toFixed(2)}`;
}

function suggestedPdfName(invoice) {
  const safe =
    String(invoice.customer_name || 'customer')
      .replace(/[<>:"/\\|?*]+/g, '-')
      .trim()
      .slice(0, 40) || 'customer';
  return `invoice-${invoice.id}-${safe}.pdf`;
}

function companyLines(company) {
  const lines = [];
  const display = company.display_name || company.legal_name || 'Ledger Local';
  lines.push(display);
  if (company.dba_name && company.legal_name && company.dba_name !== company.legal_name) {
    lines.push(`Legal: ${company.legal_name}`);
  }
  const street = [company.address_line1, company.address_line2].filter(Boolean).join(', ');
  if (street) lines.push(street);
  const cityLine = [company.city, company.state, company.postal_code].filter(Boolean).join(', ');
  if (cityLine) lines.push(cityLine);
  if (company.phone) lines.push(company.phone);
  if (company.email) lines.push(company.email);
  if (company.website) lines.push(company.website);
  if (company.ein) lines.push(`EIN: ${company.ein}`);
  if (company.texas_taxpayer_number) lines.push(`TX taxpayer #: ${company.texas_taxpayer_number}`);
  return lines;
}

function drawInvoice(doc, invoice) {
  const company = db.getCompanyProfile();
  const fromLines = companyLines(company);
  doc.fontSize(18).fillColor('#1f6b4a').text(fromLines[0] || 'Ledger Local');
  doc.fontSize(9).fillColor('#5f6f66');
  fromLines.slice(1).forEach((line) => doc.text(line));
  doc.moveDown(0.6);
  doc.fontSize(10).fillColor('#5f6f66').text('Invoice').moveDown(1);
  doc.fillColor('#1d2a24').fontSize(12);
  doc.text(`Invoice #${invoice.id}`);
  doc.text(`Issue date: ${invoice.issue_date}`);
  doc.text(`Status: ${String(invoice.status || '').toUpperCase()}`);
  doc.moveDown();
  doc.fontSize(14).text('Bill to');
  doc.fontSize(12).text(invoice.customer_name || '—');
  if (invoice.notes) {
    doc.moveDown(0.4);
    doc.fillColor('#5f6f66').text(invoice.notes);
    doc.fillColor('#1d2a24');
  }
  doc.moveDown(1);

  const tableTop = doc.y;
  const cols = { description: 50, quantity: 320, unit: 390, total: 470 };
  doc.fontSize(10).fillColor('#5f6f66');
  doc.text('Description', cols.description, tableTop);
  doc.text('Qty', cols.quantity, tableTop, { width: 50, align: 'right' });
  doc.text('Unit', cols.unit, tableTop, { width: 60, align: 'right' });
  doc.text('Total', cols.total, tableTop, { width: 70, align: 'right' });
  doc.moveTo(50, tableTop + 14).lineTo(545, tableTop + 14).strokeColor('#d8ddd6').stroke();

  let y = tableTop + 24;
  doc.fillColor('#1d2a24').fontSize(11);
  (invoice.items || []).forEach((item) => {
    const lineTotal = Number(item.quantity) * Number(item.unit_price);
    doc.text(item.description || '', cols.description, y, { width: 250 });
    doc.text(String(item.quantity), cols.quantity, y, { width: 50, align: 'right' });
    doc.text(formatMoney(item.unit_price), cols.unit, y, { width: 60, align: 'right' });
    doc.text(formatMoney(lineTotal), cols.total, y, { width: 70, align: 'right' });
    y += 22;
  });

  doc.moveTo(50, y + 4).lineTo(545, y + 4).strokeColor('#d8ddd6').stroke();
  let summaryY = y + 16;
  doc.fontSize(11).text(`Subtotal: ${formatMoney(invoice.subtotal)}`, 50, summaryY, { align: 'right' });
  summaryY += 16;
  if (Number(invoice.sales_tax_amount) > 0) {
    doc.text(
      `Sales tax (${(Number(invoice.sales_tax_rate) * 100).toFixed(3)}%): ${formatMoney(invoice.sales_tax_amount)}`,
      50,
      summaryY,
      { align: 'right' }
    );
    summaryY += 16;
  }
  doc.fontSize(13).text(`Total due: ${formatMoney(invoice.total)}`, 50, summaryY, { align: 'right' });
  doc
    .fontSize(9)
    .fillColor('#5f6f66')
    .text('Generated locally by Ledger Local.', 50, 720, { align: 'center' });
}

function generateInvoicePdfBuffer(invoiceId) {
  const invoice = db.getInvoice(invoiceId);
  if (!invoice) throw new Error('Invoice not found');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 50, size: 'LETTER' });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () =>
      resolve({ buffer: Buffer.concat(chunks), invoice, fileName: suggestedPdfName(invoice) })
    );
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

module.exports = { generateInvoicePdf, generateInvoicePdfBuffer, suggestedPdfName };
