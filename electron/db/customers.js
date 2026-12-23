const core = require('./core');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;


function mapCustomerRow(row) {
  if (!row) return null;
  return {
    ...row,
    phone: row.phone || '',
    website: row.website || '',
    billing_email: row.billing_email || '',
    billing_address_line1: row.billing_address_line1 || '',
    billing_address_line2: row.billing_address_line2 || '',
    billing_city: row.billing_city || '',
    billing_state: row.billing_state || '',
    billing_postal_code: row.billing_postal_code || '',
    shipping_address_line1: row.shipping_address_line1 || '',
    shipping_address_line2: row.shipping_address_line2 || '',
    shipping_city: row.shipping_city || '',
    shipping_state: row.shipping_state || '',
    shipping_postal_code: row.shipping_postal_code || '',
    account_number: row.account_number || '',
    payment_terms: row.payment_terms || '',
    credit_limit: Number(row.credit_limit || 0),
    tax_id: row.tax_id || '',
    tax_exempt: Number(row.tax_exempt) === 1,
    industry: row.industry || '',
    source: row.source || '',
    owner: row.owner || '',
    external_crm_id: row.external_crm_id || '',
    tags: row.tags || '',
    normalized_name: row.normalized_name || normalizeCustomerName(row.name),
  };
}

function listCustomerContacts(customerId) {
  return queryAll(`SELECT * FROM customer_contacts
       WHERE customer_id = ? AND deleted_at IS NULL
       ORDER BY is_primary DESC, name COLLATE NOCASE, id`, [Number(customerId)]).map((c) => ({
    ...c,
    is_primary: Number(c.is_primary) === 1,
    is_billing: Number(c.is_billing) === 1,
    source: c.source || '',
    owner: c.owner || '',
    external_crm_id: c.external_crm_id || '',
  }));
}

function listCustomerAccounts(customerId) {
  return queryAll(`SELECT * FROM customer_accounts
       WHERE customer_id = ? AND deleted_at IS NULL
       ORDER BY is_default DESC, label COLLATE NOCASE, id`, [Number(customerId)]).map((a) => ({
    ...a,
    is_default: Number(a.is_default) === 1,
  }));
}

function replaceCustomerContacts(customerId, contacts) {
  const existing = listCustomerContacts(customerId);
  const keep = new Set();
  (contacts || [])
    .filter((c) => String(c.name || '').trim() || String(c.email || '').trim() || String(c.phone || '').trim())
    .forEach((c) => {
      const fields = [
        String(c.name || '').trim(),
        String(c.title || '').trim(),
        String(c.email || '').trim(),
        String(c.phone || '').trim(),
        c.is_primary ? 1 : 0,
        c.is_billing ? 1 : 0,
        String(c.notes || '').trim(),
        String(c.source || '').trim(),
        String(c.owner || '').trim(),
        String(c.external_crm_id || '').trim(),
      ];
      const existingId = Number(c.id);
      if (existingId && existing.some((row) => Number(row.id) === existingId)) {
        core.database().run(
          `UPDATE customer_contacts SET name=?, title=?, email=?, phone=?, is_primary=?, is_billing=?, notes=?,
            source=?, owner=?, external_crm_id=?, deleted_at=NULL, updated_at=datetime('now')
           WHERE id=? AND customer_id=?`,
          [...fields, existingId, Number(customerId)]
        );
        keep.add(existingId);
      } else {
        core.database().run(
          `INSERT INTO customer_contacts
            (customer_id, name, title, email, phone, is_primary, is_billing, notes, source, owner, external_crm_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
          [Number(customerId), ...fields]
        );
        keep.add(lastId());
      }
    });
  existing.forEach((row) => {
    if (!keep.has(Number(row.id))) {
      core.database().run(`UPDATE customer_contacts SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [
        Number(row.id),
      ]);
    }
  });
}

function replaceCustomerAccounts(customerId, accounts) {
  core.database().run(`UPDATE customer_accounts SET deleted_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`, [
    Number(customerId),
  ]);
  (accounts || [])
    .filter((a) => String(a.label || '').trim() || String(a.account_number || '').trim())
    .forEach((a) => {
      core.database().run(
        `INSERT INTO customer_accounts
          (customer_id, label, account_number, account_type, payment_method, notes, is_default, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
        [
          Number(customerId),
          String(a.label || '').trim(),
          String(a.account_number || '').trim(),
          String(a.account_type || 'billing').trim() || 'billing',
          String(a.payment_method || '').trim(),
          String(a.notes || '').trim(),
          a.is_default ? 1 : 0,
        ]
      );
    });
}

function customerPayloadFields(payload, existing = {}) {
  const name = String(payload.name ?? existing.name ?? '').trim();
  if (!name) throw new Error('Customer name is required');
  const addressFallback = String(payload.address ?? existing.address ?? '').trim();
  const billing1 =
    String(payload.billing_address_line1 ?? existing.billing_address_line1 ?? '').trim() || addressFallback;
  return {
    name,
    contact: String(payload.contact ?? existing.contact ?? '').trim(),
    email: String(payload.email ?? existing.email ?? '').trim(),
    address: addressFallback || billing1,
    phone: String(payload.phone ?? existing.phone ?? '').trim(),
    website: String(payload.website ?? existing.website ?? '').trim(),
    billing_email: String(payload.billing_email ?? existing.billing_email ?? '').trim(),
    billing_address_line1: billing1,
    billing_address_line2: String(payload.billing_address_line2 ?? existing.billing_address_line2 ?? '').trim(),
    billing_city: String(payload.billing_city ?? existing.billing_city ?? '').trim(),
    billing_state: String(payload.billing_state ?? existing.billing_state ?? '').trim().toUpperCase(),
    billing_postal_code: String(payload.billing_postal_code ?? existing.billing_postal_code ?? '').trim(),
    shipping_address_line1: String(payload.shipping_address_line1 ?? existing.shipping_address_line1 ?? '').trim(),
    shipping_address_line2: String(payload.shipping_address_line2 ?? existing.shipping_address_line2 ?? '').trim(),
    shipping_city: String(payload.shipping_city ?? existing.shipping_city ?? '').trim(),
    shipping_state: String(payload.shipping_state ?? existing.shipping_state ?? '').trim().toUpperCase(),
    shipping_postal_code: String(payload.shipping_postal_code ?? existing.shipping_postal_code ?? '').trim(),
    account_number: String(payload.account_number ?? existing.account_number ?? '').trim(),
    payment_terms: String(payload.payment_terms ?? existing.payment_terms ?? '').trim(),
    credit_limit: Number(payload.credit_limit != null ? payload.credit_limit : existing.credit_limit || 0) || 0,
    tax_id: String(payload.tax_id ?? existing.tax_id ?? '').trim(),
    tax_exempt: payload.tax_exempt != null ? (payload.tax_exempt ? 1 : 0) : Number(existing.tax_exempt) === 1 ? 1 : 0,
    industry: String(payload.industry ?? existing.industry ?? '').trim(),
    source: String(payload.source ?? existing.source ?? '').trim(),
    owner: String(payload.owner ?? existing.owner ?? '').trim(),
    external_crm_id: String(payload.external_crm_id ?? existing.external_crm_id ?? '').trim(),
    tags: String(payload.tags ?? existing.tags ?? '').trim(),
    normalized_name: normalizeCustomerName(name),
    notes: String(payload.notes ?? existing.notes ?? '').trim(),
  };
}

function assertExternalCrmId(externalId, exceptId) {
  const value = String(externalId || '').trim();
  if (!value) return;
  const row = queryAll(
    `SELECT id FROM customers WHERE deleted_at IS NULL AND external_crm_id = ? LIMIT 1`,
    [value]
  )[0];
  if (row && Number(row.id) !== Number(exceptId || 0)) {
    throw new Error('Another customer already uses this external CRM id');
  }
}

function normalizeAccountNumber(value) {
  return String(value || '').trim();
}

function liveAccountNumbers(exceptId) {
  return queryAll(
    `SELECT id, account_number FROM customers
     WHERE deleted_at IS NULL AND account_number <> ''`
  )
    .filter((row) => Number(row.id) !== Number(exceptId || 0))
    .map((row) => normalizeAccountNumber(row.account_number))
    .filter(Boolean);
}

function nextCustomerAccountNumber(exceptId) {
  const used = new Set(liveAccountNumbers(exceptId));
  const numeric = [...used].filter((value) => /^\d+$/.test(value)).map((value) => Number(value));
  let candidate = numeric.length ? Math.max(...numeric) + 1 : 1001;
  while (used.has(String(candidate))) candidate += 1;
  return String(candidate);
}

function accountNumberFromAccounts(accounts, exceptId) {
  const rows = Array.isArray(accounts) ? accounts : [];
  const ordered = [...rows].sort((a, b) => Number(!!b.is_default) - Number(!!a.is_default));
  const used = new Set(liveAccountNumbers(exceptId));
  for (const account of ordered) {
    const value = normalizeAccountNumber(account && account.account_number);
    if (value && !used.has(value)) return value;
  }
  return '';
}

function assertCustomerAccountNumber(accountNumber, exceptId) {
  const value = normalizeAccountNumber(accountNumber);
  if (!value) throw new Error('Customer account number is required');
  const row = queryAll(
    `SELECT id FROM customers WHERE deleted_at IS NULL AND account_number = ? LIMIT 1`,
    [value]
  )[0];
  if (row && Number(row.id) !== Number(exceptId || 0)) {
    throw new Error('Another customer already uses this account number');
  }
}

function resolveCustomerAccountNumber({ requested, accounts, customerId, keepExisting }) {
  const value = normalizeAccountNumber(requested);
  if (value) {
    assertCustomerAccountNumber(value, customerId);
    return value;
  }
  if (keepExisting && customerId) {
    const stored = queryAll(
      `SELECT account_number FROM customers WHERE id = ? AND deleted_at IS NULL`,
      [Number(customerId)]
    )[0];
    const existing = normalizeAccountNumber(stored && stored.account_number);
    if (existing) return existing;
  }
  const fromList = accountNumberFromAccounts(
    accounts || (customerId ? listCustomerAccounts(customerId) : []),
    customerId
  );
  if (fromList) return fromList;
  return nextCustomerAccountNumber(customerId);
}

function persistCustomerAccountNumber(id, accountNumber) {
  core.database().run(
    `UPDATE customers SET account_number=?, updated_at=datetime('now') WHERE id=? AND deleted_at IS NULL`,
    [normalizeAccountNumber(accountNumber), Number(id)]
  );
}

function ensureCustomerAccountNumber(id) {
  const row = queryAll(`SELECT id, account_number FROM customers WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0];
  if (!row) return '';
  const current = normalizeAccountNumber(row.account_number);
  if (current) return current;
  const assigned = resolveCustomerAccountNumber({
    requested: '',
    accounts: listCustomerAccounts(id),
    customerId: id,
    keepExisting: false,
  });
  persistCustomerAccountNumber(id, assigned);
  persist();
  return assigned;
}

function backfillCustomerAccountNumbers() {
  const live = queryAll(
    `SELECT id, account_number FROM customers WHERE deleted_at IS NULL ORDER BY id`
  );
  const kept = new Set();
  live.forEach((row) => {
    const current = normalizeAccountNumber(row.account_number);
    if (current && !kept.has(current)) {
      kept.add(current);
      if (current !== row.account_number) persistCustomerAccountNumber(row.id, current);
      return;
    }
    const fromList = accountNumberFromAccounts(listCustomerAccounts(row.id), row.id);
    let assigned = fromList && !kept.has(fromList) ? fromList : '';
    if (!assigned) {
      assigned = nextCustomerAccountNumber();
      while (kept.has(assigned)) {
        assigned = String(Number(assigned) + 1);
      }
    }
    persistCustomerAccountNumber(row.id, assigned);
    kept.add(assigned);
  });
}

function getCustomerByAccountNumber(accountNumber) {
  assertDb();
  const value = normalizeAccountNumber(accountNumber);
  if (!value) return null;
  const row = queryAll(
    `SELECT id FROM customers WHERE account_number = ? AND deleted_at IS NULL LIMIT 1`,
    [value]
  )[0];
  return row ? getCustomer(row.id) : null;
}

function listCustomers({ search = '' } = {}) {
  assertDb();
  const params = [];
  let sql = `SELECT * FROM customers WHERE deleted_at IS NULL`;
  if (search) {
    const like = `%${String(search).toLowerCase()}%`;
    sql += ` AND (lower(name) LIKE ? OR lower(contact) LIKE ? OR lower(email) LIKE ?
      OR lower(account_number) LIKE ? OR lower(phone) LIKE ? OR lower(billing_email) LIKE ?
      OR lower(industry) LIKE ? OR lower(owner) LIKE ? OR lower(tags) LIKE ?
      OR lower(external_crm_id) LIKE ?)`;
    params.push(like, like, like, like, like, like, like, like, like, like);
  }
  sql += ` ORDER BY name COLLATE NOCASE`;
  return queryAll(sql, params).map(mapCustomerRow);
}

function getCustomer(id) {
  assertDb();
  ensureCustomerAccountNumber(id);
  const row = mapCustomerRow(
    queryAll(`SELECT * FROM customers WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0]
  );
  if (!row) return null;
  return {
    ...row,
    contacts: listCustomerContacts(id),
    accounts: listCustomerAccounts(id),
    relationship: core.crmApi() ? core.crmApi().customerRelationship(id) : null,
  };
}

function createCustomer(payload) {
  assertDb();
  const fields = customerPayloadFields(payload);
  fields.account_number = resolveCustomerAccountNumber({
    requested: fields.account_number,
    accounts: payload.accounts,
    customerId: null,
    keepExisting: false,
  });
  assertExternalCrmId(fields.external_crm_id);
  assertCustomerAccountNumber(fields.account_number);
  core.database().run(
    `INSERT INTO customers
      (name, contact, email, address, phone, website, billing_email,
       billing_address_line1, billing_address_line2, billing_city, billing_state, billing_postal_code,
       shipping_address_line1, shipping_address_line2, shipping_city, shipping_state, shipping_postal_code,
       account_number, payment_terms, credit_limit, tax_id, tax_exempt,
       industry, source, owner, external_crm_id, tags, normalized_name, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    [
      fields.name,
      fields.contact,
      fields.email,
      fields.address,
      fields.phone,
      fields.website,
      fields.billing_email,
      fields.billing_address_line1,
      fields.billing_address_line2,
      fields.billing_city,
      fields.billing_state,
      fields.billing_postal_code,
      fields.shipping_address_line1,
      fields.shipping_address_line2,
      fields.shipping_city,
      fields.shipping_state,
      fields.shipping_postal_code,
      fields.account_number,
      fields.payment_terms,
      fields.credit_limit,
      fields.tax_id,
      fields.tax_exempt,
      fields.industry,
      fields.source,
      fields.owner,
      fields.external_crm_id,
      fields.tags,
      fields.normalized_name,
      fields.notes,
    ]
  );
  const id = lastId();
  if (Array.isArray(payload.contacts)) replaceCustomerContacts(id, payload.contacts);
  if (Array.isArray(payload.accounts)) replaceCustomerAccounts(id, payload.accounts);
  audit('customer', id, 'created');
  if (core.crmApi()) {
    core.crmApi().createDeal({
      customer_id: id,
      name: fields.name,
      stage: 'lead',
      owner: fields.owner,
    });
  } else {
    persist();
  }
  return getCustomer(id);
}

function updateCustomer(id, payload) {
  assertDb();
  const existing = getCustomer(id);
  if (!existing) throw new Error('Customer not found');
  const fields = customerPayloadFields(payload, existing);
  fields.account_number = resolveCustomerAccountNumber({
    requested: payload.account_number != null ? payload.account_number : existing.account_number,
    accounts: Array.isArray(payload.accounts) ? payload.accounts : existing.accounts,
    customerId: id,
    keepExisting: payload.account_number == null,
  });
  assertExternalCrmId(fields.external_crm_id, id);
  assertCustomerAccountNumber(fields.account_number, id);
  core.database().run(
    `UPDATE customers SET
      name=?, contact=?, email=?, address=?, phone=?, website=?, billing_email=?,
      billing_address_line1=?, billing_address_line2=?, billing_city=?, billing_state=?, billing_postal_code=?,
      shipping_address_line1=?, shipping_address_line2=?, shipping_city=?, shipping_state=?, shipping_postal_code=?,
      account_number=?, payment_terms=?, credit_limit=?, tax_id=?, tax_exempt=?,
      industry=?, source=?, owner=?, external_crm_id=?, tags=?, normalized_name=?, notes=?, updated_at=datetime('now')
     WHERE id=?`,
    [
      fields.name,
      fields.contact,
      fields.email,
      fields.address,
      fields.phone,
      fields.website,
      fields.billing_email,
      fields.billing_address_line1,
      fields.billing_address_line2,
      fields.billing_city,
      fields.billing_state,
      fields.billing_postal_code,
      fields.shipping_address_line1,
      fields.shipping_address_line2,
      fields.shipping_city,
      fields.shipping_state,
      fields.shipping_postal_code,
      fields.account_number,
      fields.payment_terms,
      fields.credit_limit,
      fields.tax_id,
      fields.tax_exempt,
      fields.industry,
      fields.source,
      fields.owner,
      fields.external_crm_id,
      fields.tags,
      fields.normalized_name,
      fields.notes,
      Number(id),
    ]
  );
  if (Array.isArray(payload.contacts)) replaceCustomerContacts(id, payload.contacts);
  if (Array.isArray(payload.accounts)) replaceCustomerAccounts(id, payload.accounts);
  audit('customer', id, 'updated');
  persist();
  return getCustomer(id);
}

function deleteCustomer(id) {
  assertDb();
  core.database().run(`UPDATE customers SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [
    Number(id),
  ]);
  core.database().run(`UPDATE customer_contacts SET deleted_at=datetime('now') WHERE customer_id=?`, [Number(id)]);
  core.database().run(`UPDATE customer_accounts SET deleted_at=datetime('now') WHERE customer_id=?`, [Number(id)]);
  core.database().run(`UPDATE deals SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`, [
    Number(id),
  ]);
  core.database().run(`UPDATE activities SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`, [
    Number(id),
  ]);
  core.database().run(`UPDATE quotes SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`, [
    Number(id),
  ]);
  core.database().run(
    `UPDATE engagements SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`,
    [Number(id)]
  );
  core.database().run(
    `UPDATE engagement_tasks SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`,
    [Number(id)]
  );
  core.database().run(
    `UPDATE time_entries SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`,
    [Number(id)]
  );
  audit('customer', id, 'deleted');
  persist();
  return { ok: true };
}

function mapWorkLog(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    customer_id: Number(row.customer_id),
    account_id: row.account_id == null ? null : Number(row.account_id),
    account_code: row.account_code || '',
    account_name: row.account_name || '',
    work_date: row.work_date || '',
    description: row.description || '',
    hours: row.hours == null || row.hours === '' ? null : Number(row.hours),
    amount: row.amount == null || row.amount === '' ? null : money(row.amount),
  };
}

function listWorkLogs({ customer_id } = {}) {
  assertDb();
  const customerId = Number(customer_id);
  if (!customerId) return [];
  return queryAll(`SELECT w.*, a.code AS account_code, a.name AS account_name
       FROM work_logs w
       LEFT JOIN accounts a ON a.id = w.account_id
       WHERE w.deleted_at IS NULL AND w.customer_id = ?
       ORDER BY w.work_date DESC, w.id DESC`, [customerId]).map(mapWorkLog);
}

function createWorkLog(payload = {}) {
  assertDb();
  const customerId = Number(payload.customer_id);
  const customer = queryAll(`SELECT id FROM customers WHERE id = ? AND deleted_at IS NULL`, [customerId])[0];
  if (!customer) throw new Error('Customer not found');
  const description = String(payload.description || '').trim();
  if (!description) throw new Error('Description is required');
  const workDate = String(payload.work_date || today()).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(workDate)) throw new Error('Use a date in YYYY-MM-DD form');
  const hoursGiven = payload.hours !== '' && payload.hours != null && Number.isFinite(Number(payload.hours));
  const amountGiven = payload.amount !== '' && payload.amount != null && Number.isFinite(Number(payload.amount));
  if (!hoursGiven && !amountGiven) throw new Error('Enter hours or an amount');
  const hours = hoursGiven ? Math.round(Number(payload.hours) * 100) / 100 : null;
  const amount = amountGiven ? money(payload.amount) : null;
  if (hoursGiven && hours < 0) throw new Error('Hours cannot be negative');
  if (amountGiven && amount < 0) throw new Error('Amount cannot be negative');
  let accountId = null;
  if (payload.account_id) {
    accountId = Number(payload.account_id);
    const account = queryAll(`SELECT id FROM accounts WHERE id = ? AND is_active = 1`, [accountId])[0];
    if (!account) throw new Error('Account not found');
  }
  core.database().run(
    `INSERT INTO work_logs (customer_id, account_id, work_date, description, hours, amount, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    [customerId, accountId, workDate, description, hours, amount]
  );
  const id = lastId();
  audit('work_log', id, 'created', description);
  persist();
  return mapWorkLog(
    queryAll(`SELECT w.*, a.code AS account_code, a.name AS account_name
         FROM work_logs w
         LEFT JOIN accounts a ON a.id = w.account_id
         WHERE w.id = ?`, [id])[0]
  );
}

function deleteWorkLog(id) {
  assertDb();
  const row = queryAll(`SELECT * FROM work_logs WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0];
  if (!row) throw new Error('Work log not found');
  core.database().run(`UPDATE work_logs SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`, [
    Number(id),
  ]);
  audit('work_log', Number(id), 'deleted', row.description || '');
  persist();
  return { ok: true };
}

module.exports = {
  mapCustomerRow,
  listCustomerContacts,
  listCustomerAccounts,
  replaceCustomerContacts,
  replaceCustomerAccounts,
  customerPayloadFields,
  assertExternalCrmId,
  nextCustomerAccountNumber,
  backfillCustomerAccountNumbers,
  getCustomerByAccountNumber,
  listCustomers,
  getCustomer,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  mapWorkLog,
  listWorkLogs,
  createWorkLog,
  deleteWorkLog,
};
