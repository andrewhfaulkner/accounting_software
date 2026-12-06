require('./bootstrap-vendor');

const fs = require('fs');
const PDFDocument = require('pdfkit');
const db = require('./db');

const ACCENT = '#1f6b4a';
const INK = '#1d2a24';
const MUTED = '#5f6f66';
const LINE = '#d8ddd6';
const PAGE = { left: 50, right: 545, width: 495 };

function formatMoney(value) {
  return `$${Number(value || 0).toFixed(2)}`;
}

function formatDate(value) {
  if (!value) return '—';
  const d = new Date(`${value}T00:00:00`);
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

function suggestedPdfName(invoice) {
  const safe =
    String(invoice.customer_name || 'customer')
      .replace(/[<>:"/\\|?*]+/g, '-')
      .trim()
      .slice(0, 40) || 'customer';
  const number = invoice.invoice_number || `invoice-${invoice.id}`;
  return `${number}_${safe}.pdf`;
}

function addressLines(parts) {
  const lines = [];
  const street = [parts.line1, parts.line2].filter(Boolean).join(', ');
  if (street) lines.push(street);
  const city = [parts.city, parts.state, parts.postal].filter(Boolean).join(', ');
  if (city) lines.push(city);
  return lines;
}

function companyBlock(company) {
  const lines = [];
  const display = company.display_name || company.legal_name || 'Ledger Local';
  lines.push(display);
  if (company.legal_name && company.dba_name && company.legal_name !== company.dba_name) {
    lines.push(company.legal_name);
  }
  lines.push(
    ...addressLines({
      line1: company.address_line1,
      line2: company.address_line2,
      city: company.city,
      state: company.state,
      postal: company.postal_code,
    })
  );
  if (company.phone) lines.push(company.phone);
  if (company.email) lines.push(company.email);
  if (company.website) lines.push(company.website);
  return lines;
}

function billToLines(invoice) {
  const customer = invoice.customer || {};
  const lines = [invoice.customer_name || customer.name || '—'];
  const billingContact =
    (customer.contacts || []).find((c) => c.is_billing) ||
    (customer.contacts || []).find((c) => c.is_primary);
  if (billingContact?.name) lines.push(`Attn: ${billingContact.name}`);
  const addr = addressLines({
    line1: customer.billing_address_line1 || customer.address,
    line2: customer.billing_address_line2,
    city: customer.billing_city,
    state: customer.billing_state,
    postal: customer.billing_postal_code,
  });
  lines.push(...addr);
  const email = customer.billing_email || customer.email || billingContact?.email;
  if (email) lines.push(email);
  if (customer.account_number) lines.push(`Account #: ${customer.account_number}`);
  return lines;
}

function shipToLines(invoice) {
  const customer = invoice.customer || {};
  const hasShip = !!(
    customer.shipping_address_line1 ||
    customer.shipping_city ||
    customer.shipping_state
  );
  if (!hasShip) return null;
  const lines = [invoice.customer_name || customer.name || '—'];
  lines.push(
    ...addressLines({
      line1: customer.shipping_address_line1,
      line2: customer.shipping_address_line2,
      city: customer.shipping_city,
      state: customer.shipping_state,
      postal: customer.shipping_postal_code,
    })
  );
  return lines;
}

function drawLogo(doc, company, x, y, maxW, maxH) {
  if (!company.has_logo || !company.logo_base64) return { width: 0, height: 0 };
  try {
    const buf = Buffer.from(company.logo_base64, 'base64');
    doc.image(buf, x, y, { fit: [maxW, maxH] });
    return { width: maxW, height: maxH };
  } catch (_) {
    return { width: 0, height: 0 };
  }
}

function drawTextBlock(doc, lines, x, y, options = {}) {
  const size = options.size || 9;
  const color = options.color || INK;
  const leading = options.leading || size + 3;
  let cursor = y;
  doc.fillColor(color).fontSize(size);
  (lines || []).forEach((line, index) => {
    const weight = options.boldFirst && index === 0 ? 'Helvetica-Bold' : 'Helvetica';
    doc.font(weight).text(String(line), x, cursor, {
      width: options.width || 220,
      lineBreak: false,
    });
    cursor += leading;
  });
  return cursor;
}

function drawInvoice(doc, invoice) {
  const company = db.getCompanyProfile();
  const left = PAGE.left;
  const right = PAGE.right;
  let y = 48;

  const logo = drawLogo(doc, company, left, y, 110, 48);
  const headerX = logo.width ? left + 120 : left;
  const companyLines = companyBlock(company);
  drawTextBlock(doc, companyLines, headerX, y, {
    size: 9,
    boldFirst: true,
    width: 220,
    leading: 12,
  });

  doc
    .fillColor(ACCENT)
    .font('Helvetica-Bold')
    .fontSize(22)
    .text('INVOICE', left, y, { width: PAGE.width, align: 'right' });

  const metaTop = y + 28;
  const invoiceNumber = invoice.invoice_number || db.formatInvoiceNumber(invoice.id);
  const meta = [
    ['Invoice #', invoiceNumber],
    ['Invoice date', formatDate(invoice.issue_date)],
    ['Due date', formatDate(invoice.due_date)],
    ['Terms', invoice.payment_terms || company.payment_terms || 'Net 30'],
  ];
  if (invoice.po_number) meta.push(['PO number', invoice.po_number]);
  meta.push(['Status', String(invoice.status || '').toUpperCase()]);

  let metaY = metaTop;
  meta.forEach(([label, value]) => {
    doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(label, 360, metaY, { width: 70 });
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(9).text(String(value), 430, metaY, {
      width: 115,
      align: 'right',
    });
    metaY += 13;
  });

  // Amount due callout
  const dueBoxY = Math.max(y + (logo.height || 56), metaY + 6);
  doc.roundedRect(360, dueBoxY, 185, 46, 6).fillAndStroke('#eef6f1', ACCENT);
  doc.fillColor(MUTED).font('Helvetica').fontSize(8).text('AMOUNT DUE', 372, dueBoxY + 8);
  doc
    .fillColor(ACCENT)
    .font('Helvetica-Bold')
    .fontSize(16)
    .text(formatMoney(invoice.total), 372, dueBoxY + 20, { width: 160 });
  doc
    .fillColor(MUTED)
    .font('Helvetica')
    .fontSize(8)
    .text(`Due ${formatDate(invoice.due_date)}`, 372, dueBoxY + 38, { width: 160 });

  y = Math.max(dueBoxY + 60, 150);

  const bill = billToLines(invoice);
  const ship = shipToLines(invoice);
  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(10).text('Bill to', left, y);
  if (ship) doc.text('Ship to', 300, y);
  y += 14;
  const billEnd = drawTextBlock(doc, bill, left, y, { size: 9, boldFirst: true, width: 220 });
  let shipEnd = y;
  if (ship) shipEnd = drawTextBlock(doc, ship, 300, y, { size: 9, boldFirst: true, width: 220 });
  y = Math.max(billEnd, shipEnd) + 16;

  // Line items
  const cols = { description: left, qty: 320, unit: 390, amount: 470 };
  doc.moveTo(left, y).lineTo(right, y).strokeColor(ACCENT).lineWidth(1.2).stroke();
  y += 8;
  doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(8);
  doc.text('DESCRIPTION', cols.description, y);
  doc.text('QTY', cols.qty, y, { width: 50, align: 'right' });
  doc.text('RATE', cols.unit, y, { width: 60, align: 'right' });
  doc.text('AMOUNT', cols.amount, y, { width: 75, align: 'right' });
  y += 12;
  doc.moveTo(left, y).lineTo(right, y).strokeColor(LINE).lineWidth(0.8).stroke();
  y += 10;

  doc.font('Helvetica').fontSize(9).fillColor(INK);
  (invoice.items || []).forEach((item, index) => {
    const lineTotal = Number(item.quantity) * Number(item.unit_price);
    if (y > 680) {
      doc.addPage();
      y = 50;
    }
    if (index % 2 === 1) {
      doc.rect(left, y - 3, PAGE.width, 18).fill('#f7faf7');
      doc.fillColor(INK);
    }
    doc.font('Helvetica').text(item.description || '', cols.description, y, { width: 250 });
    doc.text(String(item.quantity), cols.qty, y, { width: 50, align: 'right' });
    doc.text(formatMoney(item.unit_price), cols.unit, y, { width: 60, align: 'right' });
    doc.text(formatMoney(lineTotal), cols.amount, y, { width: 75, align: 'right' });
    y += 18;
  });

  y += 6;
  doc.moveTo(left, y).lineTo(right, y).strokeColor(LINE).lineWidth(0.8).stroke();
  y += 14;

  const totalsX = 350;
  const writeTotalRow = (label, value, { bold = false, accent = false } = {}) => {
    doc
      .fillColor(accent ? ACCENT : MUTED)
      .font(bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(bold ? 11 : 9)
      .text(label, totalsX, y, { width: 100 });
    doc
      .fillColor(accent ? ACCENT : INK)
      .font(bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(bold ? 12 : 9)
      .text(value, 450, y, { width: 95, align: 'right' });
    y += bold ? 18 : 14;
  };

  writeTotalRow('Subtotal', formatMoney(invoice.subtotal));
  if (Number(invoice.sales_tax_amount) > 0 || invoice.taxable) {
    const ratePct = (Number(invoice.sales_tax_rate) * 100).toFixed(3);
    writeTotalRow(
      `Texas sales & use tax (${ratePct}%)`,
      formatMoney(invoice.sales_tax_amount)
    );
    doc
      .fillColor(MUTED)
      .font('Helvetica')
      .fontSize(7)
      .text('Sales tax stated separately per Texas Comptroller rules.', left, y - 12, { width: 280 });
  } else if (invoice.customer?.tax_exempt) {
    writeTotalRow('Sales tax', 'Exempt');
  }
  writeTotalRow('Total due', formatMoney(invoice.total), { bold: true, accent: true });

  y += 10;
  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(10).text('Payment', left, y);
  y += 14;
  const paymentLines = [
    `Terms: ${invoice.payment_terms || company.payment_terms || 'Net 30'}`,
    company.payment_instructions || 'Please remit payment by the due date. ACH, check, or card accepted as arranged.',
  ];
  if (company.ein) paymentLines.push(`EIN: ${company.ein}`);
  if (company.texas_taxpayer_number) {
    paymentLines.push(`Texas taxpayer / sales-tax permit #: ${company.texas_taxpayer_number}`);
  }
  y = drawTextBlock(doc, paymentLines, left, y, { size: 8, color: MUTED, width: 340, leading: 11 });

  if (invoice.notes) {
    y += 10;
    doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(10).text('Notes', left, y);
    y += 12;
    doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(invoice.notes, left, y, { width: 340 });
    y = doc.y + 8;
  }

  const thanks = company.thank_you_message || 'Thank you for your business.';
  doc
    .fillColor(MUTED)
    .font('Helvetica-Oblique')
    .fontSize(9)
    .text(thanks, left, Math.max(y + 20, 710), { width: PAGE.width, align: 'center' });

  const pages = doc.bufferedPageRange();
  for (let i = 0; i < pages.count; i += 1) {
    doc.switchToPage(i);
    doc
      .font('Helvetica')
      .fontSize(7)
      .fillColor(MUTED)
      .text(
        `${invoiceNumber} · Page ${i + 1} of ${pages.count} · Generated locally by Ledger Local`,
        left,
        752,
        { width: PAGE.width, align: 'center' }
      );
  }
}

function generateInvoicePdfBuffer(invoiceId) {
  const invoice = db.getInvoice(invoiceId);
  if (!invoice) throw new Error('Invoice not found');
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      margin: 50,
      size: 'LETTER',
      bufferPages: true,
      info: {
        Title: invoice.invoice_number || `Invoice ${invoice.id}`,
        Author: db.getCompanyProfile().display_name || 'Ledger Local',
        Subject: `Invoice for ${invoice.customer_name || 'customer'}`,
      },
    });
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
