/**
 * Lightweight CRM inside Versa.
 * Customers stay the billing company record. CRM adds products, deals,
 * activities, and quotes, and turns a won deal or accepted quote into a
 * draft invoice the books already know how to post.
 */

const DEAL_STAGES = [
  { id: 'lead', label: 'Lead', probability: 10 },
  { id: 'qualified', label: 'Qualified', probability: 30 },
  { id: 'proposal', label: 'Proposal', probability: 50 },
  { id: 'negotiation', label: 'Negotiation', probability: 70 },
  { id: 'won', label: 'Won', probability: 100 },
  { id: 'lost', label: 'Lost', probability: 0 },
];

const STAGE_IDS = new Set(DEAL_STAGES.map((s) => s.id));
const ACTIVITY_TYPES = new Set(['call', 'email', 'meeting', 'task', 'note']);
const QUOTE_STATUSES = new Set(['draft', 'sent', 'accepted', 'declined']);

function createCrm(ctx) {
  let onDealWon = null;
  const {
    getDb,
    rowsFrom,
    assertDb,
    persist,
    lastId,
    money,
    today,
    audit,
    getCustomer,
    createCustomer,
    updateCustomer,
    listCustomers,
    getEntityProfile,
    createInvoice,
    getInvoice,
  } = ctx;

  function db() {
    assertDb();
    return getDb();
  }

  function setDealWonHook(fn) {
    onDealWon = typeof fn === 'function' ? fn : null;
  }

  function notifyWon(source) {
    if (!onDealWon || !source) return;
    try {
      onDealWon(source);
    } catch (error) {
      audit('deal', source.deal_id || null, 'engagement_skipped', error.message || 'engagement');
    }
  }

  function wonSourceFromDeal(deal) {
    if (!deal) return null;
    return {
      customer_id: deal.customer_id,
      deal_id: deal.id,
      name: deal.name,
      amount: deal.estimated_value,
      notes: deal.notes,
      tags: deal.tags,
      next_action: deal.next_action,
    };
  }

  function q(value) {
    return String(value ?? '').replace(/'/g, "''");
  }

  function stageDef(id) {
    return DEAL_STAGES.find((s) => s.id === id) || DEAL_STAGES[0];
  }

  function normalizeName(name) {
    return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  }

  function normalizeEmail(email) {
    return String(email || '').trim().toLowerCase();
  }

  function clampProbability(value, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(100, Math.round(n)));
  }

  function migrateSchema() {
    const database = db();
    database.run(`
      CREATE TABLE IF NOT EXISTS products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        default_price REAL NOT NULL DEFAULT 0,
        taxable INTEGER NOT NULL DEFAULT 0,
        income_account_id INTEGER,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at TEXT
      );
    `);
    database.run(`
      CREATE TABLE IF NOT EXISTS deals (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        contact_id INTEGER,
        name TEXT NOT NULL,
        stage TEXT NOT NULL DEFAULT 'lead',
        estimated_value REAL NOT NULL DEFAULT 0,
        probability INTEGER NOT NULL DEFAULT 10,
        expected_close TEXT,
        owner TEXT NOT NULL DEFAULT '',
        loss_reason TEXT NOT NULL DEFAULT '',
        next_action TEXT NOT NULL DEFAULT '',
        next_action_date TEXT,
        notes TEXT NOT NULL DEFAULT '',
        tags TEXT NOT NULL DEFAULT '',
        external_crm_id TEXT NOT NULL DEFAULT '',
        quote_id INTEGER,
        invoice_id INTEGER,
        accounting_status TEXT NOT NULL DEFAULT '',
        won_at TEXT,
        lost_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at TEXT,
        FOREIGN KEY (customer_id) REFERENCES customers(id)
      );
    `);
    database.run(`
      CREATE TABLE IF NOT EXISTS activities (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER,
        contact_id INTEGER,
        deal_id INTEGER,
        activity_type TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        due_date TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        owner TEXT NOT NULL DEFAULT '',
        completed_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at TEXT
      );
    `);
    database.run(`
      CREATE TABLE IF NOT EXISTS quotes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        deal_id INTEGER,
        customer_id INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        issue_date TEXT NOT NULL,
        valid_until TEXT,
        notes TEXT NOT NULL DEFAULT '',
        taxable INTEGER NOT NULL DEFAULT 0,
        sales_tax_rate REAL NOT NULL DEFAULT 0,
        sales_tax_amount REAL NOT NULL DEFAULT 0,
        subtotal REAL NOT NULL DEFAULT 0,
        total REAL NOT NULL DEFAULT 0,
        invoice_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at TEXT,
        FOREIGN KEY (customer_id) REFERENCES customers(id)
      );
    `);
    database.run(`
      CREATE TABLE IF NOT EXISTS quote_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        quote_id INTEGER NOT NULL,
        product_id INTEGER,
        description TEXT NOT NULL,
        quantity REAL NOT NULL DEFAULT 1,
        unit_price REAL NOT NULL DEFAULT 0,
        taxable INTEGER NOT NULL DEFAULT 0,
        FOREIGN KEY (quote_id) REFERENCES quotes(id)
      );
    `);
    database.run(`
      CREATE INDEX IF NOT EXISTS idx_deals_customer ON deals(customer_id);
    `);
    database.run(`
      CREATE INDEX IF NOT EXISTS idx_activities_deal ON activities(deal_id);
    `);
    database.run(`
      CREATE INDEX IF NOT EXISTS idx_quotes_deal ON quotes(deal_id);
    `);
    database.run(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_external_crm
      ON customers(external_crm_id)
      WHERE external_crm_id <> '' AND deleted_at IS NULL;
    `);
  }

  function mapProduct(row) {
    if (!row) return null;
    return {
      ...row,
      default_price: money(row.default_price),
      taxable: Number(row.taxable) === 1,
      is_active: Number(row.is_active) === 1,
    };
  }

  function listProducts({ search = '', activeOnly = false } = {}) {
    let sql = `SELECT p.*, a.code AS income_account_code, a.name AS income_account_name
      FROM products p
      LEFT JOIN accounts a ON a.id = p.income_account_id
      WHERE p.deleted_at IS NULL`;
    if (activeOnly) sql += ` AND p.is_active = 1`;
    if (search) {
      const needle = q(String(search).toLowerCase());
      sql += ` AND (lower(p.name) LIKE '%${needle}%' OR lower(p.description) LIKE '%${needle}%')`;
    }
    sql += ` ORDER BY p.name COLLATE NOCASE`;
    return rowsFrom(db().exec(sql)).map(mapProduct);
  }

  function getProduct(id) {
    return (
      listProducts({}).find((p) => Number(p.id) === Number(id)) ||
      mapProduct(
        rowsFrom(
          db().exec(
            `SELECT p.*, a.code AS income_account_code, a.name AS income_account_name
             FROM products p LEFT JOIN accounts a ON a.id = p.income_account_id
             WHERE p.id = ${Number(id)} AND p.deleted_at IS NULL`
          )
        )[0]
      )
    );
  }

  function saveProduct(existing, payload) {
    const name = String(payload.name ?? existing?.name ?? '').trim();
    if (!name) throw new Error('Product name is required');
    const description = String(payload.description ?? existing?.description ?? '').trim();
    const default_price = money(
      payload.default_price != null ? payload.default_price : existing?.default_price || 0
    );
    if (default_price < 0) throw new Error('Price cannot be negative');
    const taxable = payload.taxable != null ? (payload.taxable ? 1 : 0) : existing?.taxable ? 1 : 0;
    const is_active = payload.is_active != null ? (payload.is_active ? 1 : 0) : existing ? (existing.is_active ? 1 : 0) : 1;
    let income_account_id =
      payload.income_account_id != null
        ? Number(payload.income_account_id) || null
        : existing?.income_account_id || null;
    if (income_account_id) {
      const account = rowsFrom(db().exec(`SELECT id, account_type FROM accounts WHERE id = ${Number(income_account_id)}`))[0];
      if (!account) throw new Error('Income account not found');
      if (account.account_type !== 'income') throw new Error('Product income account must be an income account');
    }
    return { name, description, default_price, taxable, is_active, income_account_id };
  }

  function createProduct(payload) {
    const fields = saveProduct(null, payload || {});
    db().run(
      `INSERT INTO products (name, description, default_price, taxable, income_account_id, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [fields.name, fields.description, fields.default_price, fields.taxable, fields.income_account_id, fields.is_active]
    );
    const id = lastId();
    audit('product', id, 'created');
    persist();
    return getProduct(id);
  }

  function updateProduct(id, payload) {
    const existing = getProduct(id);
    if (!existing) throw new Error('Product not found');
    const fields = saveProduct(existing, payload || {});
    db().run(
      `UPDATE products SET name=?, description=?, default_price=?, taxable=?, income_account_id=?, is_active=?, updated_at=datetime('now')
       WHERE id=?`,
      [fields.name, fields.description, fields.default_price, fields.taxable, fields.income_account_id, fields.is_active, Number(id)]
    );
    audit('product', id, 'updated');
    persist();
    return getProduct(id);
  }

  function deleteProduct(id) {
    const existing = getProduct(id);
    if (!existing) throw new Error('Product not found');
    db().run(`UPDATE products SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [Number(id)]);
    audit('product', id, 'deleted');
    persist();
    return { ok: true };
  }

  function mapDeal(row) {
    if (!row) return null;
    return {
      ...row,
      estimated_value: money(row.estimated_value),
      probability: Number(row.probability || 0),
      weighted_value: money((Number(row.estimated_value) || 0) * (Number(row.probability) || 0) / 100),
    };
  }

  function listDeals({ search = '', stage = '', customer_id = '' } = {}) {
    let sql = `SELECT d.*, c.name AS customer_name
      FROM deals d
      JOIN customers c ON c.id = d.customer_id
      WHERE d.deleted_at IS NULL`;
    if (stage) sql += ` AND d.stage = '${q(stage)}'`;
    if (customer_id) sql += ` AND d.customer_id = ${Number(customer_id)}`;
    if (search) {
      const needle = q(String(search).toLowerCase());
      sql += ` AND (lower(d.name) LIKE '%${needle}%' OR lower(c.name) LIKE '%${needle}%'
        OR lower(d.owner) LIKE '%${needle}%' OR lower(d.tags) LIKE '%${needle}%'
        OR lower(d.external_crm_id) LIKE '%${needle}%')`;
    }
    sql += ` ORDER BY CASE d.stage WHEN 'lead' THEN 1 WHEN 'qualified' THEN 2 WHEN 'proposal' THEN 3
      WHEN 'negotiation' THEN 4 WHEN 'won' THEN 5 ELSE 6 END, d.expected_close, d.id DESC`;
    return rowsFrom(db().exec(sql)).map(mapDeal);
  }

  function listActivities({ customer_id = '', deal_id = '', openOnly = false, taskOnly = false } = {}) {
    let sql = `SELECT * FROM activities WHERE deleted_at IS NULL`;
    if (customer_id) sql += ` AND customer_id = ${Number(customer_id)}`;
    if (deal_id) sql += ` AND deal_id = ${Number(deal_id)}`;
    if (openOnly) sql += ` AND status = 'open'`;
    if (taskOnly) sql += ` AND activity_type = 'task'`;
    sql += ` ORDER BY COALESCE(due_date, '9999-12-31'), id DESC`;
    return rowsFrom(db().exec(sql)).map((row) => ({
      ...row,
      overdue:
        row.activity_type === 'task' &&
        row.status === 'open' &&
        !!row.due_date &&
        String(row.due_date) < today(),
    }));
  }

  function getDeal(id) {
    const deal = listDeals({}).find((d) => Number(d.id) === Number(id));
    if (!deal) return null;
    const invoice = deal.invoice_id ? getInvoice(deal.invoice_id) : null;
    const quotes = listQuotes({ deal_id: deal.id });
    const expenses = rowsFrom(
      db().exec(
        `SELECT e.id, e.amount, e.date, e.category, e.notes, e.journal_entry_id
         FROM expenses e
         WHERE e.deleted_at IS NULL AND e.deal_id = ${Number(deal.id)}
         ORDER BY e.date DESC, e.id DESC`
      )
    );
    return {
      ...deal,
      quotes,
      activities: listActivities({ deal_id: deal.id }),
      invoice: invoice
        ? {
            id: invoice.id,
            status: invoice.status,
            total: invoice.total,
            issue_date: invoice.issue_date,
            journal_entry_id: invoice.journal_entry_id,
            payment_journal_entry_id: invoice.payment_journal_entry_id,
            invoice_number: invoice.invoice_number,
          }
        : null,
      expenses: expenses.map((e) => ({ ...e, amount: money(e.amount) })),
      expense_total: money(expenses.reduce((s, e) => s + Number(e.amount || 0), 0)),
    };
  }

  function assertCustomer(customerId) {
    const customer = getCustomer(customerId);
    if (!customer) throw new Error('Customer not found');
    return customer;
  }

  function createDeal(payload) {
    const customer = assertCustomer(payload.customer_id);
    const name = String(payload.name || '').trim();
    if (!name) throw new Error('Deal name is required');
    const stage = String(payload.stage || 'lead').toLowerCase();
    if (!STAGE_IDS.has(stage)) throw new Error('Invalid pipeline stage');
    if (stage === 'lost' && !String(payload.loss_reason || '').trim()) {
      throw new Error('Loss reason is required');
    }
    const probability = clampProbability(payload.probability, stageDef(stage).probability);
    db().run(
      `INSERT INTO deals
        (customer_id, contact_id, name, stage, estimated_value, probability, expected_close, owner,
         loss_reason, next_action, next_action_date, notes, tags, external_crm_id, won_at, lost_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [
        customer.id,
        payload.contact_id ? Number(payload.contact_id) : null,
        name,
        stage,
        money(payload.estimated_value || 0),
        probability,
        payload.expected_close || null,
        String(payload.owner || '').trim(),
        String(payload.loss_reason || '').trim(),
        String(payload.next_action || '').trim(),
        payload.next_action_date || null,
        String(payload.notes || '').trim(),
        String(payload.tags || '').trim(),
        String(payload.external_crm_id || '').trim(),
        stage === 'won' ? new Date().toISOString() : null,
        stage === 'lost' ? new Date().toISOString() : null,
      ]
    );
    const id = lastId();
    audit('deal', id, 'created', stage);
    logActivity({
      customer_id: customer.id,
      contact_id: payload.contact_id || null,
      deal_id: id,
      activity_type: 'note',
      subject: `Deal opened in ${stageDef(stage).label}`,
      body: name,
      status: 'done',
    });
    persist();
    if (stage === 'won') {
      try {
        return convertDealToInvoice(id).deal;
      } catch (error) {
        db().run(`UPDATE deals SET stage='lead', probability=?, won_at=NULL, updated_at=datetime('now') WHERE id=?`, [
          stageDef('lead').probability,
          id,
        ]);
        persist();
        throw error;
      }
    }
    return getDeal(id);
  }

  function updateDeal(id, payload) {
    const existing = getDeal(id);
    if (!existing) throw new Error('Deal not found');
    const customer = assertCustomer(payload.customer_id != null ? payload.customer_id : existing.customer_id);
    const name = String(payload.name ?? existing.name).trim();
    if (!name) throw new Error('Deal name is required');
    const stage = String(payload.stage ?? existing.stage).toLowerCase();
    if (!STAGE_IDS.has(stage)) throw new Error('Invalid pipeline stage');
    const loss_reason = String(payload.loss_reason ?? existing.loss_reason ?? '').trim();
    if (stage === 'lost' && !loss_reason) throw new Error('Loss reason is required');
    let probability = existing.probability;
    if (payload.probability != null) probability = clampProbability(payload.probability, probability);
    else if (stage !== existing.stage) probability = stageDef(stage).probability;
    const becameWon = stage === 'won' && existing.stage !== 'won';
    const becameLost = stage === 'lost' && existing.stage !== 'lost';
    db().run(
      `UPDATE deals SET customer_id=?, contact_id=?, name=?, stage=?, estimated_value=?, probability=?,
        expected_close=?, owner=?, loss_reason=?, next_action=?, next_action_date=?, notes=?, tags=?,
        external_crm_id=?, won_at=?, lost_at=?, updated_at=datetime('now')
       WHERE id=?`,
      [
        customer.id,
        payload.contact_id != null ? Number(payload.contact_id) || null : existing.contact_id,
        name,
        stage,
        money(payload.estimated_value != null ? payload.estimated_value : existing.estimated_value),
        probability,
        payload.expected_close !== undefined ? payload.expected_close || null : existing.expected_close,
        String(payload.owner ?? existing.owner ?? '').trim(),
        loss_reason,
        String(payload.next_action ?? existing.next_action ?? '').trim(),
        payload.next_action_date !== undefined ? payload.next_action_date || null : existing.next_action_date,
        String(payload.notes ?? existing.notes ?? '').trim(),
        String(payload.tags ?? existing.tags ?? '').trim(),
        String(payload.external_crm_id ?? existing.external_crm_id ?? '').trim(),
        becameWon ? new Date().toISOString() : stage === 'won' ? existing.won_at : null,
        becameLost ? new Date().toISOString() : stage === 'lost' ? existing.lost_at : null,
        Number(id),
      ]
    );
    if (stage !== existing.stage) {
      audit('deal', id, 'stage', `${existing.stage}->${stage}`);
      logActivity({
        customer_id: customer.id,
        deal_id: Number(id),
        activity_type: 'note',
        subject: `Stage changed to ${stageDef(stage).label}`,
        body: stage === 'lost' ? loss_reason : name,
        status: 'done',
      });
    } else {
      audit('deal', id, 'updated');
    }
    persist();
    if (becameWon && !existing.invoice_id) {
      try {
        return convertDealToInvoice(id).deal;
      } catch (error) {
        db().run(
          `UPDATE deals SET stage=?, probability=?, won_at=?, updated_at=datetime('now') WHERE id=?`,
          [existing.stage, existing.probability, existing.won_at, Number(id)]
        );
        persist();
        throw error;
      }
    }
    return getDeal(id);
  }

  function deleteDeal(id) {
    const existing = getDeal(id);
    if (!existing) throw new Error('Deal not found');
    db().run(`UPDATE deals SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [Number(id)]);
    audit('deal', id, 'deleted');
    persist();
    return { ok: true };
  }

  function logActivity(payload, { writeAudit = false } = {}) {
    const activity_type = String(payload.activity_type || 'note').toLowerCase();
    if (!ACTIVITY_TYPES.has(activity_type)) throw new Error('Invalid activity type');
    const subject = String(payload.subject || '').trim();
    const body = String(payload.body || '').trim();
    if (!subject && !body) throw new Error('Activity needs a subject or notes');
    const status = activity_type === 'task' ? (payload.status === 'done' ? 'done' : 'open') : 'done';
    db().run(
      `INSERT INTO activities
        (customer_id, contact_id, deal_id, activity_type, subject, body, due_date, status, owner, completed_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [
        payload.customer_id ? Number(payload.customer_id) : null,
        payload.contact_id ? Number(payload.contact_id) : null,
        payload.deal_id ? Number(payload.deal_id) : null,
        activity_type,
        subject || activity_type,
        body,
        payload.due_date || null,
        status,
        String(payload.owner || '').trim(),
        status === 'done' ? new Date().toISOString() : null,
      ]
    );
    const id = lastId();
    if (writeAudit) audit('activity', id, 'created', activity_type);
    return id;
  }

  function createActivity(payload) {
    if (!payload.customer_id && !payload.deal_id) throw new Error('Link the activity to a customer or deal');
    let customer_id = payload.customer_id ? Number(payload.customer_id) : null;
    if (payload.deal_id) {
      const deal = rowsFrom(db().exec(`SELECT * FROM deals WHERE id = ${Number(payload.deal_id)} AND deleted_at IS NULL`))[0];
      if (!deal) throw new Error('Deal not found');
      customer_id = customer_id || deal.customer_id;
    }
    if (customer_id) assertCustomer(customer_id);
    const id = logActivity({ ...payload, customer_id }, { writeAudit: true });
    persist();
    return listActivities({}).find((a) => Number(a.id) === Number(id));
  }

  function updateActivity(id, payload) {
    const existing = listActivities({}).find((a) => Number(a.id) === Number(id));
    if (!existing) throw new Error('Activity not found');
    const activity_type = String(payload.activity_type || existing.activity_type).toLowerCase();
    if (!ACTIVITY_TYPES.has(activity_type)) throw new Error('Invalid activity type');
    const status = payload.status ? String(payload.status).toLowerCase() : existing.status;
    if (!['open', 'done'].includes(status)) throw new Error('Invalid activity status');
    db().run(
      `UPDATE activities SET activity_type=?, subject=?, body=?, due_date=?, status=?, owner=?,
        completed_at=?, updated_at=datetime('now') WHERE id=?`,
      [
        activity_type,
        String(payload.subject ?? existing.subject).trim(),
        String(payload.body ?? existing.body).trim(),
        payload.due_date !== undefined ? payload.due_date || null : existing.due_date,
        status,
        String(payload.owner ?? existing.owner ?? '').trim(),
        status === 'done' ? existing.completed_at || new Date().toISOString() : null,
        Number(id),
      ]
    );
    audit('activity', id, 'updated', status);
    persist();
    return listActivities({}).find((a) => Number(a.id) === Number(id));
  }

  function completeActivity(id) {
    return updateActivity(id, { status: 'done' });
  }

  function deleteActivity(id) {
    const existing = listActivities({}).find((a) => Number(a.id) === Number(id));
    if (!existing) throw new Error('Activity not found');
    db().run(`UPDATE activities SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [Number(id)]);
    audit('activity', id, 'deleted');
    persist();
    return { ok: true };
  }

  function quoteTax(customer, items) {
    const profile = getEntityProfile();
    const rate = customer?.tax_exempt ? 0 : Number(profile.default_sales_tax_rate) || 0;
    const prepared = (items || []).map((item) => ({
      ...item,
      taxable: customer?.tax_exempt ? false : !!(item.taxable === true || item.taxable === 1 || item.taxable === '1'),
    }));
    const subtotal = money(prepared.reduce((s, item) => s + Number(item.quantity || 0) * Number(item.unit_price || 0), 0));
    const taxableBase = money(
      prepared.reduce((s, item) => s + (item.taxable ? Number(item.quantity || 0) * Number(item.unit_price || 0) : 0), 0)
    );
    const sales_tax_rate = taxableBase > 0 ? Math.round(rate * 10000) / 10000 : 0;
    const sales_tax_amount = taxableBase > 0 ? money(taxableBase * sales_tax_rate) : 0;
    return {
      items: prepared,
      subtotal,
      taxable: taxableBase > 0,
      sales_tax_rate,
      sales_tax_amount,
      total: money(subtotal + sales_tax_amount),
    };
  }

  function normalizeQuoteItems(items) {
    return (items || [])
      .map((item) => {
        let description = String(item.description || '').trim();
        let unit_price = item.unit_price;
        let taxable = item.taxable;
        let product_id = item.product_id ? Number(item.product_id) : null;
        if (product_id) {
          const product = getProduct(product_id);
          if (!product) throw new Error('Product not found');
          if (!description) description = product.name;
          if (unit_price == null || unit_price === '') unit_price = product.default_price;
          if (taxable == null) taxable = product.taxable;
        }
        return {
          product_id,
          description,
          quantity: Number(item.quantity) || 0,
          unit_price: money(unit_price || 0),
          taxable: taxable ? 1 : 0,
        };
      })
      .filter((item) => item.description);
  }

  function replaceQuoteItems(quoteId, items) {
    db().run(`DELETE FROM quote_items WHERE quote_id = ?`, [Number(quoteId)]);
    items.forEach((item) => {
      db().run(
        `INSERT INTO quote_items (quote_id, product_id, description, quantity, unit_price, taxable)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [Number(quoteId), item.product_id, item.description, item.quantity, item.unit_price, item.taxable ? 1 : 0]
      );
    });
  }

  function mapQuote(row) {
    if (!row) return null;
    const items = rowsFrom(
      db().exec(`SELECT * FROM quote_items WHERE quote_id = ${Number(row.id)} ORDER BY id`)
    ).map((item) => ({
      ...item,
      quantity: Number(item.quantity),
      unit_price: money(item.unit_price),
      taxable: Number(item.taxable) === 1,
    }));
    return {
      ...row,
      taxable: Number(row.taxable) === 1,
      subtotal: money(row.subtotal),
      sales_tax_amount: money(row.sales_tax_amount),
      total: money(row.total),
      items,
    };
  }

  function listQuotes({ deal_id = '', customer_id = '' } = {}) {
    let sql = `SELECT * FROM quotes WHERE deleted_at IS NULL`;
    if (deal_id) sql += ` AND deal_id = ${Number(deal_id)}`;
    if (customer_id) sql += ` AND customer_id = ${Number(customer_id)}`;
    sql += ` ORDER BY id DESC`;
    return rowsFrom(db().exec(sql)).map(mapQuote);
  }

  function getQuote(id) {
    const row = rowsFrom(db().exec(`SELECT * FROM quotes WHERE id = ${Number(id)} AND deleted_at IS NULL`))[0];
    return mapQuote(row);
  }

  function writeQuote(existing, payload) {
    const deal_id = payload.deal_id != null ? Number(payload.deal_id) || null : existing?.deal_id || null;
    let customer_id = payload.customer_id != null ? Number(payload.customer_id) || null : existing?.customer_id || null;
    if (deal_id) {
      const deal = rowsFrom(db().exec(`SELECT * FROM deals WHERE id = ${Number(deal_id)} AND deleted_at IS NULL`))[0];
      if (!deal) throw new Error('Deal not found');
      if (customer_id && Number(deal.customer_id) !== customer_id) {
        throw new Error('Quote customer must match the deal');
      }
      customer_id = deal.customer_id;
    }
    const customer = assertCustomer(customer_id);
    const items = normalizeQuoteItems(payload.items || existing?.items || []);
    if (!items.length) throw new Error('Add at least one quote line');
    const totals = quoteTax(customer, items);
    const status = String(payload.status || existing?.status || 'draft').toLowerCase();
    if (!QUOTE_STATUSES.has(status)) throw new Error('Invalid quote status');
    return {
      deal_id,
      customer_id: customer.id,
      status,
      issue_date: payload.issue_date || existing?.issue_date || today(),
      valid_until: payload.valid_until !== undefined ? payload.valid_until || null : existing?.valid_until || null,
      notes: String(payload.notes ?? existing?.notes ?? '').trim(),
      totals,
    };
  }

  function createQuote(payload) {
    const fields = writeQuote(null, payload || {});
    if (fields.status === 'accepted' || fields.status === 'declined') {
      throw new Error('Create the quote as draft or sent, then accept or decline it');
    }
    db().run(
      `INSERT INTO quotes
        (deal_id, customer_id, status, issue_date, valid_until, notes, taxable, sales_tax_rate, sales_tax_amount, subtotal, total, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [
        fields.deal_id,
        fields.customer_id,
        fields.status,
        fields.issue_date,
        fields.valid_until,
        fields.notes,
        fields.totals.taxable ? 1 : 0,
        fields.totals.sales_tax_rate,
        fields.totals.sales_tax_amount,
        fields.totals.subtotal,
        fields.totals.total,
      ]
    );
    const id = lastId();
    replaceQuoteItems(id, fields.totals.items);
    if (fields.deal_id) {
      db().run(`UPDATE deals SET quote_id=?, updated_at=datetime('now') WHERE id=? AND quote_id IS NULL`, [id, fields.deal_id]);
    }
    audit('quote', id, 'created', fields.status);
    persist();
    return getQuote(id);
  }

  function updateQuote(id, payload) {
    const existing = getQuote(id);
    if (!existing) throw new Error('Quote not found');
    if (existing.invoice_id) throw new Error('This quote already created an invoice and cannot be edited');
    const fields = writeQuote(existing, payload || {});
    if (fields.status === 'accepted') return acceptQuote(id);
    db().run(
      `UPDATE quotes SET deal_id=?, customer_id=?, status=?, issue_date=?, valid_until=?, notes=?,
        taxable=?, sales_tax_rate=?, sales_tax_amount=?, subtotal=?, total=?, updated_at=datetime('now')
       WHERE id=?`,
      [
        fields.deal_id,
        fields.customer_id,
        fields.status,
        fields.issue_date,
        fields.valid_until,
        fields.notes,
        fields.totals.taxable ? 1 : 0,
        fields.totals.sales_tax_rate,
        fields.totals.sales_tax_amount,
        fields.totals.subtotal,
        fields.totals.total,
        Number(id),
      ]
    );
    replaceQuoteItems(id, fields.totals.items);
    audit('quote', id, 'updated', fields.status);
    persist();
    return getQuote(id);
  }

  function declineQuote(id) {
    const existing = getQuote(id);
    if (!existing) throw new Error('Quote not found');
    if (existing.invoice_id) throw new Error('This quote already created an invoice');
    db().run(`UPDATE quotes SET status='declined', updated_at=datetime('now') WHERE id=?`, [Number(id)]);
    logActivity({
      customer_id: existing.customer_id,
      deal_id: existing.deal_id,
      activity_type: 'note',
      subject: `Quote #${id} declined`,
      status: 'done',
    });
    audit('quote', id, 'declined');
    persist();
    return getQuote(id);
  }

  function convertDealToInvoice(dealId) {
    const deal = getDeal(dealId);
    if (!deal) throw new Error('Deal not found');
    if (deal.invoice_id) {
      const invoice = getInvoice(deal.invoice_id);
      if (invoice) {
        notifyWon(wonSourceFromDeal(getDeal(dealId)));
        return { deal: getDeal(dealId), invoice, created: false };
      }
    }
    const quotes = listQuotes({ deal_id: deal.id }).filter((quote) => quote.status !== 'declined');
    const quote = quotes.find((item) => item.status === 'accepted') || quotes[0] || null;
    const customer = assertCustomer(deal.customer_id);
    let items = [];
    if (quote && quote.items.length) {
      items = quote.items.map((item) => ({
        product_id: item.product_id,
        description: item.description,
        quantity: item.quantity,
        unit_price: item.unit_price,
        taxable: customer.tax_exempt ? false : item.taxable,
      }));
    } else if (money(deal.estimated_value) > 0) {
      items = [
        {
          description: deal.name,
          quantity: 1,
          unit_price: deal.estimated_value,
          taxable: false,
        },
      ];
    } else {
      throw new Error('Add a quote or an estimated value before creating an invoice');
    }
    const profile = getEntityProfile();
    const invoice = createInvoice({
      customer_id: customer.id,
      status: 'draft',
      issue_date: today(),
      due_date: deal.expected_close || null,
      notes: `Draft from deal #${deal.id}${quote ? `, quote #${quote.id}` : ''}. Review before sending.`,
      taxable: items.some((item) => item.taxable),
      sales_tax_rate: profile.default_sales_tax_rate,
      payment_terms: customer.payment_terms || '',
      items,
      deal_id: deal.id,
      quote_id: quote ? quote.id : null,
    });
    db().run(
      `UPDATE deals SET invoice_id=?, quote_id=COALESCE(?, quote_id), stage='won', probability=100,
        won_at=COALESCE(won_at, datetime('now')), accounting_status=?, lost_at=NULL, updated_at=datetime('now')
       WHERE id=?`,
      [invoice.id, quote ? quote.id : null, invoice.status, Number(deal.id)]
    );
    if (quote) {
      db().run(
        `UPDATE quotes SET status='accepted', invoice_id=?, updated_at=datetime('now') WHERE id=?`,
        [invoice.id, quote.id]
      );
    }
    const link = `invoice:${invoice.id};quote:${quote ? quote.id : ''};journal:${invoice.journal_entry_id || ''};payment:${invoice.payment_journal_entry_id || ''}`;
    audit('deal', deal.id, 'invoiced', link);
    audit('invoice', invoice.id, 'from_deal', `deal:${deal.id};quote:${quote ? quote.id : ''}`);
    logActivity({
      customer_id: customer.id,
      deal_id: deal.id,
      activity_type: 'note',
      subject: `Draft invoice #${invoice.id} created`,
      body: link,
      status: 'done',
    });
    persist();
    notifyWon(wonSourceFromDeal(getDeal(deal.id)));
    return { deal: getDeal(deal.id), invoice: getInvoice(invoice.id), created: true };
  }

  function acceptQuote(id) {
    const quote = getQuote(id);
    if (!quote) throw new Error('Quote not found');
    if (quote.status === 'declined') throw new Error('Declined quotes cannot be accepted');
    if (quote.invoice_id) {
      return { quote: getQuote(id), invoice: getInvoice(quote.invoice_id), created: false };
    }
    if (!quote.deal_id) {
      db().run(`UPDATE quotes SET status='accepted', updated_at=datetime('now') WHERE id=?`, [Number(id)]);
      const customer = assertCustomer(quote.customer_id);
      const invoice = createInvoice({
        customer_id: customer.id,
        status: 'draft',
        issue_date: today(),
        notes: `Draft from quote #${quote.id}. Review before sending.`,
        taxable: quote.taxable,
        sales_tax_rate: quote.sales_tax_rate,
        items: quote.items.map((item) => ({
          product_id: item.product_id,
          description: item.description,
          quantity: item.quantity,
          unit_price: item.unit_price,
          taxable: customer.tax_exempt ? false : item.taxable,
        })),
        quote_id: quote.id,
      });
      db().run(`UPDATE quotes SET invoice_id=?, updated_at=datetime('now') WHERE id=?`, [invoice.id, Number(id)]);
      audit('quote', id, 'accepted', `invoice:${invoice.id}`);
      audit('invoice', invoice.id, 'from_quote', `quote:${id}`);
      persist();
      notifyWon({
        customer_id: customer.id,
        quote_id: Number(id),
        name: (quote.items && quote.items[0] && quote.items[0].description) || `Quote ${id}`,
        amount: quote.total,
        notes: quote.notes,
      });
      return { quote: getQuote(id), invoice: getInvoice(invoice.id), created: true };
    }
    const deal = getDeal(quote.deal_id);
    if (deal?.invoice_id) {
      db().run(
        `UPDATE quotes SET status='accepted', invoice_id=?, updated_at=datetime('now') WHERE id=?`,
        [deal.invoice_id, Number(id)]
      );
      persist();
      return { quote: getQuote(id), invoice: getInvoice(deal.invoice_id), deal: getDeal(deal.id), created: false };
    }
    db().run(`UPDATE quotes SET status='accepted', updated_at=datetime('now') WHERE id=?`, [Number(id)]);
    db().run(
      `UPDATE deals SET stage='won', probability=100, quote_id=?, won_at=COALESCE(won_at, datetime('now')), updated_at=datetime('now') WHERE id=?`,
      [Number(id), Number(quote.deal_id)]
    );
    persist();
    const converted = convertDealToInvoice(quote.deal_id);
    return { quote: getQuote(id), invoice: converted.invoice, deal: converted.deal, created: converted.created };
  }

  function onInvoiceSaved(invoice, previousStatus) {
    if (!invoice) return;
    const dealId = Number(invoice.deal_id) || 0;
    const deals = rowsFrom(
      db().exec(
        `SELECT * FROM deals WHERE deleted_at IS NULL AND (invoice_id = ${Number(invoice.id)} OR id = ${dealId})`
      )
    );
    deals.forEach((deal) => {
      const statusChanged = previousStatus != null && previousStatus !== invoice.status;
      db().run(
        `UPDATE deals SET invoice_id=?, accounting_status=?, updated_at=datetime('now') WHERE id=?`,
        [invoice.id, invoice.status, deal.id]
      );
      if (!statusChanged) return;
      const body = `Invoice #${invoice.id} is ${invoice.status}. Journal ${invoice.journal_entry_id || 'not posted'}. Payment journal ${invoice.payment_journal_entry_id || 'none'}.`;
      logActivity({
        customer_id: deal.customer_id,
        deal_id: deal.id,
        activity_type: 'note',
        subject: `Invoice #${invoice.id} ${invoice.status}`,
        body,
        status: 'done',
      });
      audit('deal', deal.id, 'invoice_status', body);
    });
    if (invoice.quote_id) {
      db().run(
        `UPDATE quotes SET invoice_id=?, updated_at=datetime('now') WHERE id=? AND invoice_id IS NULL`,
        [invoice.id, Number(invoice.quote_id)]
      );
    }
    persist();
  }

  function customerRelationship(customerId) {
    const id = Number(customerId);
    const deals = listDeals({ customer_id: id });
    const invoices = rowsFrom(
      db().exec(
        `SELECT id, status, total, issue_date, journal_entry_id, payment_journal_entry_id, deal_id
         FROM invoices WHERE deleted_at IS NULL AND customer_id = ${id} ORDER BY id DESC`
      )
    );
    const openInvoices = invoices.filter((row) => row.status === 'sent');
    const expenses = rowsFrom(
      db().exec(
        `SELECT id, amount, date, category, deal_id, journal_entry_id
         FROM expenses WHERE deleted_at IS NULL AND customer_id = ${id} ORDER BY date DESC, id DESC`
      )
    );
    return {
      deals,
      openActivities: listActivities({ customer_id: id, openOnly: true }),
      recentActivities: listActivities({ customer_id: id }).slice(0, 8),
      invoices: invoices.map((row) => ({ ...row, total: money(row.total) })),
      invoiced: money(invoices.filter((row) => row.status === 'sent' || row.status === 'paid').reduce((s, row) => s + Number(row.total || 0), 0)),
      collected: money(invoices.filter((row) => row.status === 'paid').reduce((s, row) => s + Number(row.total || 0), 0)),
      openAr: money(openInvoices.reduce((s, row) => s + Number(row.total || 0), 0)),
      expenses: expenses.map((row) => ({ ...row, amount: money(row.amount) })),
      expenseTotal: money(expenses.reduce((s, row) => s + Number(row.amount || 0), 0)),
    };
  }

  function crmSummary(year) {
    const y = String(Number(year) || new Date().getFullYear());
    const deals = listDeals({});
    const stages = DEAL_STAGES.map((stage) => {
      const rows = deals.filter((deal) => deal.stage === stage.id);
      const value = money(rows.reduce((s, deal) => s + deal.estimated_value, 0));
      return {
        stage: stage.id,
        label: stage.label,
        count: rows.length,
        value,
        weighted: money(rows.reduce((s, deal) => s + deal.weighted_value, 0)),
      };
    });
    const open = deals.filter((deal) => deal.stage !== 'won' && deal.stage !== 'lost');
    const won = deals.filter((deal) => deal.stage === 'won' && String(deal.won_at || deal.updated_at || '').slice(0, 4) === y);
    const lost = deals.filter((deal) => deal.stage === 'lost' && String(deal.lost_at || deal.updated_at || '').slice(0, 4) === y);
    const closed = won.length + lost.length;
    const linked = rowsFrom(
      db().exec(
        `SELECT DISTINCT i.id, i.status, i.total, i.subtotal, i.sales_tax_amount, i.journal_entry_id, i.payment_journal_entry_id
         FROM invoices i
         LEFT JOIN deals d ON d.invoice_id = i.id AND d.deleted_at IS NULL
         WHERE i.deleted_at IS NULL
           AND i.status IN ('sent', 'paid')
           AND substr(i.issue_date, 1, 4) = '${q(y)}'
           AND (i.deal_id IS NOT NULL OR d.id IS NOT NULL)`
      )
    );
    const expenseRows = rowsFrom(
      db().exec(
        `SELECT amount FROM expenses
         WHERE deleted_at IS NULL AND (customer_id IS NOT NULL OR deal_id IS NOT NULL)
           AND substr(date, 1, 4) = '${q(y)}'`
      )
    );
    const tasks = listActivities({ openOnly: true, taskOnly: true });
    return {
      year: Number(y),
      stages,
      openDealCount: open.length,
      openPipelineValue: money(open.reduce((s, deal) => s + deal.estimated_value, 0)),
      weightedPipeline: money(open.reduce((s, deal) => s + deal.weighted_value, 0)),
      wonCount: won.length,
      wonValue: money(won.reduce((s, deal) => s + deal.estimated_value, 0)),
      lostCount: lost.length,
      lostValue: money(lost.reduce((s, deal) => s + deal.estimated_value, 0)),
      winRate: closed ? Math.round((won.length / closed) * 1000) / 10 : null,
      invoicedFromDeals: money(linked.reduce((s, row) => s + Number(row.total || 0), 0)),
      collectedFromDeals: money(linked.filter((row) => row.status === 'paid').reduce((s, row) => s + Number(row.total || 0), 0)),
      linkedExpenseTotal: money(expenseRows.reduce((s, row) => s + Number(row.amount || 0), 0)),
      openTaskCount: tasks.length,
      overdueTaskCount: tasks.filter((task) => task.overdue).length,
      openTasks: tasks.slice(0, 8),
      ownership:
        'CRM keeps relationship data (contacts, deals, activities, quotes). Accounting keeps customers as billing entities, invoices, payments, expenses, and the ledger. External CRM ids are stored for a later connector; this build does not sync to HubSpot or another service.',
    };
  }

  function matchCustomer({ external_crm_id = '', email = '', name = '' } = {}) {
    const external = String(external_crm_id || '').trim();
    if (external) {
      const row = rowsFrom(
        db().exec(
          `SELECT id FROM customers WHERE deleted_at IS NULL AND external_crm_id = '${q(external)}' LIMIT 1`
        )
      )[0];
      if (row) return { customer: getCustomer(row.id), matchedOn: 'external_crm_id' };
    }
    const emailNorm = normalizeEmail(email);
    if (emailNorm) {
      const row = rowsFrom(
        db().exec(
          `SELECT c.id FROM customers c
           LEFT JOIN customer_contacts cc ON cc.customer_id = c.id AND cc.deleted_at IS NULL
           WHERE c.deleted_at IS NULL AND (
             lower(c.email) = '${q(emailNorm)}' OR lower(c.billing_email) = '${q(emailNorm)}' OR lower(cc.email) = '${q(emailNorm)}'
           )
           LIMIT 1`
        )
      )[0];
      if (row) return { customer: getCustomer(row.id), matchedOn: 'email' };
    }
    const nameNorm = normalizeName(name);
    if (nameNorm) {
      const row = rowsFrom(
        db().exec(
          `SELECT id FROM customers WHERE deleted_at IS NULL AND normalized_name = '${q(nameNorm)}' LIMIT 1`
        )
      )[0];
      if (row) return { customer: getCustomer(row.id), matchedOn: 'name' };
    }
    return null;
  }

  function findDuplicateCustomers() {
    const customers = listCustomers({});
    const groups = [];
    const pushGroup = (match, key, ids) => {
      const unique = [...new Set(ids)];
      if (unique.length < 2) return;
      if (groups.some((group) => group.match === match && group.key === key)) return;
      groups.push({
        match,
        key,
        customers: unique.map((id) => {
          const customer = customers.find((item) => Number(item.id) === Number(id));
          return { id, name: customer?.name || '', email: customer?.email || customer?.billing_email || '' };
        }),
      });
    };
    const byEmail = new Map();
    const byName = new Map();
    customers.forEach((customer) => {
      [customer.email, customer.billing_email].forEach((email) => {
        const key = normalizeEmail(email);
        if (!key) return;
        if (!byEmail.has(key)) byEmail.set(key, []);
        byEmail.get(key).push(customer.id);
      });
      const nameKey = customer.normalized_name || normalizeName(customer.name);
      if (nameKey) {
        if (!byName.has(nameKey)) byName.set(nameKey, []);
        byName.get(nameKey).push(customer.id);
      }
    });
    const contacts = rowsFrom(
      db().exec(`SELECT customer_id, email FROM customer_contacts WHERE deleted_at IS NULL AND email <> ''`)
    );
    contacts.forEach((contact) => {
      const key = normalizeEmail(contact.email);
      if (!key) return;
      if (!byEmail.has(key)) byEmail.set(key, []);
      byEmail.get(key).push(contact.customer_id);
    });
    byEmail.forEach((ids, key) => pushGroup('email', key, ids));
    byName.forEach((ids, key) => pushGroup('name', key, ids));
    return groups;
  }

  function canonKey(key) {
    return String(key || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  function pick(mapped, keys) {
    for (const key of keys) {
      if (mapped[key] != null && String(mapped[key]).trim()) return String(mapped[key]).trim();
    }
    return '';
  }

  function importCustomers(rows) {
    let created = 0;
    let updated = 0;
    let skipped = 0;
    const details = [];
    (rows || []).forEach((raw, index) => {
      const mapped = {};
      Object.keys(raw || {}).forEach((key) => {
        mapped[canonKey(key)] = raw[key];
      });
      const company = pick(mapped, ['company', 'customer', 'account', 'companyname', 'legalname', 'accountname']);
      const personName = pick(mapped, ['name', 'fullname']);
      const first = pick(mapped, ['firstname', 'first']);
      const last = pick(mapped, ['lastname', 'last']);
      const contactName =
        pick(mapped, ['contact', 'contactname', 'person']) ||
        [first, last].filter(Boolean).join(' ') ||
        (company ? '' : personName);
      const name = company || personName || contactName;
      if (!name) {
        skipped += 1;
        return;
      }
      const email = pick(mapped, ['email', 'emailaddress', 'billingemail']);
      const phone = pick(mapped, ['phone', 'telephone', 'mobile']);
      const payload = {
        name,
        email,
        phone,
        contact: contactName && contactName !== name ? contactName : pick(mapped, ['contact', 'contactname', 'person']),
        industry: pick(mapped, ['industry']),
        source: pick(mapped, ['source', 'leadsource']),
        owner: pick(mapped, ['owner']),
        external_crm_id: pick(mapped, ['externalcrmid', 'externalid', 'crmid']),
        tags: pick(mapped, ['tags', 'tag']),
        notes: pick(mapped, ['notes', 'note']),
        billing_email: pick(mapped, ['billingemail']),
      };
      const match = matchCustomer({
        external_crm_id: payload.external_crm_id,
        email: payload.email || payload.billing_email,
        name: payload.name,
      });
      const compact = {};
      Object.keys(payload).forEach((key) => {
        if (String(payload[key] || '').trim()) compact[key] = payload[key];
      });
      let customer;
      let action;
      if (match) {
        const existing = match.customer;
        const contacts = (existing.contacts || []).map((contact) => ({ ...contact }));
        if (contactName || email) {
          const emailKey = normalizeEmail(email);
          const idx = contacts.findIndex((contact) => emailKey && normalizeEmail(contact.email) === emailKey);
          const contactPayload = {
            name: contactName || personName || name,
            email,
            phone,
            title: pick(mapped, ['title', 'jobtitle']),
            source: payload.source,
            owner: payload.owner,
            external_crm_id: payload.external_crm_id,
            is_primary: contacts.length === 0,
            is_billing: contacts.length === 0,
          };
          if (idx >= 0) contacts[idx] = { ...contacts[idx], ...contactPayload, id: contacts[idx].id };
          else contacts.push(contactPayload);
        }
        customer = updateCustomer(existing.id, { ...compact, contacts });
        action = 'updated';
        updated += 1;
      } else {
        const contacts = [];
        if (contactName || email || phone) {
          contacts.push({
            name: contactName || name,
            email,
            phone,
            title: pick(mapped, ['title', 'jobtitle']),
            source: payload.source,
            owner: payload.owner,
            external_crm_id: payload.external_crm_id,
            is_primary: true,
            is_billing: true,
          });
        }
        customer = createCustomer({ ...compact, contacts });
        action = 'created';
        created += 1;
      }
      if (details.length < 40) {
        details.push({ row: index + 2, action, matchedOn: match?.matchedOn || '', id: customer.id, name: customer.name });
      }
    });
    return { created, updated, skipped, details };
  }

  return {
    DEAL_STAGES,
    migrateSchema,
    setDealWonHook,
    listProducts,
    getProduct,
    createProduct,
    updateProduct,
    deleteProduct,
    listDeals,
    getDeal,
    createDeal,
    updateDeal,
    deleteDeal,
    convertDealToInvoice,
    listActivities,
    createActivity,
    updateActivity,
    completeActivity,
    deleteActivity,
    listQuotes,
    getQuote,
    createQuote,
    updateQuote,
    acceptQuote,
    declineQuote,
    onInvoiceSaved,
    customerRelationship,
    crmSummary,
    matchCustomer,
    findDuplicateCustomers,
    importCustomers,
  };
}

module.exports = { createCrm, DEAL_STAGES };
