const core = require('./core');
const { SALES_TAX } = require('../tax-constants');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;

function accountByCode(...args) { return require('./accounts').accountByCode(...args); }
function createJournalEntry(...args) { return require('./journal').createJournalEntry(...args); }
function getCustomer(...args) { return require('./customers').getCustomer(...args); }
function getEntityProfile(...args) { return require('./company').getEntityProfile(...args); }

const INVOICE_STATUSES = new Set(['draft', 'sent', 'paid', 'void']);

function formatInvoiceNumber(invoiceOrId, issueDate) {
  const id = invoiceOrId && typeof invoiceOrId === 'object' ? invoiceOrId.id : invoiceOrId;
  const date = invoiceOrId && typeof invoiceOrId === 'object' ? invoiceOrId.issue_date : issueDate;
  const year = /^\d{4}/.test(String(date || '')) ? String(date).slice(0, 4) : String(currentYear());
  return `INV-${year}-${String(Number(id) || 0).padStart(4, '0')}`;
}

function lineExtension(item) {
  return money(Number(item?.quantity) * Number(item?.unit_price));
}

function itemIsTaxable(item) {
  if (item == null) return true;
  if (item.taxable === false || item.taxable === 0 || item.taxable === '0') return false;
  return true;
}

function addDaysIso(iso, days) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  if (Number.isNaN(date.getTime())) return String(iso || today());
  date.setDate(date.getDate() + Number(days || 0));
  const yy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function dueDateFromTerms(issueDate, terms) {
  const issue = String(issueDate || today()).slice(0, 10);
  const text = String(terms || '').toLowerCase();
  if (/due on receipt|due upon receipt|upon receipt|\bcod\b/.test(text)) return issue;
  const net = text.match(/net\s*(\d+)/);
  if (net) return addDaysIso(issue, Number(net[1]));
  return addDaysIso(issue, 30);
}

function resolveDueDate(issueDate, dueDate, terms) {
  const explicit = String(dueDate || '').trim();
  if (explicit) return explicit.slice(0, 10);
  return dueDateFromTerms(issueDate, terms);
}

function summarizeInvoice(inv) {
  return {
    ...inv,
    taxable: Number(inv.taxable) === 1,
    discount_amount: money(inv.discount_amount || 0),
    taxable_subtotal: money(inv.taxable_subtotal || 0),
    nontaxable_subtotal: money(inv.nontaxable_subtotal || 0),
    po_number: inv.po_number || '',
    payment_terms: inv.payment_terms || '',
    exemption_note: inv.exemption_note || '',
    late_fee_terms: inv.late_fee_terms || '',
    service_date: inv.service_date || '',
    invoice_number: formatInvoiceNumber(inv),
  };
}

const INVOICE_DOC_PUBLIC =
  'id, invoice_id, kind, file_name, sha256, byte_length, journal_entry_id, generated_at';

function issuedInvoiceDocument(invoiceId) {
  return (
    queryAll(
      `SELECT ${INVOICE_DOC_PUBLIC} FROM invoice_documents
       WHERE invoice_id = ? AND kind = 'issued'
       ORDER BY id ASC LIMIT 1`,
      [Number(invoiceId)]
    )[0] || null
  );
}

function latestInvoiceDocument(invoiceId, kind) {
  const params = [Number(invoiceId)];
  let sql = `SELECT ${INVOICE_DOC_PUBLIC} FROM invoice_documents WHERE invoice_id = ?`;
  if (kind) {
    sql += ` AND kind = ?`;
    params.push(String(kind));
  }
  sql += ` ORDER BY id DESC LIMIT 1`;
  return queryAll(sql, params)[0] || null;
}

function getInvoice(id) {
  assertDb();
  const invoice = queryAll(`SELECT * FROM invoices WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0];
  if (!invoice) return null;
  invoice.items = queryAll(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id`, [Number(id)]).map((item) => ({
    ...item,
    taxable: Number(item.taxable) !== 0,
    line_total: lineExtension(item),
  }));
  Object.assign(invoice, summarizeInvoice(invoice));
  if (invoice.customer_id) invoice.customer = getCustomer(invoice.customer_id);
  invoice.issued_pdf = issuedInvoiceDocument(invoice.id);
  invoice.latest_pdf = invoice.issued_pdf || latestInvoiceDocument(invoice.id);
  if (invoice.deal_id) {
    invoice.deal =
      queryAll(`SELECT id, name, stage, accounting_status FROM deals WHERE id = ?`, [Number(invoice.deal_id)])[0] || null;
  } else {
    invoice.deal = null;
  }
  return invoice;
}

function listInvoices({ status = '', search = '' } = {}) {
  assertDb();
  const params = [];
  let sql = `SELECT * FROM invoices WHERE deleted_at IS NULL`;
  if (status) {
    sql += ` AND status = ?`;
    params.push(String(status));
  }
  if (search) {
    const raw = String(search).trim();
    const invMatch = raw.match(/^inv-\d{4}-(\d+)$/i);
    if (invMatch) {
      sql += ` AND id = ?`;
      params.push(Number(invMatch[1]));
    } else {
      const like = `%${raw.toLowerCase()}%`;
      sql += ` AND (lower(customer_name) LIKE ? OR lower(notes) LIKE ? OR lower(po_number) LIKE ?)`;
      params.push(like, like, like);
    }
  }
  sql += ` ORDER BY issue_date DESC, id DESC`;
  return queryAll(sql, params).map(summarizeInvoice);
}

function replaceInvoiceItems(invoiceId, items) {
  core.database().run(`DELETE FROM invoice_items WHERE invoice_id = ?`, [invoiceId]);
  (items || []).forEach((item) => {
    core.database().run(
      `INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, product_id, taxable)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        invoiceId,
        String(item.description || '').trim(),
        Number(item.quantity) || 0,
        Number(item.unit_price) || 0,
        item.product_id ? Number(item.product_id) : null,
        itemIsTaxable(item) ? 1 : 0,
      ]
    );
  });
}

function computeInvoiceTotals(items, taxable, rate, discountAmount) {
  const rows = items || [];
  const subtotal = money(rows.reduce((sum, item) => sum + lineExtension(item), 0));
  let discount = money(discountAmount);
  if (discount < 0) throw new Error('Discount cannot be negative');
  if (discount > subtotal) throw new Error('Discount cannot exceed the subtotal');
  const net = money(subtotal - discount);
  const taxableGross = taxable
    ? money(rows.reduce((sum, item) => sum + (itemIsTaxable(item) ? lineExtension(item) : 0), 0))
    : 0;
  const share = subtotal > 0 ? taxableGross / subtotal : 0;
  const taxable_subtotal = money(taxableGross - discount * share);
  const nontaxable_subtotal = money(net - taxable_subtotal);
  let sales_tax_rate = 0;
  if (taxable) {
    sales_tax_rate = Math.round((Number(rate) || 0) * 10000) / 10000;
    if (sales_tax_rate < 0 || sales_tax_rate > SALES_TAX.combinedMax + 0.0000001) {
      throw new Error(`Sales tax rate must be between 0 and ${SALES_TAX.combinedMax}`);
    }
  }
  const sales_tax_amount = taxable ? money(taxable_subtotal * sales_tax_rate) : 0;
  return {
    subtotal,
    discount_amount: discount,
    taxable_subtotal,
    nontaxable_subtotal,
    sales_tax_rate,
    sales_tax_amount,
    total: money(net + sales_tax_amount),
  };
}

function getIssuedInvoiceModel(invoiceId) {
  assertDb();
  const row = queryAll(`SELECT render_json FROM invoice_documents
       WHERE invoice_id = ? AND kind = 'issued'
       ORDER BY id ASC LIMIT 1`, [Number(invoiceId)])[0];
  if (!row || !row.render_json) return null;
  try {
    return JSON.parse(row.render_json);
  } catch (_) {
    return null;
  }
}

function recordInvoicePdf(invoiceId, { kind, fileName, sha256, byteLength, journalEntryId, renderModel }) {
  assertDb();
  const docKind = kind === 'issued' ? 'issued' : 'preview';
  if (docKind === 'issued') {
    const existing = issuedInvoiceDocument(invoiceId);
    if (existing) return existing;
  } else {
    const latest = latestInvoiceDocument(invoiceId, 'preview');
    if (latest && latest.sha256 === sha256) return latest;
  }
  const json = docKind === 'issued' && renderModel ? JSON.stringify(renderModel) : '';
  core.database().run(
    `INSERT INTO invoice_documents
      (invoice_id, kind, file_name, sha256, byte_length, journal_entry_id, render_json, generated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    [
      Number(invoiceId),
      docKind,
      String(fileName || 'invoice.pdf'),
      String(sha256 || ''),
      Number(byteLength) || 0,
      journalEntryId == null ? null : Number(journalEntryId),
      json,
    ]
  );
  audit(
    'invoice',
    invoiceId,
    docKind === 'issued' ? 'pdf_issued' : 'pdf_preview',
    `${fileName || ''} ${sha256 || ''}`
  );
  persist();
  return docKind === 'issued' ? issuedInvoiceDocument(invoiceId) : latestInvoiceDocument(invoiceId, 'preview');
}

function postInvoiceJournal(invoice) {
  const revenue =
    invoice.revenue_account_id ||
    accountByCode('4000')?.id;
  const ar = accountByCode('1100')?.id;
  const taxPayable = accountByCode('2100')?.id;
  if (!revenue || !ar) throw new Error('Required AR/Revenue accounts missing');

  const label = invoice.invoice_number || formatInvoiceNumber(invoice);
  const netRevenue = money(Number(invoice.subtotal) - Number(invoice.discount_amount || 0));
  const lines = [{ account_id: ar, description: label, debit: invoice.total, credit: 0 }];
  const items = invoice.items || [];
  const gross = money(items.reduce((sum, item) => sum + lineExtension(item), 0));
  const buckets = new Map();
  if (gross > 0 && items.length) {
    items.forEach((item) => {
      const amount = lineExtension(item);
      if (!amount) return;
      let accountId = revenue;
      if (item.product_id) {
        const product = queryAll(`SELECT income_account_id FROM products WHERE id = ? AND deleted_at IS NULL`, [Number(item.product_id)])[0];
        if (product?.income_account_id) accountId = product.income_account_id;
      }
      buckets.set(accountId, money((buckets.get(accountId) || 0) + netRevenue * (amount / gross)));
    });
  }
  if (!buckets.size) buckets.set(revenue, netRevenue);
  const entries = [...buckets.entries()];
  let allocated = 0;
  entries.forEach(([accountId, amount], index) => {
    const credit = index === entries.length - 1 ? money(netRevenue - allocated) : money(amount);
    allocated = money(allocated + credit);
    if (!credit) return;
    lines.push({
      account_id: accountId,
      description: `${label} revenue`,
      debit: 0,
      credit,
    });
  });
  if (invoice.sales_tax_amount > 0) {
    if (!taxPayable) throw new Error('Sales Tax Payable account missing');
    lines.push({
      account_id: taxPayable,
      description: `${label} Texas sales and use tax`,
      debit: 0,
      credit: invoice.sales_tax_amount,
    });
  }
  return createJournalEntry({
    entry_date: invoice.issue_date,
    memo: `${label} ${invoice.customer_name}`,
    source_type: 'invoice',
    source_id: invoice.id,
    lines,
  });
}

function postInvoicePayment(invoice) {
  const ar = accountByCode('1100')?.id;
  const cash = accountByCode('1000')?.id;
  if (!ar || !cash) throw new Error('Required Cash/AR accounts missing');
  return createJournalEntry({
    entry_date: today(),
    memo: `Payment ${invoice.invoice_number || formatInvoiceNumber(invoice)}`,
    source_type: 'invoice_payment',
    source_id: invoice.id,
    lines: [
      {
        account_id: cash,
        description: `Payment ${invoice.invoice_number || formatInvoiceNumber(invoice)}`,
        debit: invoice.total,
        credit: 0,
      },
      {
        account_id: ar,
        description: `Payment ${invoice.invoice_number || formatInvoiceNumber(invoice)}`,
        debit: 0,
        credit: invoice.total,
      },
    ],
  });
}

function postIssuedInvoice(invoice, status) {
  if (!invoice || invoice.journal_entry_id) return getInvoice(invoice?.id);
  if (status !== 'sent' && status !== 'paid') return invoice;
  if (Number(invoice.suppress_journal) === 1) return invoice;
  if (Number(invoice.defer_on_post) === 1 && core.workApi()) {
    core.workApi().postDeferredInvoice(invoice);
    return getInvoice(invoice.id);
  }
  const entry = postInvoiceJournal(invoice);
  core.database().run(`UPDATE invoices SET journal_entry_id=? WHERE id=?`, [entry.id, invoice.id]);
  return getInvoice(invoice.id);
}

function createInvoice(payload) {
  assertDb();
  const status = String(payload.status || 'draft').toLowerCase();
  if (!INVOICE_STATUSES.has(status)) throw new Error(`Invalid status: ${status}`);
  let customer_name = String(payload.customer_name || '').trim();
  let customer_id = payload.customer_id ? Number(payload.customer_id) : null;
  let customer = null;
  if (customer_id) {
    customer = getCustomer(customer_id);
    if (!customer) throw new Error('Customer not found');
    customer_name = customer.name;
  }
  if (!customer_name) throw new Error('Customer is required');

  const profile = getEntityProfile();
  let items = payload.items || [];
  const taxable = customer?.tax_exempt ? false : !!payload.taxable;
  if (customer?.tax_exempt) items = items.map((item) => ({ ...item, taxable: false }));
  const rate = taxable
    ? Number(payload.sales_tax_rate != null ? payload.sales_tax_rate : profile.default_sales_tax_rate)
    : 0;
  const totals = computeInvoiceTotals(items, taxable, rate, payload.discount_amount);
  const revenue = accountByCode('4000');
  const payment_terms =
    String(payload.payment_terms || customer?.payment_terms || profile.payment_terms || 'Net 30').trim() ||
    'Net 30';
  const po_number = String(payload.po_number || '').trim();
  const issue_date = payload.issue_date || today();
  const due_date = resolveDueDate(issue_date, payload.due_date, payment_terms);
  const service_date = String(payload.service_date || '').trim();
  const exemption_note = String(payload.exemption_note || '').trim();
  const late_fee_terms = String(payload.late_fee_terms || '').trim();

  core.database().run(
    `INSERT INTO invoices
      (customer_id, customer_name, status, issue_date, due_date, service_date, notes, taxable, sales_tax_rate,
       sales_tax_amount, subtotal, discount_amount, taxable_subtotal, nontaxable_subtotal, total,
       revenue_account_id, po_number, payment_terms, exemption_note, late_fee_terms, deal_id, quote_id,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    [
      customer_id,
      customer_name,
      status,
      issue_date,
      due_date,
      service_date,
      String(payload.notes || '').trim(),
      taxable ? 1 : 0,
      totals.sales_tax_rate,
      totals.sales_tax_amount,
      totals.subtotal,
      totals.discount_amount,
      totals.taxable_subtotal,
      totals.nontaxable_subtotal,
      totals.total,
      revenue?.id || null,
      po_number,
      payment_terms,
      exemption_note,
      late_fee_terms,
      payload.deal_id ? Number(payload.deal_id) : null,
      payload.quote_id ? Number(payload.quote_id) : null,
    ]
  );
  const id = lastId();
  replaceInvoiceItems(id, items);
  let invoice = getInvoice(id);

  if (status === 'sent' || status === 'paid') postIssuedInvoice(invoice, status);
  if (status === 'paid') {
    invoice = getInvoice(id);
    if (!invoice.payment_journal_entry_id && !Number(invoice.suppress_journal)) {
      const pay = postInvoicePayment(invoice);
      core.database().run(`UPDATE invoices SET payment_journal_entry_id=? WHERE id=?`, [pay.id, id]);
    }
  }

  audit('invoice', id, 'created', status);
  const saved = getInvoice(id);
  if (core.crmApi()) core.crmApi().onInvoiceSaved(saved, null);
  else persist();
  if (saved.status === 'sent' || saved.status === 'paid') flushPersist();
  return getInvoice(id);
}

function invoiceContentSame(existing, payload) {
  if (!payload || payload.items == null) return true;
  const customerId = payload.customer_id != null ? Number(payload.customer_id) || null : existing.customer_id;
  if (Number(customerId || 0) !== Number(existing.customer_id || 0)) return false;
  if (payload.issue_date && payload.issue_date !== existing.issue_date) return false;
  if (payload.due_date !== undefined && (payload.due_date || null) !== (existing.due_date || null)) return false;
  if (payload.notes != null && String(payload.notes).trim() !== String(existing.notes || '').trim()) return false;
  if (payload.po_number != null && String(payload.po_number).trim() !== String(existing.po_number || '').trim()) return false;
  if (payload.payment_terms != null && String(payload.payment_terms).trim() !== String(existing.payment_terms || '').trim()) {
    return false;
  }
  if (payload.taxable != null && !!payload.taxable !== !!existing.taxable) return false;
  const next = payload.items || [];
  const prev = existing.items || [];
  if (next.length !== prev.length) return false;
  return next.every((item, index) => {
    const was = prev[index];
    return (
      String(item.description || '').trim() === String(was.description || '').trim() &&
      money(item.quantity) === money(was.quantity) &&
      money(item.unit_price) === money(was.unit_price)
    );
  });
}

function updateInvoice(id, payload) {
  assertDb();
  const existing = getInvoice(id);
  if (!existing) throw new Error('Invoice not found');
  const nextStatus = String(payload.status || existing.status).toLowerCase();
  if (existing.journal_entry_id) {
    if (
      existing.status === 'sent' &&
      nextStatus === 'paid' &&
      !existing.payment_journal_entry_id &&
      invoiceContentSame(existing, payload)
    ) {
      const pay = postInvoicePayment(existing);
      core.database().run(
        `UPDATE invoices SET status='paid', payment_journal_entry_id=?, updated_at=datetime('now') WHERE id=?`,
        [pay.id, Number(id)]
      );
      audit('invoice', id, 'updated', 'paid');
      const saved = getInvoice(id);
      if (core.crmApi()) core.crmApi().onInvoiceSaved(saved, existing.status);
      else persist();
      flushPersist();
      return getInvoice(id);
    }
    throw new Error('Posted invoices cannot be edited. A sent invoice can be marked paid without changing its lines.');
  }
  const status = nextStatus;
  if (!INVOICE_STATUSES.has(status)) throw new Error(`Invalid status: ${status}`);

  let customer_name = String(payload.customer_name ?? existing.customer_name).trim();
  let customer_id =
    payload.customer_id != null ? Number(payload.customer_id) || null : existing.customer_id;
  let customer = null;
  if (customer_id) {
    customer = getCustomer(customer_id);
    if (!customer) throw new Error('Customer not found');
    customer_name = customer.name;
  }

  const profile = getEntityProfile();
  let items = payload.items || existing.items;
  const taxable = customer?.tax_exempt ? false : payload.taxable != null ? !!payload.taxable : existing.taxable;
  if (customer?.tax_exempt) items = items.map((item) => ({ ...item, taxable: false }));
  const rate = taxable
    ? Number(
        payload.sales_tax_rate != null ? payload.sales_tax_rate : existing.sales_tax_rate || profile.default_sales_tax_rate
      )
    : 0;
  const totals = computeInvoiceTotals(
    items,
    taxable,
    rate,
    payload.discount_amount != null ? payload.discount_amount : existing.discount_amount
  );
  const payment_terms =
    String(
      payload.payment_terms ??
        existing.payment_terms ??
        customer?.payment_terms ??
        profile.payment_terms ??
        'Net 30'
    ).trim() || 'Net 30';
  const po_number = String(payload.po_number ?? existing.po_number ?? '').trim();
  const issue_date = payload.issue_date || existing.issue_date;
  const due_date = resolveDueDate(
    issue_date,
    payload.due_date != null ? payload.due_date : existing.due_date,
    payment_terms
  );
  const service_date = String(
    payload.service_date != null ? payload.service_date : existing.service_date || ''
  ).trim();
  const exemption_note = String(
    payload.exemption_note != null ? payload.exemption_note : existing.exemption_note || ''
  ).trim();
  const late_fee_terms = String(
    payload.late_fee_terms != null ? payload.late_fee_terms : existing.late_fee_terms || ''
  ).trim();

  core.database().run(
    `UPDATE invoices SET customer_id=?, customer_name=?, status=?, issue_date=?, due_date=?, service_date=?, notes=?,
      taxable=?, sales_tax_rate=?, sales_tax_amount=?, subtotal=?, discount_amount=?, taxable_subtotal=?,
      nontaxable_subtotal=?, total=?, po_number=?, payment_terms=?, exemption_note=?, late_fee_terms=?,
      updated_at=datetime('now')
     WHERE id=?`,
    [
      customer_id,
      customer_name,
      status,
      issue_date,
      due_date,
      service_date,
      String(payload.notes ?? existing.notes).trim(),
      taxable ? 1 : 0,
      totals.sales_tax_rate,
      totals.sales_tax_amount,
      totals.subtotal,
      totals.discount_amount,
      totals.taxable_subtotal,
      totals.nontaxable_subtotal,
      totals.total,
      po_number,
      payment_terms,
      exemption_note,
      late_fee_terms,
      Number(id),
    ]
  );
  replaceInvoiceItems(Number(id), items);
  let invoice = getInvoice(id);

  if ((status === 'sent' || status === 'paid') && !invoice.journal_entry_id) postIssuedInvoice(invoice, status);
  if (status === 'paid') {
    invoice = getInvoice(id);
    if (!invoice.payment_journal_entry_id && !Number(invoice.suppress_journal)) {
      const pay = postInvoicePayment(invoice);
      core.database().run(`UPDATE invoices SET payment_journal_entry_id=? WHERE id=?`, [pay.id, id]);
    }
  }

  audit('invoice', id, 'updated', status);
  const savedInvoice = getInvoice(id);
  if (core.crmApi()) core.crmApi().onInvoiceSaved(savedInvoice, existing.status);
  else persist();
  if (savedInvoice.status === 'sent' || savedInvoice.status === 'paid') flushPersist();
  return getInvoice(id);
}

function deleteInvoice(id) {
  assertDb();
  core.database().run(`UPDATE invoices SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [
    Number(id),
  ]);
  audit('invoice', id, 'deleted');
  persist();
  return { ok: true };
}

module.exports = {
  formatInvoiceNumber,
  lineExtension,
  itemIsTaxable,
  addDaysIso,
  dueDateFromTerms,
  resolveDueDate,
  summarizeInvoice,
  issuedInvoiceDocument,
  latestInvoiceDocument,
  getInvoice,
  listInvoices,
  replaceInvoiceItems,
  computeInvoiceTotals,
  getIssuedInvoiceModel,
  recordInvoicePdf,
  postInvoiceJournal,
  postInvoicePayment,
  postIssuedInvoice,
  createInvoice,
  invoiceContentSame,
  updateInvoice,
  deleteInvoice,
};
