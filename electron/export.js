require('./bootstrap-vendor');

const XLSX = require('xlsx');
const db = require('./db');

function money(value) {
  return Math.round(Number(value || 0) * 100) / 100;
}

function sheetFromRows(rows) {
  return XLSX.utils.json_to_sheet(rows);
}

async function exportToExcel(filePath) {
  const expenses = db.listExpenses({});
  const clients = db.listClients({});
  const invoices = db.listInvoices({});
  const history = db.listAllStatusHistory();

  const workbook = XLSX.utils.book_new();

  XLSX.utils.book_append_sheet(
    workbook,
    sheetFromRows(
      clients.map((row) => ({
        ID: row.id,
        Name: row.name,
        Stage: row.pipeline_stage,
        Contact: row.contact,
        Address: row.address,
        Notes: row.notes,
        'Open Follow-ups': row.open_followups || 0,
      }))
    ),
    'Clients'
  );

  const followups = db.listOpenFollowups();
  XLSX.utils.book_append_sheet(
    workbook,
    sheetFromRows(
      followups.map((row) => ({
        ID: row.id,
        'Client ID': row.client_id,
        Client: row.client_name,
        Title: row.title,
        'Due Date': row.due_date,
        Status: row.status,
      }))
    ),
    'Open Follow-ups'
  );

  XLSX.utils.book_append_sheet(
    workbook,
    sheetFromRows(
      expenses.map((row) => ({
        ID: row.id,
        Date: row.date,
        Category: row.category,
        Notes: row.notes,
        Amount: money(row.amount),
      }))
    ),
    'Expenses'
  );

  XLSX.utils.book_append_sheet(
    workbook,
    sheetFromRows(
      invoices.map((row) => ({
        ID: row.id,
        'Issue Date': row.issue_date,
        'Client ID': row.client_id,
        Client: row.client_name,
        Status: row.status,
        Notes: row.notes,
        Total: money(row.total),
      }))
    ),
    'Invoices'
  );

  const lineRows = [];
  invoices.forEach((invoice) => {
    (invoice.items || []).forEach((item) => {
      lineRows.push({
        'Invoice ID': invoice.id,
        Client: invoice.client_name,
        Description: item.description,
        Quantity: money(item.quantity),
        'Unit Price': money(item.unit_price),
        'Line Total': money(Number(item.quantity) * Number(item.unit_price)),
      });
    });
  });
  XLSX.utils.book_append_sheet(workbook, sheetFromRows(lineRows), 'Invoice Lines');

  XLSX.utils.book_append_sheet(
    workbook,
    sheetFromRows(
      history.map((row) => ({
        'History ID': row.id,
        'Invoice ID': row.invoice_id,
        Client: row.client_name,
        'From Status': row.from_status,
        'To Status': row.to_status,
        'Changed At': row.changed_at,
        Reason: row.reason,
      }))
    ),
    'Status History'
  );

  XLSX.writeFile(workbook, filePath);

  return {
    ok: true,
    path: filePath,
    clients: clients.length,
    expenses: expenses.length,
    invoices: invoices.length,
    statusHistory: history.length,
    dbPath: db.getDatabasePath(),
  };
}

module.exports = { exportToExcel };
