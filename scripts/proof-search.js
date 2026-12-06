const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../electron/db');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'versa-search-'));
  await db.initDatabase(dir);
  const customer = db.createCustomer({ name: "O'Brien & Co", email: 'o@example.com' });
  const found = db.listCustomers({ search: "O'Brien" });
  assert(found.some((row) => row.id === customer.id), 'apostrophe search missed the customer');
  const invoices = db.listInvoices({ search: "100%" });
  assert(Array.isArray(invoices), 'invoice search with percent did not return a list');
  db.flushPersist();
  const stat = fs.statSync(path.join(dir, 'ledger-local.sqlite'));
  assert(stat.size > 100, 'flush did not write a database file');
  console.log(JSON.stringify({ ok: true, bytes: stat.size }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
