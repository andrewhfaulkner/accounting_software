const CONTRACT_TYPES = new Set(['msa', 'sow', 'retainer', 'nda', 'amendment']);
const CONTRACT_STATUSES = new Set([
  'draft',
  'sent',
  'negotiating',
  'signed',
  'active',
  'expired',
  'terminated',
]);
const TRANSITIONS = {
  draft: ['sent', 'negotiating', 'signed'],
  sent: ['negotiating', 'signed', 'draft'],
  negotiating: ['sent', 'signed'],
  signed: ['active', 'terminated'],
  active: ['expired', 'terminated'],
  expired: ['active'],
  terminated: [],
};
const REMINDER_WINDOWS = [90, 60, 30];

function createContracts(ctx) {
  const { getDb, queryAll, assertDb, persist, lastId, money, today, audit, getCustomer } = ctx;

  function db() {
    assertDb();
    return getDb();
  }

  function migrateSchema() {
    db().run(`
      CREATE TABLE IF NOT EXISTS contracts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        deal_id INTEGER,
        type TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft',
        effective_date TEXT,
        end_date TEXT,
        renewal_date TEXT,
        notice_period_days INTEGER NOT NULL DEFAULT 30,
        auto_renew INTEGER NOT NULL DEFAULT 0,
        value REAL NOT NULL DEFAULT 0,
        payment_terms TEXT NOT NULL DEFAULT '',
        document_path TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at TEXT,
        FOREIGN KEY (customer_id) REFERENCES customers(id)
      );
    `);
    db().run(`
      CREATE TABLE IF NOT EXISTS contract_reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        contract_id INTEGER NOT NULL,
        window_days INTEGER NOT NULL,
        fired_on TEXT NOT NULL,
        acknowledged_at TEXT,
        UNIQUE(contract_id, window_days),
        FOREIGN KEY (contract_id) REFERENCES contracts(id)
      );
    `);
    db().run(`CREATE INDEX IF NOT EXISTS idx_contracts_customer ON contracts(customer_id);`);
    db().run(`CREATE INDEX IF NOT EXISTS idx_contracts_deal ON contracts(deal_id);`);
    db().run(`CREATE INDEX IF NOT EXISTS idx_contracts_status ON contracts(status);`);
  }

  function mapContract(row) {
    if (!row) return null;
    return {
      ...row,
      value: money(row.value),
      auto_renew: Number(row.auto_renew) === 1,
      notice_period_days: Number(row.notice_period_days) || 0,
    };
  }

  function requireCustomer(customerId) {
    const customer = getCustomer(customerId);
    if (!customer) throw new Error('Customer not found');
    return customer;
  }

  function listContracts({ customer_id = '', deal_id = '', include_deleted = false } = {}) {
    const params = [];
    let sql = `SELECT c.*, cu.name AS customer_name
      FROM contracts c
      JOIN customers cu ON cu.id = c.customer_id
      WHERE 1 = 1`;
    if (!include_deleted) sql += ` AND c.deleted_at IS NULL`;
    if (customer_id) {
      sql += ` AND c.customer_id = ?`;
      params.push(Number(customer_id));
    }
    if (deal_id) {
      sql += ` AND c.deal_id = ?`;
      params.push(Number(deal_id));
    }
    sql += ` ORDER BY CASE c.status WHEN 'active' THEN 0 WHEN 'signed' THEN 1 ELSE 2 END, c.renewal_date, c.id DESC`;
    return queryAll(sql, params).map(mapContract);
  }

  function getContract(id) {
    return (
      mapContract(
        queryAll(
          `SELECT c.*, cu.name AS customer_name
           FROM contracts c
           JOIN customers cu ON cu.id = c.customer_id
           WHERE c.id = ? AND c.deleted_at IS NULL`,
          [Number(id)]
        )[0]
      ) || null
    );
  }

  function dateOrEmpty(value) {
    const text = String(value || '').trim();
    if (!text) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error('Dates must use YYYY-MM-DD');
    return text;
  }

  function createContract(payload = {}) {
    const customer = requireCustomer(payload.customer_id);
    const type = String(payload.type || 'msa').toLowerCase();
    if (!CONTRACT_TYPES.has(type)) throw new Error('Contract type must be MSA, SOW, retainer, NDA, or amendment');
    const status = String(payload.status || 'draft').toLowerCase();
    if (!CONTRACT_STATUSES.has(status)) throw new Error('Invalid contract status');
    db().run(
      `INSERT INTO contracts
        (customer_id, deal_id, type, status, effective_date, end_date, renewal_date, notice_period_days,
         auto_renew, value, payment_terms, document_path, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [
        customer.id,
        payload.deal_id ? Number(payload.deal_id) : null,
        type,
        status,
        dateOrEmpty(payload.effective_date),
        dateOrEmpty(payload.end_date),
        dateOrEmpty(payload.renewal_date),
        Math.max(0, Number(payload.notice_period_days) || 30),
        payload.auto_renew ? 1 : 0,
        money(payload.value || 0),
        String(payload.payment_terms || '').trim(),
        String(payload.document_path || '').trim(),
        String(payload.notes || '').trim(),
      ]
    );
    const id = lastId();
    audit('contract', id, 'created', type);
    persist();
    syncReminders();
    return getContract(id);
  }

  function updateContract(id, payload = {}) {
    const existing = getContract(id);
    if (!existing) throw new Error('Contract not found');
    const type = String(payload.type || existing.type).toLowerCase();
    if (!CONTRACT_TYPES.has(type)) throw new Error('Contract type must be MSA, SOW, retainer, NDA, or amendment');
    db().run(
      `UPDATE contracts SET type=?, effective_date=?, end_date=?, renewal_date=?, notice_period_days=?,
         auto_renew=?, value=?, payment_terms=?, document_path=?, notes=?, updated_at=datetime('now')
       WHERE id=?`,
      [
        type,
        payload.effective_date !== undefined ? dateOrEmpty(payload.effective_date) : existing.effective_date,
        payload.end_date !== undefined ? dateOrEmpty(payload.end_date) : existing.end_date,
        payload.renewal_date !== undefined ? dateOrEmpty(payload.renewal_date) : existing.renewal_date,
        payload.notice_period_days != null ? Math.max(0, Number(payload.notice_period_days) || 0) : existing.notice_period_days,
        payload.auto_renew != null ? (payload.auto_renew ? 1 : 0) : existing.auto_renew ? 1 : 0,
        payload.value != null ? money(payload.value) : existing.value,
        payload.payment_terms != null ? String(payload.payment_terms).trim() : existing.payment_terms,
        payload.document_path != null ? String(payload.document_path).trim() : existing.document_path,
        payload.notes != null ? String(payload.notes).trim() : existing.notes,
        existing.id,
      ]
    );
    audit('contract', existing.id, 'updated', type);
    persist();
    syncReminders();
    return getContract(existing.id);
  }

  function setContractStatus(id, status) {
    const existing = getContract(id);
    if (!existing) throw new Error('Contract not found');
    const next = String(status || '').toLowerCase();
    if (!CONTRACT_STATUSES.has(next)) throw new Error('Invalid contract status');
    const allowed = TRANSITIONS[existing.status] || [];
    if (next !== existing.status && !allowed.includes(next)) {
      throw new Error(`A ${existing.status} contract cannot move to ${next}`);
    }
    db().run(`UPDATE contracts SET status=?, updated_at=datetime('now') WHERE id=?`, [next, existing.id]);
    audit('contract', existing.id, 'status', `${existing.status}->${next}`);
    persist();
    syncReminders();
    return getContract(existing.id);
  }

  function deleteContract(id) {
    const existing = getContract(id);
    if (!existing) throw new Error('Contract not found');
    db().run(`UPDATE contracts SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [existing.id]);
    audit('contract', existing.id, 'deleted', existing.type);
    persist();
    return { ok: true };
  }

  function daysUntil(dateText) {
    if (!dateText) return null;
    const target = new Date(`${dateText}T00:00:00`);
    const start = new Date(`${today()}T00:00:00`);
    return Math.round((target.getTime() - start.getTime()) / 86400000);
  }

  function syncReminders() {
    const rows = listContracts({});
    rows.forEach((contract) => {
      if (!['signed', 'active'].includes(contract.status)) return;
      const anchor = contract.renewal_date || contract.end_date;
      const remaining = daysUntil(anchor);
      if (remaining == null || remaining < 0) return;
      REMINDER_WINDOWS.forEach((windowDays) => {
        if (remaining > windowDays) return;
        db().run(
          `INSERT OR IGNORE INTO contract_reminders (contract_id, window_days, fired_on) VALUES (?, ?, ?)`,
          [contract.id, windowDays, today()]
        );
      });
    });
    persist();
  }

  function listReminders() {
    syncReminders();
    return queryAll(
      `SELECT r.id, r.contract_id, r.window_days, r.fired_on, c.type, c.status, c.renewal_date, c.end_date,
              c.customer_id, cu.name AS customer_name
       FROM contract_reminders r
       JOIN contracts c ON c.id = r.contract_id
       JOIN customers cu ON cu.id = c.customer_id
       WHERE r.acknowledged_at IS NULL AND c.deleted_at IS NULL
       ORDER BY r.window_days, c.renewal_date, r.id`
    );
  }

  function dismissReminder(id) {
    db().run(`UPDATE contract_reminders SET acknowledged_at=datetime('now') WHERE id=?`, [Number(id)]);
    persist();
    return { ok: true };
  }

  function summaryLines(contract) {
    return [
      `Type: ${contract.type.toUpperCase()}`,
      `Status: ${contract.status}`,
      `Customer: ${contract.customer_name || ''}`,
      `Effective: ${contract.effective_date || '—'}`,
      `End: ${contract.end_date || '—'}`,
      `Renewal: ${contract.renewal_date || '—'}`,
      `Notice: ${contract.notice_period_days} days`,
      `Auto renew: ${contract.auto_renew ? 'yes' : 'no'}`,
      `Value: ${money(contract.value).toFixed(2)}`,
      `Payment terms: ${contract.payment_terms || '—'}`,
      contract.notes ? `Notes: ${contract.notes}` : '',
    ].filter(Boolean);
  }

  async function summaryPdfBuffer(id) {
    const contract = getContract(id);
    if (!contract) throw new Error('Contract not found');
    const PDFDocument = require('pdfkit');
    const buffer = await new Promise((resolve, reject) => {
      const doc = new PDFDocument({ size: 'LETTER', margin: 54 });
      const chunks = [];
      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
      doc.fontSize(18).text('Versa contract record');
      doc.moveDown(0.4);
      doc.fontSize(11);
      summaryLines(contract).forEach((line) => doc.text(line));
      doc.moveDown();
      doc.fontSize(9).fillColor('#555').text('Structured record plus this summary. This is not a redlined agreement.');
      doc.end();
    });
    return { contract, buffer, fileName: `${contract.type}-${contract.id}.pdf` };
  }

  return {
    migrateSchema,
    CONTRACT_TYPES: [...CONTRACT_TYPES],
    CONTRACT_STATUSES: [...CONTRACT_STATUSES],
    listContracts,
    getContract,
    createContract,
    updateContract,
    setContractStatus,
    deleteContract,
    listReminders,
    dismissReminder,
    summaryPdfBuffer,
  };
}

module.exports = { createContracts };
