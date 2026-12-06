const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const db = require('../electron/db');
const { generateInvoicePdfBuffer } = require('../electron/pdf');

const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function pdfText(buffer) {
  const raw = buffer.toString('latin1');
  let text = '';
  const re = /(?:^|\n)stream\r?\n/g;
  let match;
  while ((match = re.exec(raw))) {
    const start = match.index + match[0].length;
    const end = raw.indexOf('\nendstream', start);
    if (end < 0) continue;
    const data = Buffer.from(raw.slice(start, end), 'latin1');
    let content = '';
    try {
      content = zlib.inflateSync(data).toString('latin1');
    } catch (_) {
      try {
        content = zlib.inflateRawSync(data).toString('latin1');
      } catch (_) {
        continue;
      }
    }
    const hex = /<([0-9A-Fa-f]+)>/g;
    let piece;
    while ((piece = hex.exec(content))) {
      const bytes = piece[1];
      if (bytes.length % 2) continue;
      for (let i = 0; i < bytes.length; i += 2) {
        text += String.fromCharCode(parseInt(bytes.substr(i, 2), 16));
      }
    }
  }
  return text;
}

function pageCount(buffer) {
  const raw = buffer.toString('latin1');
  const spaced = raw.match(/\/Type\s*\/Page(?!s)/g) || [];
  return spaced.length;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-invoice-pdf-'));
  await db.initDatabase(dir);
  db.updateCompanyProfile({
    legal_name: 'Faulkner Consulting LLC',
    dba_name: 'Faulkner Studio',
    contact_name: 'Andrew Faulkner',
    phone: '512-555-0142',
    email: 'billing@faulkner.example',
    website: 'https://faulkner.example',
    address_line1: '100 Congress Ave',
    address_line2: 'Ste 200',
    city: 'Austin',
    state: 'TX',
    postal_code: '78701',
    ein: '12-3456789',
    texas_taxpayer_number: '32012345678',
    payment_terms: 'Net 30',
    payment_instructions: 'ACH to First National, routing 111000025, account ending 4321.',
    thank_you_message: 'Thank you for your business.',
    default_sales_tax_rate: 0.0825,
    sells_taxable_items: true,
    require_complete: true,
  });
  db.setCompanyLogo({ mimeType: 'image/png', base64: TINY_PNG });

  const customer = db.createCustomer({
    name: 'Northwind Goods LLC',
    email: 'owner@northwind.example',
    billing_email: 'ap@northwind.example',
    billing_address_line1: '500 Market St',
    billing_city: 'Dallas',
    billing_state: 'TX',
    billing_postal_code: '75201',
    shipping_address_line1: '900 Harbor Rd',
    shipping_city: 'Houston',
    shipping_state: 'TX',
    shipping_postal_code: '77002',
    account_number: 'NW-100',
    tax_id: '75-1234567',
    payment_terms: 'Net 15',
    contacts: [{ name: 'Ada Lopez', title: 'Accounts payable', email: 'ap@northwind.example', is_billing: true }],
  });

  const invoice = db.createInvoice({
    customer_id: customer.id,
    status: 'sent',
    issue_date: '2026-12-06',
    service_date: '2026-12-01',
    po_number: 'PO-4481',
    payment_terms: 'Net 15',
    taxable: true,
    sales_tax_rate: 0.0825,
    discount_amount: 40,
    late_fee_terms: '1.5% per month after the due date.',
    notes: 'Phase 2 covers the homepage and contact page.',
    items: [
      {
        description: 'Website redesign - Phase 2, homepage and contact page',
        quantity: 2,
        unit_price: 150,
        taxable: true,
      },
      { description: 'Printed filing copies', quantity: 1, unit_price: 40, taxable: false },
    ],
  });

  assert(invoice.invoice_number === 'INV-2026-0001', `number ${invoice.invoice_number}`);
  assert(invoice.due_date === '2026-12-21', `due ${invoice.due_date}`);
  assert(invoice.subtotal === 340, `subtotal ${invoice.subtotal}`);
  assert(invoice.discount_amount === 40, `discount ${invoice.discount_amount}`);
  assert(invoice.taxable_subtotal === 264.71, `taxable base ${invoice.taxable_subtotal}`);
  assert(invoice.nontaxable_subtotal === 35.29, `nontaxable ${invoice.nontaxable_subtotal}`);
  assert(invoice.sales_tax_amount === 21.84, `tax ${invoice.sales_tax_amount}`);
  assert(invoice.total === 321.84, `total ${invoice.total}`);
  assert(invoice.journal_entry_id, 'missing journal link');

  const entry = db.getJournalEntry(invoice.journal_entry_id);
  const debits = Math.round(entry.lines.reduce((sum, line) => sum + Number(line.debit), 0) * 100) / 100;
  const credits = Math.round(entry.lines.reduce((sum, line) => sum + Number(line.credit), 0) * 100) / 100;
  assert(debits === credits && debits === 321.84, `journal ${debits} vs ${credits}`);

  const first = await generateInvoicePdfBuffer(invoice.id);
  assert(first.buffer.slice(0, 5).toString() === '%PDF-', 'not a pdf');
  assert(first.fileName === 'INV-2026-0001_Northwind Goods LLC.pdf', first.fileName);
  const raw = first.buffer.toString('latin1');
  assert(/\/Subtype\s*\/Image/.test(raw) || /\/Image/.test(raw), 'logo image missing');
  const text = pdfText(first.buffer);
  const needles = [
    'INVOICE',
    'Faulkner Studio',
    'Faulkner Consulting LLC',
    '100 Congress Ave',
    'Austin',
    '78701',
    '512-555-0142',
    'billing@faulkner.example',
    'https://faulkner.example',
    'INV-2026-0001',
    'December 6, 2026',
    'December 21, 2026',
    'December 1, 2026',
    'PO-4481',
    'Net 15',
    'AMOUNT DUE',
    '$321.84',
    'Bill to',
    'Ship to',
    'Northwind Goods LLC',
    'Ada Lopez',
    '500 Market St',
    'Dallas',
    '900 Harbor Rd',
    'Houston',
    'NW-100',
    '75-1234567',
    'Website redesign - Phase 2, homepage and contact page',
    'Printed filing copies',
    'Non-taxable',
    'Subtotal',
    'Discount',
    '$340.00',
    '-$40.00',
    'Taxable amount',
    '$264.71',
    'Texas sales tax',
    '$21.84',
    'Texas sales and use tax',
    '8.250%',
    'Total due',
    'ACH to First National',
    '12-3456789',
    '32012345678',
    '1.5% per month after the due date.',
    'Thank you for your business.',
    'Phase 2 covers the homepage and contact page.',
    `Journal #${invoice.journal_entry_id}`,
    'Page 1 of',
  ];
  needles.forEach((needle) => assert(text.includes(needle), `PDF missing: ${needle}`));

  const stored = db.getInvoice(invoice.id);
  assert(stored.issued_pdf && stored.issued_pdf.kind === 'issued', 'issued pdf not stored');
  assert(stored.issued_pdf.sha256 === first.sha256, 'stored hash mismatch');
  assert(stored.issued_pdf.journal_entry_id === invoice.journal_entry_id, 'pdf not linked to journal');

  db.updateCompanyProfile({ legal_name: 'Changed Name LLC' });
  const second = await generateInvoicePdfBuffer(invoice.id);
  const secondText = pdfText(second.buffer);
  assert(second.sha256 === first.sha256, 'issued PDF changed after company edit');
  assert(secondText.includes('Faulkner Consulting LLC'), 'issued PDF dropped original legal name');
  assert(!secondText.includes('Changed Name LLC'), 'issued PDF picked up a later company name');
  const still = db.getInvoice(invoice.id);
  assert(still.issued_pdf.id === stored.issued_pdf.id, 'issued archive row was duplicated');

  const draft = db.createInvoice({
    customer_id: customer.id,
    status: 'draft',
    issue_date: '2026-12-06',
    taxable: false,
    exemption_note: 'Exemption or resale certificate on file.',
    items: [{ description: 'Draft discovery workshop', quantity: 1, unit_price: 80, taxable: false }],
  });
  const draftPdf = await generateInvoicePdfBuffer(draft.id);
  const draftAgain = await generateInvoicePdfBuffer(draft.id);
  assert(draftPdf.sha256 === draftAgain.sha256, 'draft preview hash unstable');
  const draftText = pdfText(draftPdf.buffer);
  assert(draftText.includes('DRAFT'), 'draft banner missing');
  assert(draftText.includes('Changed Name LLC'), 'draft PDF should use the current company profile');
  assert(draftText.includes('Exemption or resale certificate on file.'), 'exemption note missing');
  const draftRow = db.getInvoice(draft.id);
  assert(!draftRow.issued_pdf, 'draft was frozen as issued');
  assert(draftRow.latest_pdf.kind === 'preview', 'draft preview was not recorded');

  const manyItems = Array.from({ length: 40 }, (_, index) => ({
    description: `Consulting block ${index + 1}`,
    quantity: 1,
    unit_price: 25,
    taxable: true,
  }));
  const longInvoice = db.createInvoice({
    customer_id: customer.id,
    status: 'sent',
    issue_date: '2026-12-06',
    taxable: true,
    sales_tax_rate: 0.0825,
    items: manyItems,
  });
  const longPdf = await generateInvoicePdfBuffer(longInvoice.id);
  const pages = pageCount(longPdf.buffer);
  assert(pages === 2, `expected 2 pages, saw ${pages}`);
  const longText = pdfText(longPdf.buffer);
  assert(longText.includes('Page 1 of'), 'missing first page footer');
  assert(longText.includes('Page 2 of'), 'missing continued page footer');
  assert(longText.includes('Consulting block 40'), 'last line missing');
  assert(longText.includes('Total due'), 'totals missing on long invoice');

  const summary = db.salesTaxSummary(2026);
  const expectedBase = Math.round((invoice.taxable_subtotal + longInvoice.taxable_subtotal) * 100) / 100;
  assert(summary.taxableSales === expectedBase, `sales tax base ${summary.taxableSales} != ${expectedBase}`);

  const out = path.join(dir, first.fileName);
  fs.writeFileSync(out, first.buffer);
  console.log(
    JSON.stringify(
      {
        ok: true,
        invoiceNumber: invoice.invoice_number,
        total: invoice.total,
        taxableSubtotal: invoice.taxable_subtotal,
        salesTax: invoice.sales_tax_amount,
        journalEntryId: invoice.journal_entry_id,
        sha256: first.sha256,
        pages,
        pdf: out,
      },
      null,
      2
    )
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
