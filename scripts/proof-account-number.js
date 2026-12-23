const fs = require('fs');
const os = require('os');
const path = require('path');
const initSqlJs = require('sql.js');
const db = require('../electron/db');
const core = require('../electron/db/core');
const schema = require('../electron/db/schema');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function indexNames() {
  return core.rowsFrom(core.database().exec(`SELECT name FROM sqlite_master WHERE type = 'index'`)).map((row) => row.name);
}

function queryPlan(sql) {
  return core
    .rowsFrom(core.database().exec(`EXPLAIN QUERY PLAN ${sql}`))
    .map((row) => Object.values(row).join(' '))
    .join(' | ');
}

async function writeLegacyBooks(dir) {
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', file),
  });
  const database = new SQL.Database();
  database.run(`
    CREATE TABLE customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT,
      account_number TEXT NOT NULL DEFAULT ''
    );
  `);
  database.run(`INSERT INTO customers (name, account_number) VALUES ('Kept Co', '1001')`);
  database.run(`INSERT INTO customers (name, account_number) VALUES ('Dup Co', '1001')`);
  database.run(`INSERT INTO customers (name, account_number) VALUES ('Blank Co', '')`);
  database.run(`INSERT INTO customers (name, account_number) VALUES ('Named Co', 'NW-100')`);
  const filePath = path.join(dir, 'ledger-local.sqlite');
  fs.writeFileSync(filePath, Buffer.from(database.export()));
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'versa-acct-'));
  await db.initDatabase(dir);

  const first = db.createCustomer({ name: 'First Customer' });
  assert(first.account_number === '1001', `first number ${first.account_number}`);
  const second = db.createCustomer({ name: 'Second Customer' });
  assert(second.account_number === '1002', `second number ${second.account_number}`);

  const named = db.createCustomer({ name: 'Named', account_number: 'NW-100' });
  assert(named.account_number === 'NW-100', 'kept typed number');
  const afterNamed = db.createCustomer({ name: 'After named' });
  assert(afterNamed.account_number === '1003', `after named ${afterNamed.account_number}`);

  const kept = db.updateCustomer(named.id, { name: 'Named', account_number: 'NW-100' });
  assert(kept.account_number === 'NW-100', 'update kept existing number');

  const cleared = db.updateCustomer(second.id, { name: 'Second Customer', account_number: '' });
  assert(cleared.account_number === '1004', `cleared reassigned ${cleared.account_number}`);

  let duplicateRejected = false;
  try {
    db.createCustomer({ name: 'Duplicate', account_number: '1001' });
  } catch (error) {
    duplicateRejected = /already uses this account number/.test(error.message);
  }
  assert(duplicateRejected, 'duplicate account number was saved');

  const looked = db.getCustomerByAccountNumber('1001');
  assert(looked && looked.id === first.id, 'lookup by account number missed the customer');
  const found = db.listCustomers({ search: '1001' });
  assert(found.some((row) => row.id === first.id), 'search missed the account number');

  assert(indexNames().includes('idx_customers_account_number'), 'missing unique customer account index');
  assert(indexNames().includes('idx_customer_accounts_account_number'), 'missing customer_accounts number index');
  const plan = queryPlan(`SELECT id FROM customers WHERE account_number = '1001' AND deleted_at IS NULL`);
  assert(/idx_customers_account_number/.test(plan), `lookup did not use the index: ${plan}`);

  db.deleteCustomer(afterNamed.id);
  const reused = db.createCustomer({ name: 'After delete' });
  assert(reused.account_number === '1005', `next after delete ${reused.account_number}`);

  const fromList = db.createCustomer({
    name: 'List only',
    accounts: [{ label: 'Billing', account_number: 'LIST-9', is_default: true }],
  });
  assert(fromList.account_number === 'LIST-9', `copied list number ${fromList.account_number}`);

  db.flushPersist();

  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'versa-acct-legacy-'));
  await writeLegacyBooks(legacyDir);
  await db.initDatabase(legacyDir);
  const migrated = db.listCustomers();
  const byName = Object.fromEntries(migrated.map((row) => [row.name, row.account_number]));
  assert(byName['Kept Co'] === '1001', `kept first duplicate ${byName['Kept Co']}`);
  assert(byName['Dup Co'] && byName['Dup Co'] !== '1001', `duplicate was not reassigned: ${byName['Dup Co']}`);
  assert(byName['Blank Co'], 'blank customer was not backfilled');
  assert(byName['Named Co'] === 'NW-100', 'named number changed');
  const numbers = migrated.map((row) => row.account_number);
  assert(new Set(numbers).size === numbers.length, 'migrated numbers are not unique');
  assert(indexNames().includes('idx_customers_account_number'), 'legacy books missing unique index');

  schema.migrate();
  const again = db.listCustomers();
  assert(again.length === migrated.length, 'second migrate dropped a customer');

  console.log(
    JSON.stringify({
      ok: true,
      first: first.account_number,
      index: 'idx_customers_account_number',
      duplicateRejected,
      migrated: byName,
    })
  );
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
