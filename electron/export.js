require('./bootstrap-vendor');

const XLSX = require('xlsx');
const db = require('./db');

function sheet(rows) {
  return XLSX.utils.json_to_sheet(rows.length ? rows : [{ note: 'No rows' }]);
}

async function exportToExcel(filePath) {
  const year = new Date().getFullYear();
  const wb = XLSX.utils.book_new();
  const pl = db.profitAndLoss({ year });
  const bs = db.balanceSheet({});
  const tb = db.trialBalance({ year });
  const tax = db.getTaxAccounting(year);

  XLSX.utils.book_append_sheet(wb, sheet(db.listAccounts({ activeOnly: false })), 'Accounts');
  XLSX.utils.book_append_sheet(wb, sheet(db.listCustomers()), 'Customers');
  XLSX.utils.book_append_sheet(wb, sheet(db.listVendors()), 'Vendors');
  XLSX.utils.book_append_sheet(wb, sheet(db.listInvoices()), 'Invoices');
  XLSX.utils.book_append_sheet(wb, sheet(db.listExpenses()), 'Expenses');
  XLSX.utils.book_append_sheet(
    wb,
    sheet(
      db.listJournalEntries().flatMap((e) =>
        e.lines.map((l) => ({
          entry_id: e.id,
          entry_date: e.entry_date,
          memo: e.memo,
          account: `${l.account_code} ${l.account_name}`,
          debit: l.debit,
          credit: l.credit,
        }))
      )
    ),
    'Journal'
  );
  XLSX.utils.book_append_sheet(
    wb,
    sheet([
      { metric: 'Revenue', amount: pl.totalIncome },
      { metric: 'COGS', amount: pl.totalCogs },
      { metric: 'Expenses', amount: pl.totalExpenses },
      { metric: 'Net income', amount: pl.netIncome },
    ]),
    'PL Summary'
  );
  XLSX.utils.book_append_sheet(wb, sheet(tb.rows), 'Trial Balance');
  XLSX.utils.book_append_sheet(
    wb,
    sheet([
      { metric: 'Total assets', amount: bs.totalAssets },
      { metric: 'Total liabilities', amount: bs.totalLiabilities },
      { metric: 'Total equity', amount: bs.totalEquity },
    ]),
    'Balance Sheet'
  );
  XLSX.utils.book_append_sheet(wb, sheet(tax.calendar), 'Compliance');
  XLSX.utils.book_append_sheet(wb, sheet(tax.form1099), '1099 Watch');
  XLSX.utils.book_append_sheet(wb, sheet(db.listAuditEvents({ limit: 500 })), 'Audit');

  XLSX.writeFile(wb, filePath);
  return {
    path: filePath,
    accounts: db.listAccounts({ activeOnly: false }).length,
    invoices: db.listInvoices().length,
    expenses: db.listExpenses().length,
  };
}

module.exports = { exportToExcel };
