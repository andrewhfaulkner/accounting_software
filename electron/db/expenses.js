const core = require('./core');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;

function accountByCode(...args) { return require('./accounts').accountByCode(...args); }
function createJournalEntry(...args) { return require('./journal').createJournalEntry(...args); }
function getCustomer(...args) { return require('./customers').getCustomer(...args); }

function listExpenses({ search = '', account_id = '' } = {}) {
  assertDb();
  let sql = `
    SELECT e.*, a.code AS account_code, a.name AS account_name, v.name AS vendor_name,
           c.name AS customer_name, d.name AS deal_name
    FROM expenses e
    LEFT JOIN accounts a ON a.id = e.account_id
    LEFT JOIN vendors v ON v.id = e.vendor_id
    LEFT JOIN customers c ON c.id = e.customer_id
    LEFT JOIN deals d ON d.id = e.deal_id
    WHERE e.deleted_at IS NULL`;
  const params = [];
  if (account_id) {
    sql += ` AND e.account_id = ?`;
    params.push(Number(account_id));
  }
  if (search) {
    const like = `%${String(search).toLowerCase()}%`;
    sql += ` AND (lower(e.notes) LIKE ? OR lower(e.category) LIKE ? OR lower(COALESCE(v.name,'')) LIKE ?
      OR lower(COALESCE(c.name,'')) LIKE ? OR lower(COALESCE(d.name,'')) LIKE ?)`;
    params.push(like, like, like, like, like);
  }
  sql += ` ORDER BY e.date DESC, e.id DESC`;
  return queryAll(sql, params);
}

function getExpense(id) {
  assertDb();
  return (
    queryAll(`SELECT e.*, a.code AS account_code, a.name AS account_name, v.name AS vendor_name,
                c.name AS customer_name, d.name AS deal_name
         FROM expenses e
         LEFT JOIN accounts a ON a.id = e.account_id
         LEFT JOIN vendors v ON v.id = e.vendor_id
         LEFT JOIN customers c ON c.id = e.customer_id
         LEFT JOIN deals d ON d.id = e.deal_id
         WHERE e.id = ? AND e.deleted_at IS NULL`, [Number(id)])[0] || null
  );
}

function postExpenseJournal(expense) {
  const cash = accountByCode('1000')?.id;
  const accountId = expense.account_id || accountByCode('6900')?.id;
  if (!cash || !accountId) throw new Error('Cash/expense accounts missing');
  return createJournalEntry({
    entry_date: expense.date,
    memo: expense.notes || expense.category || `Expense #${expense.id}`,
    source_type: 'expense',
    source_id: expense.id,
    lines: [
      { account_id: accountId, description: expense.notes || expense.category, debit: expense.amount, credit: 0 },
      { account_id: cash, description: expense.notes || expense.category, debit: 0, credit: expense.amount },
    ],
  });
}

function expenseLinks(payload, existing = {}) {
  const customer_id =
    payload.customer_id !== undefined
      ? Number(payload.customer_id) || null
      : existing.customer_id
        ? Number(existing.customer_id)
        : null;
  const deal_id =
    payload.deal_id !== undefined ? Number(payload.deal_id) || null : existing.deal_id ? Number(existing.deal_id) : null;
  if (customer_id && !getCustomer(customer_id)) throw new Error('Customer not found');
  if (deal_id) {
    const deal = queryAll(`SELECT id, customer_id FROM deals WHERE id = ? AND deleted_at IS NULL`, [Number(deal_id)])[0];
    if (!deal) throw new Error('Deal not found');
    if (customer_id && Number(deal.customer_id) !== Number(customer_id)) {
      throw new Error('Deal belongs to a different customer');
    }
  }
  return { customer_id, deal_id };
}

function workExpenseFields(payload, existing = {}) {
  const engagement_id =
    payload.engagement_id !== undefined
      ? Number(payload.engagement_id) || null
      : existing.engagement_id
        ? Number(existing.engagement_id)
        : null;
  const pass_through =
    payload.pass_through !== undefined ? (payload.pass_through ? 1 : 0) : Number(existing.pass_through) ? 1 : 0;
  const markup_percent =
    payload.markup_percent !== undefined ? money(payload.markup_percent) : money(existing.markup_percent || 0);
  if (markup_percent < 0) throw new Error('Markup cannot be negative');
  if (engagement_id && core.workApi()) core.workApi().assertEngagement(engagement_id, payload.customer_id !== undefined ? Number(payload.customer_id) || null : existing.customer_id);
  return { engagement_id, pass_through, markup_percent };
}

function createExpense(payload) {
  assertDb();
  const amount = money(payload.amount);
  if (!(amount > 0)) throw new Error('Amount must be positive');
  const account_id = payload.account_id ? Number(payload.account_id) : accountByCode('6900')?.id;
  const links = expenseLinks(payload);
  const work = workExpenseFields(payload);
  core.database().run(
    `INSERT INTO expenses
      (amount, date, account_id, vendor_id, category, notes, customer_id, deal_id, engagement_id, pass_through, markup_percent, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    [
      amount,
      payload.date || today(),
      account_id || null,
      payload.vendor_id ? Number(payload.vendor_id) : null,
      String(payload.category || 'General').trim(),
      String(payload.notes || '').trim(),
      links.customer_id,
      links.deal_id,
      work.engagement_id,
      work.pass_through,
      work.markup_percent,
    ]
  );
  const id = lastId();
  let expense = getExpense(id);
  const entry = postExpenseJournal(expense);
  core.database().run(`UPDATE expenses SET journal_entry_id=? WHERE id=?`, [entry.id, id]);
  audit('expense', id, 'created');
  persist();
  return getExpense(id);
}

function updateExpense(id, payload) {
  assertDb();
  const existing = getExpense(id);
  if (!existing) throw new Error('Expense not found');
  const links = expenseLinks(payload, existing);
  const work = workExpenseFields(payload, existing);
  const nextAmount = money(payload.amount ?? existing.amount);
  const nextDate = payload.date || existing.date;
  const nextAccount = payload.account_id ? Number(payload.account_id) : existing.account_id;
  const nextVendor = payload.vendor_id != null ? Number(payload.vendor_id) || null : existing.vendor_id;
  const nextCategory = String(payload.category ?? existing.category).trim();
  const nextNotes = String(payload.notes ?? existing.notes).trim();
  const booksChanged =
    nextAmount !== money(existing.amount) ||
    nextDate !== existing.date ||
    Number(nextAccount || 0) !== Number(existing.account_id || 0) ||
    Number(nextVendor || 0) !== Number(existing.vendor_id || 0) ||
    nextCategory !== String(existing.category || '') ||
    nextNotes !== String(existing.notes || '');
  if (existing.journal_entry_id && booksChanged) {
    throw new Error('Posted expenses cannot change amount or accounts. Customer and deal links can still be updated.');
  }
  core.database().run(
    `UPDATE expenses SET amount=?, date=?, account_id=?, vendor_id=?, category=?, notes=?, customer_id=?, deal_id=?,
      engagement_id=?, pass_through=?, markup_percent=?, updated_at=datetime('now') WHERE id=?`,
    [
      nextAmount,
      nextDate,
      nextAccount,
      nextVendor,
      nextCategory,
      nextNotes,
      links.customer_id,
      links.deal_id,
      work.engagement_id,
      work.pass_through,
      work.markup_percent,
      Number(id),
    ]
  );
  audit('expense', id, 'updated');
  persist();
  return getExpense(id);
}

function deleteExpense(id) {
  assertDb();
  core.database().run(`UPDATE expenses SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [
    Number(id),
  ]);
  audit('expense', id, 'deleted');
  persist();
  return { ok: true };
}

module.exports = {
  listExpenses,
  getExpense,
  postExpenseJournal,
  expenseLinks,
  workExpenseFields,
  createExpense,
  updateExpense,
  deleteExpense,
};
