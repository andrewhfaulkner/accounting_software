const core = require('./core');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;


const ACCOUNT_TYPES = new Set(['asset', 'liability', 'equity', 'income', 'cogs', 'expense']);

function accountByCode(code) {
  return queryAll(`SELECT * FROM accounts WHERE code = ?`, [String(code)])[0] || null;
}

function listAccounts({ activeOnly = true } = {}) {
  assertDb();
  const sql = activeOnly
    ? `SELECT * FROM accounts WHERE is_active = 1 ORDER BY code`
    : `SELECT * FROM accounts ORDER BY code`;
  return rowsFrom(core.database().exec(sql));
}

function createAccount({ code, name, account_type, tax_mapping = '' }) {
  assertDb();
  if (!ACCOUNT_TYPES.has(account_type)) throw new Error(`Invalid account type: ${account_type}`);
  core.database().run(
    `INSERT INTO accounts (code, name, account_type, tax_mapping, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, datetime('now'), datetime('now'))`,
    [String(code).trim(), String(name).trim(), account_type, String(tax_mapping || '').trim()]
  );
  const id = lastId();
  audit('account', id, 'created', `${code} ${name}`);
  persist();
  return queryAll(`SELECT * FROM accounts WHERE id = ?`, [id])[0];
}

function updateAccount(id, payload) {
  assertDb();
  const existing = queryAll(`SELECT * FROM accounts WHERE id = ?`, [Number(id)])[0];
  if (!existing) throw new Error('Account not found');
  const account_type = payload.account_type || existing.account_type;
  if (!ACCOUNT_TYPES.has(account_type)) throw new Error(`Invalid account type: ${account_type}`);
  core.database().run(
    `UPDATE accounts SET code=?, name=?, account_type=?, tax_mapping=?, is_active=?, updated_at=datetime('now') WHERE id=?`,
    [
      String(payload.code ?? existing.code).trim(),
      String(payload.name ?? existing.name).trim(),
      account_type,
      String(payload.tax_mapping ?? existing.tax_mapping).trim(),
      payload.is_active === false || payload.is_active === 0 ? 0 : 1,
      Number(id),
    ]
  );
  audit('account', id, 'updated');
  persist();
  return queryAll(`SELECT * FROM accounts WHERE id = ?`, [Number(id)])[0];
}

module.exports = {
  accountByCode,
  listAccounts,
  createAccount,
  updateAccount,
};
