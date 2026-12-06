const crypto = require('crypto');
const fs = require('fs');
const PDFDocument = require('pdfkit');
const db = require('./db');

const ACCENT = '#1f6b4a';
const INK = '#1d2a24';
const MUTED = '#5f6f66';
const LINE = '#d8ddd6';
const LEFT = 50;
const RIGHT = 562;
const WIDTH = RIGHT - LEFT;
const BOTTOM = 728;
const FOOTER_Y = 746;

function formatMoney(value) {
  const amount = Number(value || 0);
  const sign = amount < 0 ? '-' : '';
  return `${sign}$${Math.abs(amount).toFixed(2)}`;
}

function formatDate(value) {
  if (!value) return '—';
  const [year, month, day] = String(value).split('-').map(Number);
  if (!year || !month || !day) return String(value);
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}

function formatRate(rate) {
  return `${(Number(rate) * 100).toFixed(3)}%`;
}

function suggestedPdfName(model) {
  const safe =
    String(model.customer_name || 'customer')
      .replace(/[<>:"/\\|?*]+/g, '-')
      .trim()
      .slice(0, 40) || 'customer';
  return `${model.invoiceNumber || `INV-${model.id}`}_${safe}.pdf`;
}

function addressLines(parts) {
  const lines = [];
  const street = [parts.line1, parts.line2].filter(Boolean).join(', ');
  if (street) lines.push(street);
  const city = [parts.city, parts.state, parts.postal].filter(Boolean).join(', ');
  if (city) lines.push(city);
  return lines;
}

function companyLines(company) {
  const display = company.display_name || company.legal_name || 'Versa';
  const lines = [display];
  if (company.legal_name && company.legal_name !== display) lines.push(company.legal_name);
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
  return lines.filter(Boolean);
}

function normAddr(parts) {
  return ['line1', 'line2', 'city', 'state', 'postal']
    .map((key) => String(parts[key] || '').trim().toLowerCase())
    .join('|');
}

function billToLines(model) {
  const customer = model.customer || {};
  const lines = [model.customer_name || customer.name || '—'];
  const contacts = customer.contacts || [];
  const billing = contacts.find((c) => c.is_billing) || contacts.find((c) => c.is_primary);
  if (billing?.name) lines.push(`Attn: ${billing.name}`);
  lines.push(
    ...addressLines({
      line1: customer.billing_address_line1 || customer.address,
      line2: customer.billing_address_line2,
      city: customer.billing_city,
      state: customer.billing_state,
      postal: customer.billing_postal_code,
    })
  );
  const email = customer.billing_email || customer.email || billing?.email;
  if (email) lines.push(email);
  if (customer.account_number) lines.push(`Account #: ${customer.account_number}`);
  if (customer.tax_id) lines.push(`Tax ID: ${customer.tax_id}`);
  return lines;
}

function shipToLines(model) {
  const customer = model.customer || {};
  const ship = {
    line1: customer.shipping_address_line1,
    line2: customer.shipping_address_line2,
    city: customer.shipping_city,
    state: customer.shipping_state,
    postal: customer.shipping_postal_code,
  };
  if (!ship.line1 && !ship.city && !ship.state) return null;
  const bill = {
    line1: customer.billing_address_line1 || customer.address,
    line2: customer.billing_address_line2,
    city: customer.billing_city,
    state: customer.billing_state,
    postal: customer.billing_postal_code,
  };
  if (normAddr(ship) === normAddr(bill)) return null;
  return [model.customer_name || customer.name || '—', ...addressLines(ship)];
}

function buildModel(invoice, company) {
  const contacts = (invoice.customer?.contacts || []).map((contact) => ({
    name: contact.name || '',
    email: contact.email || '',
    is_billing: !!contact.is_billing,
    is_primary: !!contact.is_primary,
  }));
  const customer = invoice.customer
    ? {
        name: invoice.customer.name || '',
        email: invoice.customer.email || '',
        address: invoice.customer.address || '',
        billing_email: invoice.customer.billing_email || '',
        billing_address_line1: invoice.customer.billing_address_line1 || '',
        billing_address_line2: invoice.customer.billing_address_line2 || '',
        billing_city: invoice.customer.billing_city || '',
        billing_state: invoice.customer.billing_state || '',
        billing_postal_code: invoice.customer.billing_postal_code || '',
        shipping_address_line1: invoice.customer.shipping_address_line1 || '',
        shipping_address_line2: invoice.customer.shipping_address_line2 || '',
        shipping_city: invoice.customer.shipping_city || '',
        shipping_state: invoice.customer.shipping_state || '',
        shipping_postal_code: invoice.customer.shipping_postal_code || '',
        account_number: invoice.customer.account_number || '',
        tax_id: invoice.customer.tax_id || '',
        tax_exempt: !!invoice.customer.tax_exempt,
        contacts,
      }
    : null;
  return {
    id: invoice.id,
    invoiceNumber: invoice.invoice_number,
    status: invoice.status || 'draft',
    issue_date: invoice.issue_date || '',
    due_date: invoice.due_date || '',
    service_date: invoice.service_date || '',
    po_number: invoice.po_number || '',
    payment_terms: invoice.payment_terms || company.payment_terms || 'Net 30',
    notes: invoice.notes || '',
    exemption_note: invoice.exemption_note || '',
    late_fee_terms: invoice.late_fee_terms || '',
    taxable: !!invoice.taxable,
    sales_tax_rate: Number(invoice.sales_tax_rate) || 0,
    sales_tax_amount: Number(invoice.sales_tax_amount) || 0,
    subtotal: Number(invoice.subtotal) || 0,
    discount_amount: Number(invoice.discount_amount) || 0,
    taxable_subtotal: Number(invoice.taxable_subtotal) || 0,
    nontaxable_subtotal: Number(invoice.nontaxable_subtotal) || 0,
    total: Number(invoice.total) || 0,
    journal_entry_id: invoice.journal_entry_id || null,
    customer_name: invoice.customer_name || '',
    items: (invoice.items || []).map((item) => ({
      description: item.description || '',
      quantity: Number(item.quantity) || 0,
      unit_price: Number(item.unit_price) || 0,
      taxable: item.taxable !== false && Number(item.taxable) !== 0,
      line_total: Number(item.line_total != null ? item.line_total : Number(item.quantity) * Number(item.unit_price)) || 0,
    })),
    customer,
    company: {
      legal_name: company.legal_name || '',
      dba_name: company.dba_name || '',
      display_name: company.display_name || company.legal_name || 'Versa',
      phone: company.phone || '',
      email: company.email || '',
      website: company.website || '',
      address_line1: company.address_line1 || '',
      address_line2: company.address_line2 || '',
      city: company.city || '',
      state: company.state || '',
      postal_code: company.postal_code || '',
      ein: company.ein || '',
      texas_taxpayer_number: company.texas_taxpayer_number || '',
      payment_terms: company.payment_terms || 'Net 30',
      payment_instructions: company.payment_instructions || '',
      thank_you_message: company.thank_you_message || 'Thank you for your business.',
      logo_mime: company.logo_mime || '',
      logo_base64: company.logo_base64 || '',
      has_logo: !!company.has_logo,
    },
  };
}

function drawLines(doc, lines, x, y, width, options = {}) {
  const size = options.size || 9;
  let cursor = y;
  (lines || []).forEach((line, index) => {
    const bold = options.boldFirst && index === 0;
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? size + 1 : size);
    doc.fillColor(bold ? INK : options.color || INK);
    const text = String(line);
    const height = doc.heightOfString(text, { width });
    doc.text(text, x, cursor, { width });
    cursor += height + 2;
  });
  return cursor;
}

function drawLogo(doc, company, x, y) {
  if (!company?.logo_base64) return 0;
  try {
    const image = Buffer.from(company.logo_base64, 'base64');
    doc.image(image, x, y, { fit: [100, 52] });
    return 112;
  } catch (_) {
    return 0;
  }
}

function drawContinuedHeader(doc, model) {
  doc.rect(0, 0, 612, 8).fill(ACCENT);
  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(11).text('INVOICE', LEFT, 18, {
    width: 120,
    lineBreak: false,
  });
  doc.fillColor(INK).font('Helvetica').fontSize(9).text(
    `${model.invoiceNumber}  ·  ${model.company.display_name || model.company.legal_name || ''}`,
    180,
    20,
    { width: 382, align: 'right', lineBreak: false }
  );
  doc.moveTo(LEFT, 36).lineTo(RIGHT, 36).strokeColor(ACCENT).lineWidth(1).stroke();
  return 48;
}

function drawFirstHeader(doc, model) {
  const company = model.company || {};
  doc.rect(0, 0, 612, 8).fill(ACCENT);
  const top = 22;
  const logoGap = drawLogo(doc, company, LEFT, top);
  const textX = LEFT + logoGap;
  const textWidth = Math.max(150, 300 - logoGap);
  const companyEnd = drawLines(doc, companyLines(company), textX, top, textWidth, {
    size: 9,
    boldFirst: true,
    color: MUTED,
  });

  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(22).text('INVOICE', 360, top, {
    width: 202,
    align: 'right',
    lineBreak: false,
  });

  const meta = [
    ['Invoice #', model.invoiceNumber],
    ['Invoice date', formatDate(model.issue_date)],
    ['Due date', formatDate(model.due_date)],
  ];
  if (model.service_date) meta.push(['Service date', formatDate(model.service_date)]);
  meta.push(['Terms', model.payment_terms || 'Net 30']);
  if (model.po_number) meta.push(['PO number', model.po_number]);
  meta.push(['Status', String(model.status || '').toUpperCase()]);

  let metaY = top + 28;
  meta.forEach(([label, value]) => {
    doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(label, 360, metaY, { width: 78, lineBreak: false });
    doc.fillColor(INK).font('Helvetica-Bold').fontSize(9).text(String(value), 440, metaY, {
      width: 122,
      align: 'right',
      lineBreak: false,
    });
    metaY += 13;
  });

  const boxY = metaY + 6;
  doc.roundedRect(360, boxY, 202, 48, 6).fillAndStroke('#eef6f1', ACCENT);
  doc.fillColor(MUTED).font('Helvetica').fontSize(8).text('AMOUNT DUE', 372, boxY + 6, { lineBreak: false });
  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(16).text(formatMoney(model.total), 372, boxY + 18, {
    width: 178,
    lineBreak: false,
  });
  doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(`Due ${formatDate(model.due_date)}`, 372, boxY + 36, {
    width: 178,
    lineBreak: false,
  });

  return Math.max(companyEnd, boxY + 48) + 16;
}

function drawParties(doc, model, y) {
  if (model.status === 'draft' || model.status === 'void') {
    const voided = model.status === 'void';
    doc.rect(LEFT, y, WIDTH, 16).fill(voided ? '#f7e8e8' : '#fff8e8');
    doc
      .fillColor(voided ? '#8a3030' : '#5a4a22')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text(
        voided ? 'VOID — this invoice is not payable.' : 'DRAFT — not posted to the ledger.',
        LEFT + 8,
        y + 4,
        { width: WIDTH - 16, lineBreak: false }
      );
    y += 24;
  }

  const bill = billToLines(model);
  const ship = shipToLines(model);
  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(10).text('Bill to', LEFT, y, { lineBreak: false });
  if (ship) {
    doc.text('Ship to', 320, y, { lineBreak: false });
  }
  y += 14;
  const billEnd = drawLines(doc, bill, LEFT, y, ship ? 250 : 400, { size: 9, boldFirst: true, color: INK });
  const shipEnd = ship ? drawLines(doc, ship, 320, y, 242, { size: 9, boldFirst: true, color: INK }) : y;
  return Math.max(billEnd, shipEnd) + 14;
}

function drawTableHeader(doc, y) {
  doc.moveTo(LEFT, y).lineTo(RIGHT, y).strokeColor(ACCENT).lineWidth(1.2).stroke();
  y += 7;
  doc.fillColor(MUTED).font('Helvetica-Bold').fontSize(8);
  doc.text('DESCRIPTION', LEFT, y, { width: 270, lineBreak: false });
  doc.text('QTY', 330, y, { width: 50, align: 'right', lineBreak: false });
  doc.text('RATE', 390, y, { width: 70, align: 'right', lineBreak: false });
  doc.text('AMOUNT', 470, y, { width: 92, align: 'right', lineBreak: false });
  y += 12;
  doc.moveTo(LEFT, y).lineTo(RIGHT, y).strokeColor(LINE).lineWidth(0.7).stroke();
  return y + 8;
}

function mixedTax(model) {
  if (!model.taxable) return false;
  const items = model.items || [];
  return items.some((item) => item.taxable === false) && items.some((item) => item.taxable !== false);
}

function drawTable(doc, model, y) {
  const markNonTaxable = mixedTax(model);
  y = drawTableHeader(doc, y);
  const items = model.items || [];
  items.forEach((item, index) => {
    const description = item.description || '';
    doc.font('Helvetica').fontSize(9);
    const descHeight = Math.max(12, doc.heightOfString(description, { width: 270 }));
    const extra = markNonTaxable && item.taxable === false ? 12 : 0;
    const rowHeight = descHeight + extra + 8;
    if (y + rowHeight > BOTTOM) {
      doc.addPage();
      y = drawContinuedHeader(doc, model);
      y = drawTableHeader(doc, y);
    }
    if (index % 2 === 1) {
      doc.rect(LEFT, y - 3, WIDTH, rowHeight).fill('#f7faf8');
    }
    doc.fillColor(INK).font('Helvetica').fontSize(9).text(description, LEFT, y, { width: 270 });
    doc.text(String(item.quantity), 330, y, { width: 50, align: 'right', lineBreak: false });
    doc.text(formatMoney(item.unit_price), 390, y, { width: 70, align: 'right', lineBreak: false });
    const lineTotal = item.line_total != null ? item.line_total : Number(item.quantity) * Number(item.unit_price);
    doc.text(formatMoney(lineTotal), 470, y, { width: 92, align: 'right', lineBreak: false });
    if (extra) {
      doc.fillColor(MUTED).font('Helvetica').fontSize(8).text('Non-taxable', LEFT, y + descHeight + 1, {
        width: 270,
        lineBreak: false,
      });
    }
    y += rowHeight;
  });
  if (!items.length) {
    doc.fillColor(MUTED).font('Helvetica').fontSize(9).text('No line items', LEFT, y);
    y += 16;
  }
  doc.moveTo(LEFT, y).lineTo(RIGHT, y).strokeColor(LINE).lineWidth(0.7).stroke();
  return y + 12;
}

function paymentLines(model) {
  const company = model.company || {};
  const lines = [`Terms: ${model.payment_terms || company.payment_terms || 'Net 30'}`];
  lines.push(
    company.payment_instructions ||
      'Please remit by the due date. ACH, check, or card accepted as arranged.'
  );
  if (model.late_fee_terms) lines.push(`Late fee: ${model.late_fee_terms}`);
  if (company.ein) lines.push(`EIN: ${company.ein}`);
  if (company.texas_taxpayer_number) {
    lines.push(`Texas sales-tax permit / taxpayer #: ${company.texas_taxpayer_number}`);
  }
  return lines;
}

function taxCaption(model) {
  const customer = model.customer || {};
  const exempt = !model.taxable || Number(model.sales_tax_amount) === 0;
  if (exempt) {
    const note =
      model.exemption_note ||
      (customer.tax_exempt ? 'Exemption or resale certificate on file.' : 'No sales tax charged.');
    return `Exempt sale. ${note} Texas sales and use tax is stated separately.`;
  }
  return `Texas sales and use tax is stated separately on taxable amount ${formatMoney(model.taxable_subtotal)} at ${formatRate(model.sales_tax_rate)}.`;
}

function drawTotalsAndPayment(doc, model, y) {
  const payment = paymentLines(model);
  doc.font('Helvetica').fontSize(8);
  const paymentHeight = payment.reduce((sum, line) => sum + doc.heightOfString(line, { width: 280 }) + 3, 28);
  const noteHeight = model.notes ? 28 + doc.heightOfString(model.notes, { width: WIDTH }) : 0;
  const blockHeight = Math.max(110, paymentHeight) + noteHeight + 28;
  if (y + blockHeight > BOTTOM) {
    doc.addPage();
    y = drawContinuedHeader(doc, model);
  }

  const start = y;
  let right = start;
  const row = (label, value, opts = {}) => {
    doc
      .font(opts.bold ? 'Helvetica-Bold' : 'Helvetica')
      .fontSize(opts.bold ? 12 : 9)
      .fillColor(opts.accent ? ACCENT : MUTED)
      .text(label, 330, right, { width: 120, lineBreak: false });
    doc
      .fillColor(opts.accent ? ACCENT : INK)
      .text(value, 450, right, { width: 112, align: 'right', lineBreak: false });
    right += opts.bold ? 18 : 14;
  };

  row('Subtotal', formatMoney(model.subtotal));
  if (Number(model.discount_amount) > 0) row('Discount', formatMoney(-Number(model.discount_amount)));
  row('Taxable amount', formatMoney(model.taxable_subtotal));
  if (Number(model.nontaxable_subtotal) > 0) row('Non-taxable', formatMoney(model.nontaxable_subtotal));
  if (Number(model.sales_tax_rate) > 0) row('Tax rate', formatRate(model.sales_tax_rate));
  const taxLabel = Number(model.sales_tax_amount) > 0 || model.taxable ? 'Texas sales tax' : 'Sales tax';
  row(taxLabel, Number(model.sales_tax_amount) > 0 ? formatMoney(model.sales_tax_amount) : 'Exempt');
  row('Total due', formatMoney(model.total), { bold: true, accent: true });

  doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(10).text('Payment', LEFT, start, { lineBreak: false });
  let left = drawLines(doc, payment, LEFT, start + 14, 270, { size: 8, color: MUTED });
  doc.font('Helvetica').fontSize(7).fillColor(MUTED);
  const caption = taxCaption(model);
  const captionHeight = doc.heightOfString(caption, { width: 270 });
  if (left + captionHeight > BOTTOM) {
    doc.addPage();
    left = drawContinuedHeader(doc, model);
  }
  doc.text(caption, LEFT, left + 4, { width: 270 });
  left = doc.y;

  y = Math.max(left, right) + 12;
  if (model.notes) {
    if (y + 36 > BOTTOM) {
      doc.addPage();
      y = drawContinuedHeader(doc, model);
    }
    doc.fillColor(ACCENT).font('Helvetica-Bold').fontSize(10).text('Notes', LEFT, y, { lineBreak: false });
    y += 14;
    doc.fillColor(MUTED).font('Helvetica').fontSize(8).text(model.notes, LEFT, y, { width: WIDTH });
    y = doc.y + 10;
  }

  const thanks = model.company?.thank_you_message || 'Thank you for your business.';
  if (y + 20 > BOTTOM) {
    doc.addPage();
    y = drawContinuedHeader(doc, model);
  }
  doc.fillColor(MUTED).font('Helvetica-Oblique').fontSize(9).text(thanks, LEFT, y, {
    width: WIDTH,
    align: 'center',
  });
}

function stampFooters(doc, model) {
  const range = doc.bufferedPageRange();
  const journal = model.journal_entry_id ? ` · Journal #${model.journal_entry_id}` : '';
  for (let i = 0; i < range.count; i += 1) {
    doc.switchToPage(range.start + i);
    doc
      .font('Helvetica')
      .fontSize(8)
      .fillColor(MUTED)
      .text(
        `${model.invoiceNumber} · Page ${i + 1} of ${range.count}${journal} · Versa`,
        LEFT,
        FOOTER_Y,
        { width: WIDTH, align: 'center', lineBreak: false }
      );
  }
}

function drawInvoice(doc, model) {
  let y = drawFirstHeader(doc, model);
  y = drawParties(doc, model, y);
  y = drawTable(doc, model, y);
  drawTotalsAndPayment(doc, model, y);
  stampFooters(doc, model);
}

function renderInvoicePdf(model, stampIso) {
  const stamp = stampIso ? new Date(stampIso) : new Date();
  const company = model.company || {};
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'LETTER',
      bufferPages: true,
      margins: { top: 18, bottom: 28, left: 50, right: 50 },
      info: {
        Title: model.invoiceNumber || `Invoice ${model.id}`,
        Author: company.legal_name || company.display_name || 'Versa',
        Subject: `Invoice ${model.invoiceNumber || model.id} for ${model.customer_name || 'customer'}`,
        Creator: 'Versa',
        CreationDate: stamp,
        ModDate: stamp,
      },
    });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    drawInvoice(doc, model);
    doc.end();
  });
}

function draftStamp(invoice) {
  const raw = String(invoice.updated_at || '').trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw)) return `${raw.replace(' ', 'T')}Z`;
  return new Date().toISOString();
}

async function generateInvoicePdfBuffer(invoiceId) {
  const invoice = db.getInvoice(invoiceId);
  if (!invoice) throw new Error('Invoice not found');
  const posted = invoice.status === 'sent' || invoice.status === 'paid';
  const issued = posted ? db.getIssuedInvoiceModel(invoiceId) : null;
  let model = issued;
  let stamp = issued?.frozen_at || '';
  if (!model) {
    model = JSON.parse(JSON.stringify(buildModel(invoice, db.getCompanyProfile())));
    stamp = posted ? new Date().toISOString() : draftStamp(invoice);
    model.frozen_at = stamp;
  }
  const buffer = await renderInvoicePdf(model, model.frozen_at || stamp);
  const fileName = suggestedPdfName(model);
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  db.recordInvoicePdf(invoice.id, {
    kind: posted ? 'issued' : 'preview',
    fileName,
    sha256,
    byteLength: buffer.length,
    journalEntryId: model.journal_entry_id || null,
    renderModel: posted ? model : null,
  });
  return {
    buffer,
    invoice,
    fileName,
    invoiceNumber: model.invoiceNumber,
    sha256,
  };
}

async function generateInvoicePdf(invoiceId, filePath) {
  const { buffer, invoice, sha256, fileName } = await generateInvoicePdfBuffer(invoiceId);
  fs.writeFileSync(filePath, buffer);
  return { ok: true, path: filePath, invoiceId: invoice.id, sha256, fileName };
}

module.exports = {
  generateInvoicePdf,
  generateInvoicePdfBuffer,
  suggestedPdfName,
  buildModel,
};
