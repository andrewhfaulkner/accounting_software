const core = require('./core');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;

function listAccounts(...args) { return require('./accounts').listAccounts(...args); }

function createJournalEntry({ entry_date, memo = '', source_type = 'manual', source_id = null, lines }) {
  assertDb();
  if (!Array.isArray(lines) || lines.length < 2) {
    throw new Error('Journal entry needs at least two lines');
  }
  const normalized = lines.map((line) => ({
    account_id: Number(line.account_id),
    description: String(line.description || '').trim(),
    debit: money(line.debit),
    credit: money(line.credit),
  }));
  const debits = money(normalized.reduce((s, l) => s + l.debit, 0));
  const credits = money(normalized.reduce((s, l) => s + l.credit, 0));
  if (debits !== credits) {
    throw new Error(`Entry unbalanced: debits ${debits} != credits ${credits}`);
  }
  if (debits === 0) throw new Error('Entry amount cannot be zero');

  core.database().run(
    `INSERT INTO journal_entries (entry_date, memo, source_type, source_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`,
    [entry_date || today(), String(memo || ''), source_type, source_id]
  );
  const entryId = lastId();
  normalized.forEach((line) => {
    core.database().run(
      `INSERT INTO journal_lines (entry_id, account_id, description, debit, credit)
       VALUES (?, ?, ?, ?, ?)`,
      [entryId, line.account_id, line.description, line.debit, line.credit]
    );
  });
  audit('journal', entryId, 'created', memo);
  flushPersist();
  return getJournalEntry(entryId);
}

function getJournalEntry(id) {
  assertDb();
  const entry = queryAll(`SELECT * FROM journal_entries WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0];
  if (!entry) return null;
  entry.lines = queryAll(`SELECT jl.*, a.code AS account_code, a.name AS account_name
       FROM journal_lines jl
       JOIN accounts a ON a.id = jl.account_id
       WHERE jl.entry_id = ?
       ORDER BY jl.id`, [Number(id)]);
  return entry;
}

function listJournalEntries({ from = '', to = '' } = {}) {
  assertDb();
  const params = [];
  let sql = `SELECT * FROM journal_entries WHERE deleted_at IS NULL`;
  if (from) {
    sql += ` AND entry_date >= ?`;
    params.push(String(from));
  }
  if (to) {
    sql += ` AND entry_date <= ?`;
    params.push(String(to));
  }
  sql += ` ORDER BY entry_date DESC, id DESC`;
  return queryAll(sql, params).map((entry) => {
    entry.lines = queryAll(`SELECT jl.*, a.code AS account_code, a.name AS account_name
         FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
         WHERE jl.entry_id = ? ORDER BY jl.id`, [entry.id]);
    entry.total = money(entry.lines.reduce((s, l) => s + Number(l.debit || 0), 0));
    return entry;
  });
}

function accountBalances({ from = '', to = '' } = {}) {
  assertDb();
  const accounts = listAccounts({ activeOnly: false });
  return accounts.map((account) => {
    const params = [account.id];
    let sql = `
      SELECT COALESCE(SUM(jl.debit),0) AS debits, COALESCE(SUM(jl.credit),0) AS credits
      FROM journal_lines jl
      JOIN journal_entries je ON je.id = jl.entry_id
      WHERE je.deleted_at IS NULL AND jl.account_id = ?`;
    if (from) {
      sql += ` AND je.entry_date >= ?`;
      params.push(String(from));
    }
    if (to) {
      sql += ` AND je.entry_date <= ?`;
      params.push(String(to));
    }
    const row = queryAll(sql, params)[0] || { debits: 0, credits: 0 };
    const debits = money(row.debits);
    const credits = money(row.credits);
    let balance = 0;
    if (account.account_type === 'asset' || account.account_type === 'expense' || account.account_type === 'cogs') {
      balance = money(debits - credits);
    } else {
      balance = money(credits - debits);
    }
    return { ...account, debits, credits, balance };
  });
}

module.exports = {
  createJournalEntry,
  getJournalEntry,
  listJournalEntries,
  accountBalances,
};
