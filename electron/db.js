const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const {
  ENTITY_TYPES,
  FRANCHISE,
  SALES_TAX,
  SELF_EMPLOYMENT,
  ESTIMATED,
  BPP,
  UNEMPLOYMENT,
  FORM_1099,
  QBI,
} = require('./tax-constants');

let db = null;
let dbPath = null;
let crmApi = null;
let workApi = null;

function normalizeCustomerName(name) {
  return String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

const ACCOUNT_TYPES = new Set(['asset', 'liability', 'equity', 'income', 'cogs', 'expense']);
const INVOICE_STATUSES = new Set(['draft', 'sent', 'paid', 'void']);

function rowsFrom(result) {
  if (!result.length) return [];
  const { columns, values } = result[0];
  return values.map((row) => {
    const obj = {};
    columns.forEach((col, i) => {
      obj[col] = row[i];
    });
    return obj;
  });
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function assertDb() {
  if (!db || !dbPath) throw new Error('Database is not initialized');
}

const PERSIST_DELAY_MS = 400;
let persistTimer = null;

function writeDatabaseFile() {
  assertDb();
  const buffer = Buffer.from(db.export());
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const tempPath = `${dbPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, buffer);
  fs.renameSync(tempPath, dbPath);
  return { path: dbPath, bytes: buffer.length };
}

function flushPersist() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  return writeDatabaseFile();
}

function schedulePersist() {
  assertDb();
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try {
      writeDatabaseFile();
    } catch (error) {
      console.error('Scheduled database write failed:', error);
    }
  }, PERSIST_DELAY_MS);
}

function persist() {
  schedulePersist();
}

function lastId() {
  return rowsFrom(db.exec('SELECT last_insert_rowid() AS id'))[0].id;
}

function money(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function currentYear() {
  return new Date().getFullYear();
}

function audit(entityType, entityId, action, detail = '') {
  db.run(
    `INSERT INTO audit_events (entity_type, entity_id, action, detail, created_at)
     VALUES (?, ?, ?, ?, datetime('now'))`,
    [entityType, entityId == null ? null : Number(entityId), action, String(detail || '')]
  );
}

function seedChartOfAccounts() {
  const existing = rowsFrom(db.exec('SELECT COUNT(*) AS c FROM accounts'))[0].c;
  if (Number(existing) > 0) return;

  const seed = [
    ['1000', 'Cash', 'asset', 'balance_sheet', null],
    ['1100', 'Accounts Receivable', 'asset', 'balance_sheet', null],
    ['1200', 'Inventory', 'asset', 'balance_sheet', null],
    ['2000', 'Accounts Payable', 'liability', 'balance_sheet', null],
    ['2100', 'Sales Tax Payable', 'liability', 'balance_sheet', null],
    ['2300', 'Deferred Revenue', 'liability', 'balance_sheet', null],
    ['3000', 'Owner Equity', 'equity', 'balance_sheet', null],
    ['3100', 'Owner Draws', 'equity', 'balance_sheet', null],
    ['4000', 'Sales / Service Revenue', 'income', 'schedule_c_1', null],
    ['4100', 'Other Income', 'income', 'schedule_c_6', null],
    ['5000', 'Cost of Goods Sold', 'cogs', 'schedule_c_4', null],
    ['6000', 'Advertising', 'expense', 'schedule_c_8', null],
    ['6100', 'Office Expense', 'expense', 'schedule_c_18', null],
    ['6200', 'Software & Subscriptions', 'expense', 'schedule_c_18', null],
    ['6300', 'Travel', 'expense', 'schedule_c_24a', null],
    ['6400', 'Meals', 'expense', 'schedule_c_24b', null],
    ['6500', 'Utilities', 'expense', 'schedule_c_25', null],
    ['6600', 'Professional Fees', 'expense', 'schedule_c_17', null],
    ['6700', 'Payroll Wages', 'expense', 'schedule_c_26', null],
    ['6800', 'Payroll Taxes', 'expense', 'schedule_c_23', null],
    ['6900', 'Other Expense', 'expense', 'schedule_c_27a', null],
  ];

  seed.forEach(([code, name, type, taxMap, parent]) => {
    db.run(
      `INSERT INTO accounts (code, name, account_type, tax_mapping, parent_id, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, datetime('now'), datetime('now'))`,
      [code, name, type, taxMap, parent]
    );
  });
}

function columnNames(table) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error('Invalid table name');
  return rowsFrom(db.exec(`PRAGMA table_info(${table})`)).map((c) => c.name);
}

function ensureColumn(table, column, ddlType) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(column)) throw new Error('Invalid column name');
  if (!columnNames(table).includes(column)) {
    db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddlType}`);
    return true;
  }
  return false;
}

function seedEntityProfile() {
  const rows = rowsFrom(db.exec('SELECT COUNT(*) AS c FROM entity_profile'));
  if (Number(rows[0].c) > 0) return;
  db.run(
    `INSERT INTO entity_profile
      (id, legal_name, dba_name, contact_name, phone, email, website, address_line1, address_line2,
       city, state, postal_code, country, ein, texas_taxpayer_number, entity_type, tax_year,
       has_employees, sells_taxable_items, default_sales_tax_rate, has_ein, setup_complete, notes, updated_at)
     VALUES (1, '', '', '', '', '', '', '', '', '', 'TX', '', 'US', '', '', 'smllc_disregarded', ?, 0, 0, ?, 0, 0, '', datetime('now'))`,
    [currentYear(), SALES_TAX.stateRate]
  );
}

function migrate() {
  db.run('PRAGMA foreign_keys = ON;');

  db.run(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      account_type TEXT NOT NULL,
      tax_mapping TEXT NOT NULL DEFAULT '',
      parent_id INTEGER,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS vendors (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      tin_on_file INTEGER NOT NULL DEFAULT 0,
      is_1099 INTEGER NOT NULL DEFAULT 1,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS journal_entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_date TEXT NOT NULL,
      memo TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'manual',
      source_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS journal_lines (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entry_id INTEGER NOT NULL,
      account_id INTEGER NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      debit REAL NOT NULL DEFAULT 0,
      credit REAL NOT NULL DEFAULT 0,
      FOREIGN KEY (entry_id) REFERENCES journal_entries(id),
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER,
      customer_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      issue_date TEXT NOT NULL,
      due_date TEXT,
      notes TEXT NOT NULL DEFAULT '',
      taxable INTEGER NOT NULL DEFAULT 0,
      sales_tax_rate REAL NOT NULL DEFAULT 0,
      sales_tax_amount REAL NOT NULL DEFAULT 0,
      subtotal REAL NOT NULL DEFAULT 0,
      total REAL NOT NULL DEFAULT 0,
      revenue_account_id INTEGER,
      journal_entry_id INTEGER,
      payment_journal_entry_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT,
      FOREIGN KEY (customer_id) REFERENCES customers(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      description TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      account_id INTEGER,
      vendor_id INTEGER,
      category TEXT NOT NULL DEFAULT 'General',
      notes TEXT NOT NULL DEFAULT '',
      journal_entry_id INTEGER,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT,
      FOREIGN KEY (account_id) REFERENCES accounts(id),
      FOREIGN KEY (vendor_id) REFERENCES vendors(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS entity_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      legal_name TEXT NOT NULL DEFAULT '',
      dba_name TEXT NOT NULL DEFAULT '',
      contact_name TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      website TEXT NOT NULL DEFAULT '',
      address_line1 TEXT NOT NULL DEFAULT '',
      address_line2 TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'TX',
      postal_code TEXT NOT NULL DEFAULT '',
      country TEXT NOT NULL DEFAULT 'US',
      ein TEXT NOT NULL DEFAULT '',
      texas_taxpayer_number TEXT NOT NULL DEFAULT '',
      entity_type TEXT NOT NULL DEFAULT 'smllc_disregarded',
      tax_year INTEGER NOT NULL,
      has_employees INTEGER NOT NULL DEFAULT 0,
      sells_taxable_items INTEGER NOT NULL DEFAULT 0,
      default_sales_tax_rate REAL NOT NULL DEFAULT 0.0625,
      has_ein INTEGER NOT NULL DEFAULT 0,
      setup_complete INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  ensureColumn('entity_profile', 'dba_name', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'contact_name', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'phone', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'email', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'website', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'address_line1', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'address_line2', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'city', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'state', "TEXT NOT NULL DEFAULT 'TX'");
  ensureColumn('entity_profile', 'postal_code', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'country', "TEXT NOT NULL DEFAULT 'US'");
  ensureColumn('entity_profile', 'ein', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'texas_taxpayer_number', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'setup_complete', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('entity_profile', 'logo_mime', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'logo_base64', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'payment_terms', "TEXT NOT NULL DEFAULT 'Net 30'");
  ensureColumn('entity_profile', 'payment_instructions', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('entity_profile', 'thank_you_message', "TEXT NOT NULL DEFAULT 'Thank you for your business.'");

  ensureColumn('customers', 'phone', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'website', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'billing_email', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'billing_address_line1', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'billing_address_line2', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'billing_city', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'billing_state', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'billing_postal_code', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'shipping_address_line1', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'shipping_address_line2', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'shipping_city', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'shipping_state', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'shipping_postal_code', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'account_number', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'payment_terms', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'credit_limit', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('customers', 'tax_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'tax_exempt', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('customers', 'industry', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'source', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'owner', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'external_crm_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'tags', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customers', 'normalized_name', "TEXT NOT NULL DEFAULT ''");

  ensureColumn('invoices', 'po_number', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('invoices', 'payment_terms', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('invoices', 'deal_id', 'INTEGER');
  ensureColumn('invoices', 'quote_id', 'INTEGER');
  ensureColumn('invoices', 'discount_amount', 'REAL NOT NULL DEFAULT 0');
  const addedTaxableSubtotal = ensureColumn('invoices', 'taxable_subtotal', 'REAL NOT NULL DEFAULT 0');
  const addedNontaxableSubtotal = ensureColumn('invoices', 'nontaxable_subtotal', 'REAL NOT NULL DEFAULT 0');
  ensureColumn('invoices', 'exemption_note', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('invoices', 'late_fee_terms', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('invoices', 'service_date', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('invoice_items', 'product_id', 'INTEGER');
  ensureColumn('invoice_items', 'taxable', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('expenses', 'customer_id', 'INTEGER');
  ensureColumn('expenses', 'deal_id', 'INTEGER');
  if (addedTaxableSubtotal) {
    db.run(`UPDATE invoices SET taxable_subtotal = CASE WHEN taxable = 1 THEN subtotal ELSE 0 END`);
  }
  if (addedNontaxableSubtotal) {
    db.run(`UPDATE invoices SET nontaxable_subtotal = CASE WHEN taxable = 1 THEN 0 ELSE subtotal END`);
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS invoice_documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'preview',
      file_name TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      byte_length INTEGER NOT NULL DEFAULT 0,
      journal_entry_id INTEGER,
      render_json TEXT NOT NULL DEFAULT '',
      generated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (invoice_id) REFERENCES invoices(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS customer_contacts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      name TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      is_primary INTEGER NOT NULL DEFAULT 0,
      is_billing INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT,
      FOREIGN KEY (customer_id) REFERENCES customers(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS customer_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      account_number TEXT NOT NULL DEFAULT '',
      account_type TEXT NOT NULL DEFAULT 'billing',
      payment_method TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT,
      FOREIGN KEY (customer_id) REFERENCES customers(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS work_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      account_id INTEGER,
      work_date TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      hours REAL,
      amount REAL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT,
      FOREIGN KEY (customer_id) REFERENCES customers(id),
      FOREIGN KEY (account_id) REFERENCES accounts(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS compliance_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tax_year INTEGER NOT NULL,
      item_key TEXT NOT NULL,
      title TEXT NOT NULL,
      authority TEXT NOT NULL,
      due_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      completed_at TEXT,
      UNIQUE(tax_year, item_key)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS linked_databases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_backup_at TEXT,
      db_url TEXT NOT NULL DEFAULT '',
      port INTEGER,
      connector TEXT NOT NULL DEFAULT ''
    );
  `);

  ensureColumn('linked_databases', 'db_url', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('linked_databases', 'port', 'INTEGER');
  ensureColumn('linked_databases', 'connector', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customer_contacts', 'source', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customer_contacts', 'owner', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customer_contacts', 'external_crm_id', "TEXT NOT NULL DEFAULT ''");

  if (crmApi) crmApi.migrateSchema();
  rowsFrom(db.exec('SELECT id, name FROM customers WHERE deleted_at IS NULL')).forEach((row) => {
    db.run(`UPDATE customers SET normalized_name = ? WHERE id = ? AND (normalized_name IS NULL OR normalized_name = '')`, [
      normalizeCustomerName(row.name),
      row.id,
    ]);
  });

  // Legacy tables may exist from earlier builds; leave them but unused.
  seedChartOfAccounts();
  seedEntityProfile();
  if (workApi) workApi.migrateSchema();
  [
    'CREATE INDEX IF NOT EXISTS idx_customers_normalized_name ON customers(normalized_name)',
    'CREATE INDEX IF NOT EXISTS idx_customers_deleted_at ON customers(deleted_at)',
    'CREATE INDEX IF NOT EXISTS idx_invoices_customer_id ON invoices(customer_id)',
    'CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status)',
    'CREATE INDEX IF NOT EXISTS idx_invoices_issue_date ON invoices(issue_date)',
    'CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date)',
    'CREATE INDEX IF NOT EXISTS idx_expenses_vendor_id ON expenses(vendor_id)',
    'CREATE INDEX IF NOT EXISTS idx_journal_entries_entry_date ON journal_entries(entry_date)',
    'CREATE INDEX IF NOT EXISTS idx_journal_lines_entry_id ON journal_lines(entry_id)',
    'CREATE INDEX IF NOT EXISTS idx_time_entries_customer_id ON time_entries(customer_id)',
    'CREATE INDEX IF NOT EXISTS idx_time_entries_work_date ON time_entries(work_date)',
    'CREATE INDEX IF NOT EXISTS idx_deals_customer_id ON deals(customer_id)',
    'CREATE INDEX IF NOT EXISTS idx_deals_stage ON deals(stage)',
  ].forEach((statement) => db.run(statement));
  flushPersist();
}

async function initDatabase(userDataPath) {
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', file),
  });
  // New schema (double-entry + tax accounting). Keep separate from legacy CRM DB file.
  dbPath = path.join(userDataPath, 'ledger-local.sqlite');
  fs.mkdirSync(userDataPath, { recursive: true });
  if (fs.existsSync(dbPath)) {
    db = new SQL.Database(fs.readFileSync(dbPath));
  } else {
    db = new SQL.Database();
  }
  migrate();
  return db;
}

function getDatabasePath() {
  return dbPath;
}

function sameFilePath(left, right) {
  return path.resolve(String(left || '')).toLowerCase() === path.resolve(String(right || '')).toLowerCase();
}

const LINKED_DATABASE_COLUMNS = 'id, name, path, db_url, port, connector, created_at, last_backup_at';

function linkedDatabaseRow(id) {
  return queryAll(
    `SELECT ${LINKED_DATABASE_COLUMNS} FROM linked_databases WHERE id = ?`,
    [Number(id)]
  )[0] || null;
}

function listLinkedDatabases() {
  assertDb();
  return queryAll(
    `SELECT ${LINKED_DATABASE_COLUMNS} FROM linked_databases ORDER BY name, id`
  );
}

function externalConnection({ url, port, connector } = {}) {
  const dbUrl = String(url ?? '').trim();
  if (!dbUrl) throw new Error('Enter a database URL');
  if (dbUrl.length > 2048) throw new Error('Database URL is too long');
  const portText = String(port ?? '').trim();
  if (!/^[0-9]+$/.test(portText)) throw new Error('Enter a port from 1 to 65535');
  const portNumber = Number(portText);
  if (portNumber < 1 || portNumber > 65535) throw new Error('Enter a port from 1 to 65535');
  const connectorName = String(connector ?? '').trim();
  if (!connectorName) throw new Error('Enter a connector');
  if (connectorName.length > 200) throw new Error('Connector name is too long');
  return { dbUrl, portNumber, connectorName };
}

function linkDatabase({ name, path: filePath, url, port, connector } = {}) {
  assertDb();
  const rawPath = String(filePath || '').trim();
  if (!rawPath) throw new Error('Choose a database file');
  const dest = path.resolve(rawPath);
  if (dest === path.parse(dest).root) throw new Error('Choose a database file');
  if (sameFilePath(dest, dbPath)) throw new Error('That file is the open books. Choose a different database.');
  if (fs.existsSync(dest) && fs.statSync(dest).isDirectory()) throw new Error('Choose a database file, not a folder.');
  const connection = externalConnection({ url, port, connector });
  const label = String(name || '').trim() || path.basename(dest);
  const existing = queryAll(`SELECT id FROM linked_databases WHERE lower(path) = lower(?)`, [dest]);
  if (existing.length) throw new Error('That database is already linked.');
  db.run(
    `INSERT INTO linked_databases (name, path, db_url, port, connector, created_at) VALUES (?, ?, ?, ?, ?, datetime('now'))`,
    [label, dest, connection.dbUrl, connection.portNumber, connection.connectorName]
  );
  const id = lastId();
  audit(
    'linked_database',
    id,
    'linked',
    `${dest} ${connection.connectorName} ${connection.dbUrl}:${connection.portNumber}`
  );
  persist();
  return linkedDatabaseRow(id);
}

function unlinkDatabase(id) {
  assertDb();
  const link = linkedDatabaseRow(id);
  if (!link) throw new Error('Linked database not found');
  db.run(`DELETE FROM linked_databases WHERE id = ?`, [link.id]);
  audit('linked_database', link.id, 'unlinked', link.path);
  persist();
  return { id: link.id, path: link.path };
}

function writeBooksCopy(dest) {
  assertDb();
  const buffer = Buffer.from(db.export());
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const tempPath = path.join(path.dirname(dest), `.${path.basename(dest)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tempPath, buffer);
  try {
    fs.copyFileSync(tempPath, dest);
  } finally {
    if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
  }
}

function backupLinkedDatabase(id) {
  assertDb();
  const link = linkedDatabaseRow(id);
  if (!link) throw new Error('Linked database not found');
  const dest = path.resolve(link.path);
  if (sameFilePath(dest, dbPath)) throw new Error('That file is the open books. Choose a different database.');
  const previous = link.last_backup_at || null;
  db.run(`UPDATE linked_databases SET last_backup_at = datetime('now') WHERE id = ?`, [link.id]);
  audit('linked_database', link.id, 'backed_up', dest);
  flushPersist();
  try {
    writeBooksCopy(dest);
  } catch (error) {
    db.run(`UPDATE linked_databases SET last_backup_at = ? WHERE id = ?`, [previous, link.id]);
    flushPersist();
    throw error;
  }
  return linkedDatabaseRow(link.id);
}

function backupAllLinkedDatabases() {
  const links = listLinkedDatabases();
  if (!links.length) throw new Error('Link a database before backing up.');
  return links.map((link) => backupLinkedDatabase(link.id));
}

function accountByCode(code) {
  return queryAll(`SELECT * FROM accounts WHERE code = ?`, [String(code)])[0] || null;
}

function listAccounts({ activeOnly = true } = {}) {
  assertDb();
  const sql = activeOnly
    ? `SELECT * FROM accounts WHERE is_active = 1 ORDER BY code`
    : `SELECT * FROM accounts ORDER BY code`;
  return rowsFrom(db.exec(sql));
}

function createAccount({ code, name, account_type, tax_mapping = '' }) {
  assertDb();
  if (!ACCOUNT_TYPES.has(account_type)) throw new Error(`Invalid account type: ${account_type}`);
  db.run(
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
  db.run(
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

  db.run(
    `INSERT INTO journal_entries (entry_date, memo, source_type, source_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))`,
    [entry_date || today(), String(memo || ''), source_type, source_id]
  );
  const entryId = lastId();
  normalized.forEach((line) => {
    db.run(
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
        db.run(
          `UPDATE customer_contacts SET name=?, title=?, email=?, phone=?, is_primary=?, is_billing=?, notes=?,
            source=?, owner=?, external_crm_id=?, deleted_at=NULL, updated_at=datetime('now')
           WHERE id=? AND customer_id=?`,
          [...fields, existingId, Number(customerId)]
        );
        keep.add(existingId);
      } else {
        db.run(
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
      db.run(`UPDATE customer_contacts SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [
        Number(row.id),
      ]);
    }
  });
}

function replaceCustomerAccounts(customerId, accounts) {
  db.run(`UPDATE customer_accounts SET deleted_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`, [
    Number(customerId),
  ]);
  (accounts || [])
    .filter((a) => String(a.label || '').trim() || String(a.account_number || '').trim())
    .forEach((a) => {
      db.run(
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
  const row = mapCustomerRow(
    queryAll(`SELECT * FROM customers WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0]
  );
  if (!row) return null;
  return {
    ...row,
    contacts: listCustomerContacts(id),
    accounts: listCustomerAccounts(id),
    relationship: crmApi ? crmApi.customerRelationship(id) : null,
  };
}

function createCustomer(payload) {
  assertDb();
  const fields = customerPayloadFields(payload);
  assertExternalCrmId(fields.external_crm_id);
  db.run(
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
  if (crmApi) {
    crmApi.createDeal({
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
  assertExternalCrmId(fields.external_crm_id, id);
  db.run(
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
  db.run(`UPDATE customers SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [
    Number(id),
  ]);
  db.run(`UPDATE customer_contacts SET deleted_at=datetime('now') WHERE customer_id=?`, [Number(id)]);
  db.run(`UPDATE customer_accounts SET deleted_at=datetime('now') WHERE customer_id=?`, [Number(id)]);
  db.run(`UPDATE deals SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`, [
    Number(id),
  ]);
  db.run(`UPDATE activities SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`, [
    Number(id),
  ]);
  db.run(`UPDATE quotes SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`, [
    Number(id),
  ]);
  db.run(
    `UPDATE engagements SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`,
    [Number(id)]
  );
  db.run(
    `UPDATE engagement_tasks SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`,
    [Number(id)]
  );
  db.run(
    `UPDATE time_entries SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL`,
    [Number(id)]
  );
  audit('customer', id, 'deleted');
  persist();
  return { ok: true };
}

function listVendors({ search = '' } = {}) {
  assertDb();
  const params = [];
  let sql = `SELECT * FROM vendors WHERE deleted_at IS NULL`;
  if (search) {
    const like = `%${String(search).toLowerCase()}%`;
    sql += ` AND (lower(name) LIKE ? OR lower(contact) LIKE ?)`;
    params.push(like, like);
  }
  sql += ` ORDER BY name COLLATE NOCASE`;
  return queryAll(sql, params).map((v) => ({
    ...v,
    tin_on_file: Number(v.tin_on_file) === 1,
    is_1099: Number(v.is_1099) === 1,
  }));
}

function getVendor(id) {
  assertDb();
  const v = queryAll(`SELECT * FROM vendors WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0];
  if (!v) return null;
  return { ...v, tin_on_file: Number(v.tin_on_file) === 1, is_1099: Number(v.is_1099) === 1 };
}

function createVendor(payload) {
  assertDb();
  db.run(
    `INSERT INTO vendors (name, contact, email, address, tin_on_file, is_1099, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    [
      String(payload.name || '').trim(),
      String(payload.contact || '').trim(),
      String(payload.email || '').trim(),
      String(payload.address || '').trim(),
      payload.tin_on_file ? 1 : 0,
      payload.is_1099 === false ? 0 : 1,
      String(payload.notes || '').trim(),
    ]
  );
  const id = lastId();
  audit('vendor', id, 'created');
  persist();
  return getVendor(id);
}

function updateVendor(id, payload) {
  assertDb();
  const existing = getVendor(id);
  if (!existing) throw new Error('Vendor not found');
  db.run(
    `UPDATE vendors SET name=?, contact=?, email=?, address=?, tin_on_file=?, is_1099=?, notes=?, updated_at=datetime('now') WHERE id=?`,
    [
      String(payload.name ?? existing.name).trim(),
      String(payload.contact ?? existing.contact).trim(),
      String(payload.email ?? existing.email).trim(),
      String(payload.address ?? existing.address).trim(),
      payload.tin_on_file ? 1 : 0,
      payload.is_1099 === false ? 0 : 1,
      String(payload.notes ?? existing.notes).trim(),
      Number(id),
    ]
  );
  audit('vendor', id, 'updated');
  persist();
  return getVendor(id);
}

function deleteVendor(id) {
  assertDb();
  db.run(`UPDATE vendors SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [Number(id)]);
  audit('vendor', id, 'deleted');
  persist();
  return { ok: true };
}

function vendorPayTotals(year) {
  const y = Number(year) || currentYear();
  return queryAll(`SELECT v.id, v.name, v.is_1099, v.tin_on_file,
              COALESCE(SUM(e.amount),0) AS paid
       FROM vendors v
       LEFT JOIN expenses e ON e.vendor_id = v.id AND e.deleted_at IS NULL
         AND substr(e.date,1,4) = ?
       WHERE v.deleted_at IS NULL
       GROUP BY v.id
       ORDER BY paid DESC, v.name COLLATE NOCASE`, [y]).map((row) => ({
    ...row,
    is_1099: Number(row.is_1099) === 1,
    tin_on_file: Number(row.tin_on_file) === 1,
    paid: money(row.paid),
    over1099Threshold: Number(row.is_1099) === 1 && money(row.paid) >= FORM_1099.necThreshold,
  }));
}

function formatInvoiceNumber(invoiceOrId, issueDate) {
  const id = invoiceOrId && typeof invoiceOrId === 'object' ? invoiceOrId.id : invoiceOrId;
  const date = invoiceOrId && typeof invoiceOrId === 'object' ? invoiceOrId.issue_date : issueDate;
  const year = /^\d{4}/.test(String(date || '')) ? String(date).slice(0, 4) : String(currentYear());
  return `INV-${year}-${String(Number(id) || 0).padStart(4, '0')}`;
}

function lineExtension(item) {
  return money(Number(item?.quantity) * Number(item?.unit_price));
}

function itemIsTaxable(item) {
  if (item == null) return true;
  if (item.taxable === false || item.taxable === 0 || item.taxable === '0') return false;
  return true;
}

function addDaysIso(iso, days) {
  const [y, m, d] = String(iso || '').split('-').map(Number);
  const date = new Date(y, (m || 1) - 1, d || 1);
  if (Number.isNaN(date.getTime())) return String(iso || today());
  date.setDate(date.getDate() + Number(days || 0));
  const yy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function dueDateFromTerms(issueDate, terms) {
  const issue = String(issueDate || today()).slice(0, 10);
  const text = String(terms || '').toLowerCase();
  if (/due on receipt|due upon receipt|upon receipt|\bcod\b/.test(text)) return issue;
  const net = text.match(/net\s*(\d+)/);
  if (net) return addDaysIso(issue, Number(net[1]));
  return addDaysIso(issue, 30);
}

function resolveDueDate(issueDate, dueDate, terms) {
  const explicit = String(dueDate || '').trim();
  if (explicit) return explicit.slice(0, 10);
  return dueDateFromTerms(issueDate, terms);
}

function summarizeInvoice(inv) {
  return {
    ...inv,
    taxable: Number(inv.taxable) === 1,
    discount_amount: money(inv.discount_amount || 0),
    taxable_subtotal: money(inv.taxable_subtotal || 0),
    nontaxable_subtotal: money(inv.nontaxable_subtotal || 0),
    po_number: inv.po_number || '',
    payment_terms: inv.payment_terms || '',
    exemption_note: inv.exemption_note || '',
    late_fee_terms: inv.late_fee_terms || '',
    service_date: inv.service_date || '',
    invoice_number: formatInvoiceNumber(inv),
  };
}

const INVOICE_DOC_PUBLIC =
  'id, invoice_id, kind, file_name, sha256, byte_length, journal_entry_id, generated_at';

function issuedInvoiceDocument(invoiceId) {
  return (
    queryAll(
      `SELECT ${INVOICE_DOC_PUBLIC} FROM invoice_documents
       WHERE invoice_id = ? AND kind = 'issued'
       ORDER BY id ASC LIMIT 1`,
      [Number(invoiceId)]
    )[0] || null
  );
}

function latestInvoiceDocument(invoiceId, kind) {
  const params = [Number(invoiceId)];
  let sql = `SELECT ${INVOICE_DOC_PUBLIC} FROM invoice_documents WHERE invoice_id = ?`;
  if (kind) {
    sql += ` AND kind = ?`;
    params.push(String(kind));
  }
  sql += ` ORDER BY id DESC LIMIT 1`;
  return queryAll(sql, params)[0] || null;
}

function getInvoice(id) {
  assertDb();
  const invoice = queryAll(`SELECT * FROM invoices WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0];
  if (!invoice) return null;
  invoice.items = queryAll(`SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id`, [Number(id)]).map((item) => ({
    ...item,
    taxable: Number(item.taxable) !== 0,
    line_total: lineExtension(item),
  }));
  Object.assign(invoice, summarizeInvoice(invoice));
  if (invoice.customer_id) invoice.customer = getCustomer(invoice.customer_id);
  invoice.issued_pdf = issuedInvoiceDocument(invoice.id);
  invoice.latest_pdf = invoice.issued_pdf || latestInvoiceDocument(invoice.id);
  if (invoice.deal_id) {
    invoice.deal =
      queryAll(`SELECT id, name, stage, accounting_status FROM deals WHERE id = ?`, [Number(invoice.deal_id)])[0] || null;
  } else {
    invoice.deal = null;
  }
  return invoice;
}

function listInvoices({ status = '', search = '' } = {}) {
  assertDb();
  const params = [];
  let sql = `SELECT * FROM invoices WHERE deleted_at IS NULL`;
  if (status) {
    sql += ` AND status = ?`;
    params.push(String(status));
  }
  if (search) {
    const raw = String(search).trim();
    const invMatch = raw.match(/^inv-\d{4}-(\d+)$/i);
    if (invMatch) {
      sql += ` AND id = ?`;
      params.push(Number(invMatch[1]));
    } else {
      const like = `%${raw.toLowerCase()}%`;
      sql += ` AND (lower(customer_name) LIKE ? OR lower(notes) LIKE ? OR lower(po_number) LIKE ?)`;
      params.push(like, like, like);
    }
  }
  sql += ` ORDER BY issue_date DESC, id DESC`;
  return queryAll(sql, params).map(summarizeInvoice);
}

function replaceInvoiceItems(invoiceId, items) {
  db.run(`DELETE FROM invoice_items WHERE invoice_id = ?`, [invoiceId]);
  (items || []).forEach((item) => {
    db.run(
      `INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, product_id, taxable)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        invoiceId,
        String(item.description || '').trim(),
        Number(item.quantity) || 0,
        Number(item.unit_price) || 0,
        item.product_id ? Number(item.product_id) : null,
        itemIsTaxable(item) ? 1 : 0,
      ]
    );
  });
}

function computeInvoiceTotals(items, taxable, rate, discountAmount) {
  const rows = items || [];
  const subtotal = money(rows.reduce((sum, item) => sum + lineExtension(item), 0));
  let discount = money(discountAmount);
  if (discount < 0) throw new Error('Discount cannot be negative');
  if (discount > subtotal) throw new Error('Discount cannot exceed the subtotal');
  const net = money(subtotal - discount);
  const taxableGross = taxable
    ? money(rows.reduce((sum, item) => sum + (itemIsTaxable(item) ? lineExtension(item) : 0), 0))
    : 0;
  const share = subtotal > 0 ? taxableGross / subtotal : 0;
  const taxable_subtotal = money(taxableGross - discount * share);
  const nontaxable_subtotal = money(net - taxable_subtotal);
  let sales_tax_rate = 0;
  if (taxable) {
    sales_tax_rate = Math.round((Number(rate) || 0) * 10000) / 10000;
    if (sales_tax_rate < 0 || sales_tax_rate > SALES_TAX.combinedMax + 0.0000001) {
      throw new Error(`Sales tax rate must be between 0 and ${SALES_TAX.combinedMax}`);
    }
  }
  const sales_tax_amount = taxable ? money(taxable_subtotal * sales_tax_rate) : 0;
  return {
    subtotal,
    discount_amount: discount,
    taxable_subtotal,
    nontaxable_subtotal,
    sales_tax_rate,
    sales_tax_amount,
    total: money(net + sales_tax_amount),
  };
}

function getIssuedInvoiceModel(invoiceId) {
  assertDb();
  const row = queryAll(`SELECT render_json FROM invoice_documents
       WHERE invoice_id = ? AND kind = 'issued'
       ORDER BY id ASC LIMIT 1`, [Number(invoiceId)])[0];
  if (!row || !row.render_json) return null;
  try {
    return JSON.parse(row.render_json);
  } catch (_) {
    return null;
  }
}

function recordInvoicePdf(invoiceId, { kind, fileName, sha256, byteLength, journalEntryId, renderModel }) {
  assertDb();
  const docKind = kind === 'issued' ? 'issued' : 'preview';
  if (docKind === 'issued') {
    const existing = issuedInvoiceDocument(invoiceId);
    if (existing) return existing;
  } else {
    const latest = latestInvoiceDocument(invoiceId, 'preview');
    if (latest && latest.sha256 === sha256) return latest;
  }
  const json = docKind === 'issued' && renderModel ? JSON.stringify(renderModel) : '';
  db.run(
    `INSERT INTO invoice_documents
      (invoice_id, kind, file_name, sha256, byte_length, journal_entry_id, render_json, generated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`,
    [
      Number(invoiceId),
      docKind,
      String(fileName || 'invoice.pdf'),
      String(sha256 || ''),
      Number(byteLength) || 0,
      journalEntryId == null ? null : Number(journalEntryId),
      json,
    ]
  );
  audit(
    'invoice',
    invoiceId,
    docKind === 'issued' ? 'pdf_issued' : 'pdf_preview',
    `${fileName || ''} ${sha256 || ''}`
  );
  persist();
  return docKind === 'issued' ? issuedInvoiceDocument(invoiceId) : latestInvoiceDocument(invoiceId, 'preview');
}

function postInvoiceJournal(invoice) {
  const revenue =
    invoice.revenue_account_id ||
    accountByCode('4000')?.id;
  const ar = accountByCode('1100')?.id;
  const taxPayable = accountByCode('2100')?.id;
  if (!revenue || !ar) throw new Error('Required AR/Revenue accounts missing');

  const label = invoice.invoice_number || formatInvoiceNumber(invoice);
  const netRevenue = money(Number(invoice.subtotal) - Number(invoice.discount_amount || 0));
  const lines = [{ account_id: ar, description: label, debit: invoice.total, credit: 0 }];
  const items = invoice.items || [];
  const gross = money(items.reduce((sum, item) => sum + lineExtension(item), 0));
  const buckets = new Map();
  if (gross > 0 && items.length) {
    items.forEach((item) => {
      const amount = lineExtension(item);
      if (!amount) return;
      let accountId = revenue;
      if (item.product_id) {
        const product = queryAll(`SELECT income_account_id FROM products WHERE id = ? AND deleted_at IS NULL`, [Number(item.product_id)])[0];
        if (product?.income_account_id) accountId = product.income_account_id;
      }
      buckets.set(accountId, money((buckets.get(accountId) || 0) + netRevenue * (amount / gross)));
    });
  }
  if (!buckets.size) buckets.set(revenue, netRevenue);
  const entries = [...buckets.entries()];
  let allocated = 0;
  entries.forEach(([accountId, amount], index) => {
    const credit = index === entries.length - 1 ? money(netRevenue - allocated) : money(amount);
    allocated = money(allocated + credit);
    if (!credit) return;
    lines.push({
      account_id: accountId,
      description: `${label} revenue`,
      debit: 0,
      credit,
    });
  });
  if (invoice.sales_tax_amount > 0) {
    if (!taxPayable) throw new Error('Sales Tax Payable account missing');
    lines.push({
      account_id: taxPayable,
      description: `${label} Texas sales and use tax`,
      debit: 0,
      credit: invoice.sales_tax_amount,
    });
  }
  return createJournalEntry({
    entry_date: invoice.issue_date,
    memo: `${label} ${invoice.customer_name}`,
    source_type: 'invoice',
    source_id: invoice.id,
    lines,
  });
}

function postInvoicePayment(invoice) {
  const ar = accountByCode('1100')?.id;
  const cash = accountByCode('1000')?.id;
  if (!ar || !cash) throw new Error('Required Cash/AR accounts missing');
  return createJournalEntry({
    entry_date: today(),
    memo: `Payment ${invoice.invoice_number || formatInvoiceNumber(invoice)}`,
    source_type: 'invoice_payment',
    source_id: invoice.id,
    lines: [
      {
        account_id: cash,
        description: `Payment ${invoice.invoice_number || formatInvoiceNumber(invoice)}`,
        debit: invoice.total,
        credit: 0,
      },
      {
        account_id: ar,
        description: `Payment ${invoice.invoice_number || formatInvoiceNumber(invoice)}`,
        debit: 0,
        credit: invoice.total,
      },
    ],
  });
}

function postIssuedInvoice(invoice, status) {
  if (!invoice || invoice.journal_entry_id) return getInvoice(invoice?.id);
  if (status !== 'sent' && status !== 'paid') return invoice;
  if (Number(invoice.suppress_journal) === 1) return invoice;
  if (Number(invoice.defer_on_post) === 1 && workApi) {
    workApi.postDeferredInvoice(invoice);
    return getInvoice(invoice.id);
  }
  const entry = postInvoiceJournal(invoice);
  db.run(`UPDATE invoices SET journal_entry_id=? WHERE id=?`, [entry.id, invoice.id]);
  return getInvoice(invoice.id);
}

function createInvoice(payload) {
  assertDb();
  const status = String(payload.status || 'draft').toLowerCase();
  if (!INVOICE_STATUSES.has(status)) throw new Error(`Invalid status: ${status}`);
  let customer_name = String(payload.customer_name || '').trim();
  let customer_id = payload.customer_id ? Number(payload.customer_id) : null;
  let customer = null;
  if (customer_id) {
    customer = getCustomer(customer_id);
    if (!customer) throw new Error('Customer not found');
    customer_name = customer.name;
  }
  if (!customer_name) throw new Error('Customer is required');

  const profile = getEntityProfile();
  let items = payload.items || [];
  const taxable = customer?.tax_exempt ? false : !!payload.taxable;
  if (customer?.tax_exempt) items = items.map((item) => ({ ...item, taxable: false }));
  const rate = taxable
    ? Number(payload.sales_tax_rate != null ? payload.sales_tax_rate : profile.default_sales_tax_rate)
    : 0;
  const totals = computeInvoiceTotals(items, taxable, rate, payload.discount_amount);
  const revenue = accountByCode('4000');
  const payment_terms =
    String(payload.payment_terms || customer?.payment_terms || profile.payment_terms || 'Net 30').trim() ||
    'Net 30';
  const po_number = String(payload.po_number || '').trim();
  const issue_date = payload.issue_date || today();
  const due_date = resolveDueDate(issue_date, payload.due_date, payment_terms);
  const service_date = String(payload.service_date || '').trim();
  const exemption_note = String(payload.exemption_note || '').trim();
  const late_fee_terms = String(payload.late_fee_terms || '').trim();

  db.run(
    `INSERT INTO invoices
      (customer_id, customer_name, status, issue_date, due_date, service_date, notes, taxable, sales_tax_rate,
       sales_tax_amount, subtotal, discount_amount, taxable_subtotal, nontaxable_subtotal, total,
       revenue_account_id, po_number, payment_terms, exemption_note, late_fee_terms, deal_id, quote_id,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    [
      customer_id,
      customer_name,
      status,
      issue_date,
      due_date,
      service_date,
      String(payload.notes || '').trim(),
      taxable ? 1 : 0,
      totals.sales_tax_rate,
      totals.sales_tax_amount,
      totals.subtotal,
      totals.discount_amount,
      totals.taxable_subtotal,
      totals.nontaxable_subtotal,
      totals.total,
      revenue?.id || null,
      po_number,
      payment_terms,
      exemption_note,
      late_fee_terms,
      payload.deal_id ? Number(payload.deal_id) : null,
      payload.quote_id ? Number(payload.quote_id) : null,
    ]
  );
  const id = lastId();
  replaceInvoiceItems(id, items);
  let invoice = getInvoice(id);

  if (status === 'sent' || status === 'paid') postIssuedInvoice(invoice, status);
  if (status === 'paid') {
    invoice = getInvoice(id);
    if (!invoice.payment_journal_entry_id && !Number(invoice.suppress_journal)) {
      const pay = postInvoicePayment(invoice);
      db.run(`UPDATE invoices SET payment_journal_entry_id=? WHERE id=?`, [pay.id, id]);
    }
  }

  audit('invoice', id, 'created', status);
  const saved = getInvoice(id);
  if (crmApi) crmApi.onInvoiceSaved(saved, null);
  else persist();
  if (saved.status === 'sent' || saved.status === 'paid') flushPersist();
  return getInvoice(id);
}

function invoiceContentSame(existing, payload) {
  if (!payload || payload.items == null) return true;
  const customerId = payload.customer_id != null ? Number(payload.customer_id) || null : existing.customer_id;
  if (Number(customerId || 0) !== Number(existing.customer_id || 0)) return false;
  if (payload.issue_date && payload.issue_date !== existing.issue_date) return false;
  if (payload.due_date !== undefined && (payload.due_date || null) !== (existing.due_date || null)) return false;
  if (payload.notes != null && String(payload.notes).trim() !== String(existing.notes || '').trim()) return false;
  if (payload.po_number != null && String(payload.po_number).trim() !== String(existing.po_number || '').trim()) return false;
  if (payload.payment_terms != null && String(payload.payment_terms).trim() !== String(existing.payment_terms || '').trim()) {
    return false;
  }
  if (payload.taxable != null && !!payload.taxable !== !!existing.taxable) return false;
  const next = payload.items || [];
  const prev = existing.items || [];
  if (next.length !== prev.length) return false;
  return next.every((item, index) => {
    const was = prev[index];
    return (
      String(item.description || '').trim() === String(was.description || '').trim() &&
      money(item.quantity) === money(was.quantity) &&
      money(item.unit_price) === money(was.unit_price)
    );
  });
}

function updateInvoice(id, payload) {
  assertDb();
  const existing = getInvoice(id);
  if (!existing) throw new Error('Invoice not found');
  const nextStatus = String(payload.status || existing.status).toLowerCase();
  if (existing.journal_entry_id) {
    if (
      existing.status === 'sent' &&
      nextStatus === 'paid' &&
      !existing.payment_journal_entry_id &&
      invoiceContentSame(existing, payload)
    ) {
      const pay = postInvoicePayment(existing);
      db.run(
        `UPDATE invoices SET status='paid', payment_journal_entry_id=?, updated_at=datetime('now') WHERE id=?`,
        [pay.id, Number(id)]
      );
      audit('invoice', id, 'updated', 'paid');
      const saved = getInvoice(id);
      if (crmApi) crmApi.onInvoiceSaved(saved, existing.status);
      else persist();
      flushPersist();
      return getInvoice(id);
    }
    throw new Error('Posted invoices cannot be edited. A sent invoice can be marked paid without changing its lines.');
  }
  const status = nextStatus;
  if (!INVOICE_STATUSES.has(status)) throw new Error(`Invalid status: ${status}`);

  let customer_name = String(payload.customer_name ?? existing.customer_name).trim();
  let customer_id =
    payload.customer_id != null ? Number(payload.customer_id) || null : existing.customer_id;
  let customer = null;
  if (customer_id) {
    customer = getCustomer(customer_id);
    if (!customer) throw new Error('Customer not found');
    customer_name = customer.name;
  }

  const profile = getEntityProfile();
  let items = payload.items || existing.items;
  const taxable = customer?.tax_exempt ? false : payload.taxable != null ? !!payload.taxable : existing.taxable;
  if (customer?.tax_exempt) items = items.map((item) => ({ ...item, taxable: false }));
  const rate = taxable
    ? Number(
        payload.sales_tax_rate != null ? payload.sales_tax_rate : existing.sales_tax_rate || profile.default_sales_tax_rate
      )
    : 0;
  const totals = computeInvoiceTotals(
    items,
    taxable,
    rate,
    payload.discount_amount != null ? payload.discount_amount : existing.discount_amount
  );
  const payment_terms =
    String(
      payload.payment_terms ??
        existing.payment_terms ??
        customer?.payment_terms ??
        profile.payment_terms ??
        'Net 30'
    ).trim() || 'Net 30';
  const po_number = String(payload.po_number ?? existing.po_number ?? '').trim();
  const issue_date = payload.issue_date || existing.issue_date;
  const due_date = resolveDueDate(
    issue_date,
    payload.due_date != null ? payload.due_date : existing.due_date,
    payment_terms
  );
  const service_date = String(
    payload.service_date != null ? payload.service_date : existing.service_date || ''
  ).trim();
  const exemption_note = String(
    payload.exemption_note != null ? payload.exemption_note : existing.exemption_note || ''
  ).trim();
  const late_fee_terms = String(
    payload.late_fee_terms != null ? payload.late_fee_terms : existing.late_fee_terms || ''
  ).trim();

  db.run(
    `UPDATE invoices SET customer_id=?, customer_name=?, status=?, issue_date=?, due_date=?, service_date=?, notes=?,
      taxable=?, sales_tax_rate=?, sales_tax_amount=?, subtotal=?, discount_amount=?, taxable_subtotal=?,
      nontaxable_subtotal=?, total=?, po_number=?, payment_terms=?, exemption_note=?, late_fee_terms=?,
      updated_at=datetime('now')
     WHERE id=?`,
    [
      customer_id,
      customer_name,
      status,
      issue_date,
      due_date,
      service_date,
      String(payload.notes ?? existing.notes).trim(),
      taxable ? 1 : 0,
      totals.sales_tax_rate,
      totals.sales_tax_amount,
      totals.subtotal,
      totals.discount_amount,
      totals.taxable_subtotal,
      totals.nontaxable_subtotal,
      totals.total,
      po_number,
      payment_terms,
      exemption_note,
      late_fee_terms,
      Number(id),
    ]
  );
  replaceInvoiceItems(Number(id), items);
  let invoice = getInvoice(id);

  if ((status === 'sent' || status === 'paid') && !invoice.journal_entry_id) postIssuedInvoice(invoice, status);
  if (status === 'paid') {
    invoice = getInvoice(id);
    if (!invoice.payment_journal_entry_id && !Number(invoice.suppress_journal)) {
      const pay = postInvoicePayment(invoice);
      db.run(`UPDATE invoices SET payment_journal_entry_id=? WHERE id=?`, [pay.id, id]);
    }
  }

  audit('invoice', id, 'updated', status);
  const savedInvoice = getInvoice(id);
  if (crmApi) crmApi.onInvoiceSaved(savedInvoice, existing.status);
  else persist();
  if (savedInvoice.status === 'sent' || savedInvoice.status === 'paid') flushPersist();
  return getInvoice(id);
}

function deleteInvoice(id) {
  assertDb();
  db.run(`UPDATE invoices SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [
    Number(id),
  ]);
  audit('invoice', id, 'deleted');
  persist();
  return { ok: true };
}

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
  if (engagement_id && workApi) workApi.assertEngagement(engagement_id, payload.customer_id !== undefined ? Number(payload.customer_id) || null : existing.customer_id);
  return { engagement_id, pass_through, markup_percent };
}

function createExpense(payload) {
  assertDb();
  const amount = money(payload.amount);
  if (!(amount > 0)) throw new Error('Amount must be positive');
  const account_id = payload.account_id ? Number(payload.account_id) : accountByCode('6900')?.id;
  const links = expenseLinks(payload);
  const work = workExpenseFields(payload);
  db.run(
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
  db.run(`UPDATE expenses SET journal_entry_id=? WHERE id=?`, [entry.id, id]);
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
  db.run(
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
  db.run(`UPDATE expenses SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [
    Number(id),
  ]);
  audit('expense', id, 'deleted');
  persist();
  return { ok: true };
}

function getEntityProfile() {
  assertDb();
  const row = rowsFrom(db.exec('SELECT * FROM entity_profile WHERE id = 1'))[0];
  const ein = String(row.ein || '').trim();
  return {
    ...row,
    dba_name: row.dba_name || '',
    contact_name: row.contact_name || '',
    phone: row.phone || '',
    email: row.email || '',
    website: row.website || '',
    address_line1: row.address_line1 || '',
    address_line2: row.address_line2 || '',
    city: row.city || '',
    state: row.state || 'TX',
    postal_code: row.postal_code || '',
    country: row.country || 'US',
    ein,
    texas_taxpayer_number: row.texas_taxpayer_number || '',
    logo_mime: row.logo_mime || '',
    logo_base64: row.logo_base64 || '',
    has_logo: !!(row.logo_base64 && row.logo_mime),
    payment_terms: row.payment_terms || 'Net 30',
    payment_instructions: row.payment_instructions || '',
    thank_you_message: row.thank_you_message || 'Thank you for your business.',
    has_employees: Number(row.has_employees) === 1,
    sells_taxable_items: Number(row.sells_taxable_items) === 1,
    has_ein: Number(row.has_ein) === 1 || !!ein,
    setup_complete: Number(row.setup_complete) === 1,
    default_sales_tax_rate: Number(row.default_sales_tax_rate),
    entity_type_meta: ENTITY_TYPES[row.entity_type] || ENTITY_TYPES.smllc_disregarded,
  };
}

function companyProfileComplete(profile = getEntityProfile()) {
  return !!(
    String(profile.legal_name || '').trim() &&
    String(profile.address_line1 || '').trim() &&
    String(profile.city || '').trim() &&
    String(profile.state || '').trim() &&
    Number(profile.setup_complete) === 1
  );
}

function getCompanyProfile() {
  const profile = getEntityProfile();
  return {
    ...profile,
    needs_setup: !companyProfileComplete(profile),
    display_name: String(profile.dba_name || '').trim() || String(profile.legal_name || '').trim() || 'Versa',
  };
}

function updateCompanyProfile(payload = {}) {
  assertDb();
  const existing = getEntityProfile();
  const entity_type = String(payload.entity_type || existing.entity_type);
  if (!ENTITY_TYPES[entity_type]) throw new Error(`Invalid entity type: ${entity_type}`);
  const tax_year = Number(payload.tax_year || existing.tax_year || currentYear());
  const rate = Number(
    payload.default_sales_tax_rate != null ? payload.default_sales_tax_rate : existing.default_sales_tax_rate
  );
  if (rate < 0 || rate > SALES_TAX.combinedMax + 0.0001) {
    throw new Error(`Sales tax rate must be between 0 and ${SALES_TAX.combinedMax}`);
  }

  const legal_name = String(payload.legal_name ?? existing.legal_name).trim();
  const address_line1 = String(payload.address_line1 ?? existing.address_line1).trim();
  const city = String(payload.city ?? existing.city).trim();
  const state = String(payload.state ?? existing.state ?? 'TX').trim().toUpperCase();
  const ein = String(payload.ein ?? existing.ein).trim();
  const markComplete =
    payload.setup_complete === false || payload.setup_complete === 0
      ? 0
      : legal_name && address_line1 && city && state
        ? 1
        : Number(existing.setup_complete) === 1
          ? 1
          : 0;

  if (payload.require_complete && !(legal_name && address_line1 && city && state)) {
    throw new Error('Company name, street address, city, and state are required.');
  }

  db.run(
    `UPDATE entity_profile SET
      legal_name=?, dba_name=?, contact_name=?, phone=?, email=?, website=?,
      address_line1=?, address_line2=?, city=?, state=?, postal_code=?, country=?,
      ein=?, texas_taxpayer_number=?, entity_type=?, tax_year=?,
      has_employees=?, sells_taxable_items=?, default_sales_tax_rate=?, has_ein=?,
      payment_terms=?, payment_instructions=?, thank_you_message=?,
      setup_complete=?, notes=?, updated_at=datetime('now')
     WHERE id=1`,
    [
      legal_name,
      String(payload.dba_name ?? existing.dba_name).trim(),
      String(payload.contact_name ?? existing.contact_name).trim(),
      String(payload.phone ?? existing.phone).trim(),
      String(payload.email ?? existing.email).trim(),
      String(payload.website ?? existing.website).trim(),
      address_line1,
      String(payload.address_line2 ?? existing.address_line2).trim(),
      city,
      state,
      String(payload.postal_code ?? existing.postal_code).trim(),
      String(payload.country ?? existing.country ?? 'US').trim(),
      ein,
      String(payload.texas_taxpayer_number ?? existing.texas_taxpayer_number).trim(),
      entity_type,
      tax_year,
      payload.has_employees ? 1 : 0,
      payload.sells_taxable_items ? 1 : 0,
      rate,
      (ein || payload.has_ein) ? 1 : 0,
      String(payload.payment_terms ?? existing.payment_terms ?? 'Net 30').trim() || 'Net 30',
      String(payload.payment_instructions ?? existing.payment_instructions).trim(),
      String(payload.thank_you_message ?? existing.thank_you_message ?? 'Thank you for your business.').trim(),
      markComplete,
      String(payload.notes ?? existing.notes).trim(),
    ]
  );
  syncComplianceCalendar(tax_year);
  audit('entity_profile', 1, 'company_profile_updated', legal_name);
  persist();
  return getCompanyProfile();
}

const LOGO_MAX_BYTES = 750 * 1024;
const LOGO_MIME_OK = new Set(['image/png', 'image/jpeg', 'image/jpg']);

function setCompanyLogo({ mimeType, base64 } = {}) {
  assertDb();
  const mime = String(mimeType || '').toLowerCase().trim();
  const data = String(base64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!LOGO_MIME_OK.has(mime)) throw new Error('Logo must be PNG or JPEG (used on invoice PDFs).');
  if (!data) throw new Error('Logo file is empty.');
  const approxBytes = Math.floor((data.length * 3) / 4);
  if (approxBytes > LOGO_MAX_BYTES) throw new Error('Logo must be under 750 KB.');
  db.run(
    `UPDATE entity_profile SET logo_mime=?, logo_base64=?, updated_at=datetime('now') WHERE id=1`,
    [mime === 'image/jpg' ? 'image/jpeg' : mime, data]
  );
  audit('entity_profile', 1, 'logo_updated');
  persist();
  return getCompanyProfile();
}

function clearCompanyLogo() {
  assertDb();
  db.run(`UPDATE entity_profile SET logo_mime='', logo_base64='', updated_at=datetime('now') WHERE id=1`);
  audit('entity_profile', 1, 'logo_cleared');
  persist();
  return getCompanyProfile();
}

function updateEntityProfile(payload = {}) {
  // Compatibility wrapper used by Compliance tab — also updates company identity fields when provided.
  updateCompanyProfile(payload);
  return getTaxAccounting(Number(payload.tax_year) || currentYear());
}

function booksRevenueExpenses(year) {
  const pl = profitAndLoss({ year });
  return {
    year: pl.year,
    revenue: pl.totalIncome,
    cogs: pl.totalCogs,
    expenses: pl.totalExpenses,
    netProfit: pl.netIncome,
  };
}

function estimateSelfEmployment(netProfit) {
  const net = Number(netProfit) || 0;
  if (net <= 0) {
    return { applicable: true, total: 0, netEarnings: 0, halfDeduction: 0, notes: 'No SE tax on zero/negative profit.' };
  }
  const netEarnings = money(net * SELF_EMPLOYMENT.netEarningsFactor);
  const ss = money(Math.min(netEarnings, SELF_EMPLOYMENT.socialSecurityWageBase2026) * SELF_EMPLOYMENT.socialSecurityRate);
  const medicare = money(netEarnings * SELF_EMPLOYMENT.medicareRate);
  const total = money(ss + medicare);
  return {
    applicable: true,
    netProfit: net,
    netEarnings,
    socialSecurity: ss,
    medicare,
    total,
    halfDeduction: money(total / 2),
    notes: 'Schedule SE style estimate: profit × 92.35%, then 12.4% SS to wage base + 2.9% Medicare.',
  };
}

function franchiseCalculator(revenue, cogs = 0, compensation = 0) {
  const totalRevenue = money(revenue);
  const underThreshold = totalRevenue < FRANCHISE.noTaxDueThreshold;
  const seventy = money(totalRevenue * 0.7);
  const minusCogs = money(Math.max(0, totalRevenue - money(cogs)));
  const cappedComp = Math.min(money(compensation), FRANCHISE.compensationDeductionLimit);
  const minusComp = money(Math.max(0, totalRevenue - cappedComp));
  const taxableMargin = money(Math.min(seventy, minusCogs, minusComp));
  const ezEligible = totalRevenue <= FRANCHISE.ezRevenueCap;
  return {
    threshold: FRANCHISE.noTaxDueThreshold,
    totalRevenue,
    underThreshold,
    status: underThreshold
      ? 'Under no-tax-due threshold — PIR/OIR still required; no franchise tax owed on this measure.'
      : 'At/above threshold — franchise tax may be due.',
    longForm: {
      seventyPercent: seventy,
      revenueMinusCogs: minusCogs,
      revenueMinusCompensation: minusComp,
      taxableMargin,
      taxAtStandard: money(taxableMargin * FRANCHISE.standardRate),
      taxAtRetail: money(taxableMargin * FRANCHISE.retailWholesaleRate),
    },
    ez: {
      eligible: ezEligible,
      tax: underThreshold || !ezEligible ? null : money(totalRevenue * FRANCHISE.ezRate),
      rate: FRANCHISE.ezRate,
    },
    notes:
      'Illustrative only from books revenue/COGS/compensation. Comptroller total revenue and apportionment may differ. EZ disallows margin deductions/credits.',
  };
}

function buildComplianceDefs(profile, year, books) {
  const entity = ENTITY_TYPES[profile.entity_type] || ENTITY_TYPES.smllc_disregarded;
  const defs = [
    {
      item_key: 'federal_return',
      title: `Federal income mapping (${entity.taxMapping})`,
      authority: 'Federal',
      due_date: profile.entity_type === 'smllc_disregarded' || profile.entity_type === 'c_corp' ? `${year}-04-15` : `${year}-03-15`,
      notes: 'Prepare tax-ready books for CPA/tax software. This app does not e-file returns.',
    },
    {
      item_key: 'tx_pir',
      title: 'Texas Public/Ownership Information Report',
      authority: 'Texas Comptroller',
      due_date: `${year + 1}-05-15`,
      notes: 'Required even under the franchise no-tax-due threshold. Due May 15.',
    },
    {
      item_key: 'tx_franchise',
      title: books.revenue >= FRANCHISE.noTaxDueThreshold ? 'Texas franchise tax report' : 'Texas franchise threshold check / report',
      authority: 'Texas Comptroller',
      due_date: `${year + 1}-05-15`,
      notes: `No-tax-due threshold $${FRANCHISE.noTaxDueThreshold.toLocaleString()}.`,
    },
    {
      item_key: 'tx_bpp',
      title: 'Business personal property rendition',
      authority: 'Local appraisal district',
      due_date: `${year}-04-15`,
      notes: `$${BPP.exemptionPerLocation2026.toLocaleString()} exemption per location (2026).`,
    },
  ];

  if (entity.ownerVsEmployee === 'owner_draws' || entity.ownerVsEmployee === 'salary_and_distributions') {
    ESTIMATED.dueMonthDays.forEach((md, i) => {
      const dueYear = md.startsWith('01-') ? year + 1 : year;
      defs.push({
        item_key: `est_${i + 1}`,
        title: `Federal estimated tax #${i + 1}`,
        authority: 'Federal',
        due_date: `${dueYear}-${md}`,
        notes: `Form 1040-ES style reminder if expected tax ≥ $${ESTIMATED.oweThreshold}.`,
      });
    });
  }

  if (profile.sells_taxable_items) {
    defs.push({
      item_key: 'tx_sales_tax',
      title: 'Texas sales & use tax returns',
      authority: 'Texas Comptroller',
      due_date: `${year}-01-20`,
      notes: `State 6.25%; combined max 8.25%. Nexus alert at $${SALES_TAX.remoteNexusRevenue.toLocaleString()}. File even for zero periods.`,
    });
  }

  if (profile.has_employees) {
    ['04-30', '07-31', '10-31', '01-31'].forEach((md, i) => {
      const dueYear = md.startsWith('01-') ? year + 1 : year;
      defs.push({
        item_key: `941_q${i + 1}`,
        title: `Form 941 support Q${i + 1}`,
        authority: 'Federal',
        due_date: `${dueYear}-${md}`,
        notes: 'Payroll data export support — not a full payroll engine.',
      });
      defs.push({
        item_key: `twc_q${i + 1}`,
        title: `Texas UI / TWC Q${i + 1}`,
        authority: 'Texas Workforce Commission',
        due_date: `${dueYear}-${md}`,
        notes: `Wage base $${UNEMPLOYMENT.wageBase.toLocaleString()}; new-employer rate often 2.70%.`,
      });
    });
    defs.push({
      item_key: '940',
      title: 'Form 940 (FUTA) support',
      authority: 'Federal',
      due_date: `${year + 1}-01-31`,
      notes: 'Annual FUTA support from payroll wages.',
    });
  }

  return defs;
}

function syncComplianceCalendar(taxYear) {
  assertDb();
  const year = Number(taxYear) || currentYear();
  const profile = getEntityProfile();
  const books = booksRevenueExpenses(year);
  const defs = buildComplianceDefs(profile, year, books);
  const existing = queryAll(`SELECT * FROM compliance_items WHERE tax_year = ?`, [year]);
  const byKey = new Map(existing.map((r) => [r.item_key, r]));
  defs.forEach((def) => {
    const prior = byKey.get(def.item_key);
    if (prior) {
      db.run(
        `UPDATE compliance_items SET title=?, authority=?, due_date=?, notes=? WHERE id=?`,
        [def.title, def.authority, def.due_date, def.notes, prior.id]
      );
      byKey.delete(def.item_key);
    } else {
      db.run(
        `INSERT INTO compliance_items (tax_year, item_key, title, authority, due_date, notes, status)
         VALUES (?, ?, ?, ?, ?, ?, 'open')`,
        [year, def.item_key, def.title, def.authority, def.due_date, def.notes]
      );
    }
  });
  byKey.forEach((row) => {
    if (row.status !== 'done') db.run(`DELETE FROM compliance_items WHERE id = ?`, [row.id]);
  });
  persist();
  return listComplianceItems(year);
}

function listComplianceItems(taxYear) {
  assertDb();
  const year = Number(taxYear) || currentYear();
  return queryAll(`SELECT * FROM compliance_items WHERE tax_year = ? ORDER BY due_date, id`, [year]);
}

function updateComplianceItem(id, status) {
  assertDb();
  const value = String(status || 'open').toLowerCase();
  if (!['open', 'done', 'na'].includes(value)) throw new Error('Invalid status');
  db.run(
    `UPDATE compliance_items SET status=?, completed_at=CASE WHEN ?='done' THEN datetime('now') ELSE NULL END WHERE id=?`,
    [value, value, Number(id)]
  );
  persist();
  return queryAll(`SELECT * FROM compliance_items WHERE id = ?`, [Number(id)])[0];
}

function salesTaxSummary(year) {
  const y = Number(year) || currentYear();
  const rows = queryAll(`SELECT COALESCE(SUM(taxable_subtotal),0) AS taxable_sales,
              COALESCE(SUM(sales_tax_amount),0) AS tax_collected,
              COUNT(*) AS invoice_count
       FROM invoices
       WHERE deleted_at IS NULL AND taxable = 1 AND status IN ('sent','paid')
         AND substr(issue_date,1,4)=?`, [String(y)])[0];
  const profile = getEntityProfile();
  const revenue = booksRevenueExpenses(y).revenue;
  return {
    year: y,
    taxableSales: money(rows.taxable_sales),
    taxCollected: money(rows.tax_collected),
    invoiceCount: Number(rows.invoice_count || 0),
    defaultRate: profile.default_sales_tax_rate,
    stateRate: SALES_TAX.stateRate,
    combinedMax: SALES_TAX.combinedMax,
    nexusThreshold: SALES_TAX.remoteNexusRevenue,
    nexusAlert: revenue >= SALES_TAX.remoteNexusRevenue,
    notes:
      'Taxable sales are the tax base stored on each posted invoice (after discounts and non-taxable lines). Texas sales tax is stated separately on the invoice PDF. Confirm taxable-service classifications and local rates before filing.',
  };
}

function getTaxAccounting(taxYear) {
  assertDb();
  const year = Number(taxYear) || currentYear();
  const profile = getEntityProfile();
  if (Number(profile.tax_year) !== year) {
    db.run(`UPDATE entity_profile SET tax_year=?, updated_at=datetime('now') WHERE id=1`, [year]);
    persist();
  }
  const books = booksRevenueExpenses(year);
  const calendar = syncComplianceCalendar(year);
  const entity = ENTITY_TYPES[profile.entity_type] || ENTITY_TYPES.smllc_disregarded;
  const se =
    entity.ownerVsEmployee === 'owner_draws'
      ? estimateSelfEmployment(books.netProfit)
      : {
          applicable: false,
          total: 0,
          notes: 'SE estimate applies to disregarded/partnership owners; S-corp uses wages/FICA instead.',
        };
  const franchise = franchiseCalculator(books.revenue, books.cogs, 0);
  const salesTax = salesTaxSummary(year);
  const form1099 = vendorPayTotals(year);
  return {
    disclaimer:
      'Educational tax-accounting helpers for Texas LLCs. Not tax advice and not an e-file product. Verify with IRS/Comptroller/CPA.',
    profile: getEntityProfile(),
    books,
    franchise,
    selfEmployment: se,
    qbi:
      books.netProfit > 0
        ? {
            maxIllustration: money(books.netProfit * QBI.maxPercent),
            notes: 'Upper-bound QBI illustration (20% × books net); limitations may apply.',
          }
        : { maxIllustration: 0, notes: 'No QBI illustration without profit.' },
    salesTax,
    form1099,
    calendar,
    constants: {
      franchiseThreshold: FRANCHISE.noTaxDueThreshold,
      salesTaxCombinedMax: SALES_TAX.combinedMax,
      bppExemption: BPP.exemptionPerLocation2026,
      form1099Threshold: FORM_1099.necThreshold,
    },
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
  db.run(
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
  db.run(`UPDATE work_logs SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`, [
    Number(id),
  ]);
  audit('work_log', Number(id), 'deleted', row.description || '');
  persist();
  return { ok: true };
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
    crm: crmApi ? crmApi.crmSummary(y) : null,
  };
}

module.exports = {
  initDatabase,
  persist,
  flushPersist,
  getDatabasePath,
  listLinkedDatabases,
  linkDatabase,
  unlinkDatabase,
  backupLinkedDatabase,
  backupAllLinkedDatabases,
  listAccounts,
  createAccount,
  updateAccount,
  listJournalEntries,
  createJournalEntry,
  getJournalEntry,
  profitAndLoss,
  balanceSheet,
  trialBalance,
  cashFlowSimple,
  listCustomers,
  getCustomer,
  listWorkLogs,
  createWorkLog,
  deleteWorkLog,
  createCustomer,
  updateCustomer,
  deleteCustomer,
  listVendors,
  getVendor,
  createVendor,
  updateVendor,
  deleteVendor,
  vendorPayTotals,
  listInvoices,
  getInvoice,
  createInvoice,
  updateInvoice,
  deleteInvoice,
  listExpenses,
  getExpense,
  createExpense,
  updateExpense,
  deleteExpense,
  getEntityProfile,
  getCompanyProfile,
  updateCompanyProfile,
  setCompanyLogo,
  clearCompanyLogo,
  companyProfileComplete,
  updateEntityProfile,
  formatInvoiceNumber,
  getIssuedInvoiceModel,
  recordInvoicePdf,
  getTaxAccounting,
  listComplianceItems,
  updateComplianceItem,
  salesTaxSummary,
  listAuditEvents,
  dashboard,
  ENTITY_TYPES,
  SALES_TAX,
  crmStages: () => crmApi.DEAL_STAGES,
  listProducts: (...args) => crmApi.listProducts(...args),
  getProduct: (...args) => crmApi.getProduct(...args),
  createProduct: (...args) => crmApi.createProduct(...args),
  updateProduct: (...args) => crmApi.updateProduct(...args),
  deleteProduct: (...args) => crmApi.deleteProduct(...args),
  listDeals: (...args) => crmApi.listDeals(...args),
  getDeal: (...args) => crmApi.getDeal(...args),
  createDeal: (...args) => crmApi.createDeal(...args),
  updateDeal: (...args) => crmApi.updateDeal(...args),
  deleteDeal: (...args) => crmApi.deleteDeal(...args),
  convertDealToInvoice: (...args) => crmApi.convertDealToInvoice(...args),
  listActivities: (...args) => crmApi.listActivities(...args),
  createActivity: (...args) => crmApi.createActivity(...args),
  updateActivity: (...args) => crmApi.updateActivity(...args),
  completeActivity: (...args) => crmApi.completeActivity(...args),
  deleteActivity: (...args) => crmApi.deleteActivity(...args),
  listQuotes: (...args) => crmApi.listQuotes(...args),
  getQuote: (...args) => crmApi.getQuote(...args),
  createQuote: (...args) => crmApi.createQuote(...args),
  updateQuote: (...args) => crmApi.updateQuote(...args),
  acceptQuote: (...args) => crmApi.acceptQuote(...args),
  declineQuote: (...args) => crmApi.declineQuote(...args),
  crmSummary: (...args) => crmApi.crmSummary(...args),
  matchCustomer: (...args) => crmApi.matchCustomer(...args),
  findDuplicateCustomers: (...args) => crmApi.findDuplicateCustomers(...args),
  importCustomers: (...args) => crmApi.importCustomers(...args),
  listMembers: (...args) => workApi.listMembers(...args),
  getMember: (...args) => workApi.getMember(...args),
  createMember: (...args) => workApi.createMember(...args),
  updateMember: (...args) => workApi.updateMember(...args),
  deleteMember: (...args) => workApi.deleteMember(...args),
  listEngagements: (...args) => workApi.listEngagements(...args),
  getEngagement: (...args) => workApi.getEngagement(...args),
  createEngagement: (...args) => workApi.createEngagement(...args),
  updateEngagement: (...args) => workApi.updateEngagement(...args),
  deleteEngagement: (...args) => workApi.deleteEngagement(...args),
  listTasks: (...args) => workApi.listTasks(...args),
  createTask: (...args) => workApi.createTask(...args),
  updateTask: (...args) => workApi.updateTask(...args),
  deleteTask: (...args) => workApi.deleteTask(...args),
  listTime: (...args) => workApi.listTime(...args),
  getTime: (...args) => workApi.getTime(...args),
  createTime: (...args) => workApi.createTime(...args),
  updateTime: (...args) => workApi.updateTime(...args),
  approveTime: (...args) => workApi.approveTime(...args),
  deleteTime: (...args) => workApi.deleteTime(...args),
  startTimer: (...args) => workApi.startTimer(...args),
  stopTimer: (...args) => workApi.stopTimer(...args),
  runningTimer: (...args) => workApi.runningTimer(...args),
  recordRetainerReceipt: (...args) => workApi.recordRetainerReceipt(...args),
  recognizeRetainer: (...args) => workApi.recognizeRetainer(...args),
  recordPassThrough: (...args) => workApi.recordPassThrough(...args),
  draftWorkInvoice: (...args) => workApi.draftWorkInvoice(...args),
  customerWork: (...args) => workApi.customerWork(...args),
  workProfitability: (...args) => workApi.profitability(...args),
};

crmApi = require('./crm').createCrm({
  getDb: () => db,
  rowsFrom,
  queryAll,
  assertDb,
  persist,
  lastId,
  money,
  today,
  audit,
  getCustomer,
  createCustomer,
  updateCustomer,
  listCustomers,
  getEntityProfile,
  createInvoice,
  getInvoice,
});

workApi = require('./client-work').createClientWork({
  getDb: () => db,
  rowsFrom,
  queryAll,
  assertDb,
  persist,
  lastId,
  money,
  today,
  audit,
  getCustomer,
  createInvoice,
  getInvoice,
  createExpense,
  createJournalEntry,
  accountByCode,
});
crmApi.setDealWonHook((source) => workApi.ensureFromWonSource(source));
