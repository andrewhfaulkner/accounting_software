const core = require('./core');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;

function accountBalances(...args) { return require('./journal').accountBalances(...args); }
function accountByCode(...args) { return require('./accounts').accountByCode(...args); }
function getTaxAccounting(...args) { return require('./tax').getTaxAccounting(...args); }
function listInvoices(...args) { return require('./invoices').listInvoices(...args); }
function salesTaxSummary(...args) { return require('./tax').salesTaxSummary(...args); }

function profitAndLoss({ year } = {}) {
  const y = Number(year) || currentYear();
  const from = `${y}-01-01`;
  const to = `${y}-12-31`;
  const balances = accountBalances({ from, to });
  const income = balances.filter((a) => a.account_type === 'income');
  const cogs = balances.filter((a) => a.account_type === 'cogs');
  const expenses = balances.filter((a) => a.account_type === 'expense');
  const totalIncome = money(income.reduce((s, a) => s + a.balance, 0));
  const totalCogs = money(cogs.reduce((s, a) => s + a.balance, 0));
  const totalExpenses = money(expenses.reduce((s, a) => s + a.balance, 0));
  const grossProfit = money(totalIncome - totalCogs);
  const netIncome = money(grossProfit - totalExpenses);
  return { year: y, from, to, income, cogs, expenses, totalIncome, totalCogs, totalExpenses, grossProfit, netIncome };
}

function balanceSheet({ asOf } = {}) {
  const to = asOf || today();
  const balances = accountBalances({ to });
  const assets = balances.filter((a) => a.account_type === 'asset');
  const liabilities = balances.filter((a) => a.account_type === 'liability');
  const equity = balances.filter((a) => a.account_type === 'equity');
  const pl = profitAndLoss({ year: Number(to.slice(0, 4)) });
  const totalAssets = money(assets.reduce((s, a) => s + a.balance, 0));
  const totalLiabilities = money(liabilities.reduce((s, a) => s + a.balance, 0));
  const equitySubtotal = money(equity.reduce((s, a) => s + a.balance, 0));
  const totalEquity = money(equitySubtotal + pl.netIncome);
  return {
    asOf: to,
    assets,
    liabilities,
    equity,
    retainedEarningsYtd: pl.netIncome,
    totalAssets,
    totalLiabilities,
    totalEquity,
    balanced: money(totalAssets) === money(totalLiabilities + totalEquity),
  };
}

function trialBalance({ year } = {}) {
  const y = Number(year) || currentYear();
  const rows = accountBalances({ from: `${y}-01-01`, to: `${y}-12-31` }).filter(
    (a) => a.debits || a.credits
  );
  return {
    year: y,
    rows,
    totalDebits: money(rows.reduce((s, a) => s + a.debits, 0)),
    totalCredits: money(rows.reduce((s, a) => s + a.credits, 0)),
  };
}

function cashFlowSimple({ year } = {}) {
  const pl = profitAndLoss({ year });
  const cash = accountByCode('1000');
  const cashBal = cash
    ? accountBalances({ from: `${pl.year}-01-01`, to: `${pl.year}-12-31` }).find((a) => a.id === cash.id)
    : null;
  return {
    year: pl.year,
    netIncome: pl.netIncome,
    cashChange: cashBal ? money(cashBal.debits - cashBal.credits) : 0,
    note: 'Simplified cash view from Cash account activity and net income (not a full SCF).',
  };
}

function listAuditEvents({ limit = 100 } = {}) {
  assertDb();
  return queryAll(`SELECT * FROM audit_events ORDER BY id DESC LIMIT ?`, [Math.min(Number(limit) || 100, 500)]);
}

function monthlyResults(year) {
  const y = String(Number(year) || currentYear());
  const rows = queryAll(`SELECT substr(je.entry_date, 1, 7) AS ym, a.account_type AS account_type,
              COALESCE(SUM(jl.credit), 0) AS credits, COALESCE(SUM(jl.debit), 0) AS debits
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.deleted_at IS NULL
         AND substr(je.entry_date, 1, 4) = ?
         AND a.account_type IN ('income', 'expense', 'cogs')
       GROUP BY ym, a.account_type`, [y]);
  const cashRows = queryAll(`SELECT substr(je.entry_date, 1, 7) AS ym,
              COALESCE(SUM(jl.debit), 0) AS debits, COALESCE(SUM(jl.credit), 0) AS credits
       FROM journal_lines jl
       JOIN journal_entries je ON je.id = jl.entry_id
       JOIN accounts a ON a.id = jl.account_id
       WHERE je.deleted_at IS NULL
         AND substr(je.entry_date, 1, 4) = ?
         AND a.code = '1000'
       GROUP BY ym`, [y]);
  const labels = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return labels.map((label, index) => {
    const ym = `${y}-${String(index + 1).padStart(2, '0')}`;
    const income = rows
      .filter((row) => row.ym === ym && row.account_type === 'income')
      .reduce((sum, row) => sum + Number(row.credits || 0) - Number(row.debits || 0), 0);
    const expenses = rows
      .filter((row) => row.ym === ym && (row.account_type === 'expense' || row.account_type === 'cogs'))
      .reduce((sum, row) => sum + Number(row.debits || 0) - Number(row.credits || 0), 0);
    const cash = cashRows.find((row) => row.ym === ym);
    const cashIn = Number(cash?.debits || 0);
    const cashOut = Number(cash?.credits || 0);
    return {
      month: ym,
      label,
      income: money(income),
      expenses: money(expenses),
      net: money(income - expenses),
      cashIn: money(cashIn),
      cashOut: money(cashOut),
      cash: money(cashIn - cashOut),
    };
  });
}

function dashboard(year) {
  assertDb();
  const y = Number(year) || currentYear();
  const pl = profitAndLoss({ year: y });
  const salesTax = salesTaxSummary(y);
  const openInvoices = listInvoices({ status: 'sent' });
  const ar = money(openInvoices.reduce((s, i) => s + Number(i.total || 0), 0));
  const tax = getTaxAccounting(y);
  return {
    year: y,
    profitAndLoss: pl,
    months: monthlyResults(y),
    openInvoiceCount: openInvoices.length,
    accountsReceivable: ar,
    salesTax,
    franchiseUnder: tax.franchise.underThreshold,
    upcomingCompliance: tax.calendar.filter((c) => c.status === 'open').slice(0, 6),
    crm: core.crmApi() ? core.crmApi().crmSummary(y) : null,
  };
}

module.exports = {
  profitAndLoss,
  balanceSheet,
  trialBalance,
  cashFlowSimple,
  listAuditEvents,
  monthlyResults,
  dashboard,
};
