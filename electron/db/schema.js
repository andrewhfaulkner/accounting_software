const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');
const core = require('./core');
const { SALES_TAX } = require('../tax-constants');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;


function seedChartOfAccounts() {
  const existing = rowsFrom(core.database().exec('SELECT COUNT(*) AS c FROM accounts'))[0].c;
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
    core.database().run(
      `INSERT INTO accounts (code, name, account_type, tax_mapping, parent_id, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, datetime('now'), datetime('now'))`,
      [code, name, type, taxMap, parent]
    );
  });
}

function seedEntityProfile() {
  const rows = rowsFrom(core.database().exec('SELECT COUNT(*) AS c FROM entity_profile'));
  if (Number(rows[0].c) > 0) return;
  core.database().run(
    `INSERT INTO entity_profile
      (id, legal_name, dba_name, contact_name, phone, email, website, address_line1, address_line2,
       city, state, postal_code, country, ein, texas_taxpayer_number, entity_type, tax_year,
       has_employees, sells_taxable_items, default_sales_tax_rate, has_ein, setup_complete, notes, updated_at)
     VALUES (1, '', '', '', '', '', '', '', '', '', 'TX', '', 'US', '', '', 'smllc_disregarded', ?, 0, 0, ?, 0, 0, '', datetime('now'))`,
    [currentYear(), SALES_TAX.stateRate]
  );
}

function migrate() {
  core.database().run('PRAGMA foreign_keys = ON;');

  core.database().run(`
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

  core.database().run(`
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

  core.database().run(`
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

  core.database().run(`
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

  core.database().run(`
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

  core.database().run(`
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

  core.database().run(`
    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      description TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      FOREIGN KEY (invoice_id) REFERENCES invoices(id)
    );
  `);

  core.database().run(`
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

  core.database().run(`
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
    core.database().run(`UPDATE invoices SET taxable_subtotal = CASE WHEN taxable = 1 THEN subtotal ELSE 0 END`);
  }
  if (addedNontaxableSubtotal) {
    core.database().run(`UPDATE invoices SET nontaxable_subtotal = CASE WHEN taxable = 1 THEN 0 ELSE subtotal END`);
  }

  core.database().run(`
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

  core.database().run(`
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

  core.database().run(`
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

  core.database().run(`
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

  core.database().run(`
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

  core.database().run(`
    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      entity_type TEXT NOT NULL,
      entity_id INTEGER,
      action TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  core.database().run(`
    CREATE TABLE IF NOT EXISTS linked_databases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_backup_at TEXT,
      db_url TEXT NOT NULL DEFAULT '',
      port INTEGER,
      connector TEXT NOT NULL DEFAULT '',
      azure_driver TEXT NOT NULL DEFAULT '',
      azure_database TEXT NOT NULL DEFAULT '',
      azure_connected_at TEXT,
      azure_last_error TEXT NOT NULL DEFAULT ''
    );
  `);

  ensureColumn('linked_databases', 'db_url', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('linked_databases', 'port', 'INTEGER');
  ensureColumn('linked_databases', 'connector', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('linked_databases', 'azure_driver', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('linked_databases', 'azure_database', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('linked_databases', 'azure_connected_at', 'TEXT');
  ensureColumn('linked_databases', 'azure_last_error', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customer_contacts', 'source', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customer_contacts', 'owner', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('customer_contacts', 'external_crm_id', "TEXT NOT NULL DEFAULT ''");

  if (core.crmApi()) core.crmApi().migrateSchema();
  rowsFrom(core.database().exec('SELECT id, name FROM customers WHERE deleted_at IS NULL')).forEach((row) => {
    core.database().run(`UPDATE customers SET normalized_name = ? WHERE id = ? AND (normalized_name IS NULL OR normalized_name = '')`, [
      normalizeCustomerName(row.name),
      row.id,
    ]);
  });

  // Legacy tables may exist from earlier builds; leave them but unused.
  seedChartOfAccounts();
  seedEntityProfile();
  if (core.workApi()) core.workApi().migrateSchema();
  if (core.contractsApi()) core.contractsApi().migrateSchema();
  require('./customers').backfillCustomerAccountNumbers();
  [
    'CREATE INDEX IF NOT EXISTS idx_customers_normalized_name ON customers(normalized_name)',
    'CREATE INDEX IF NOT EXISTS idx_customers_deleted_at ON customers(deleted_at)',
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_account_number
      ON customers(account_number)
      WHERE deleted_at IS NULL`,
    'CREATE INDEX IF NOT EXISTS idx_customer_accounts_account_number ON customer_accounts(account_number)',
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
  ].forEach((statement) => core.database().run(statement));
  flushPersist();
}

async function initDatabase(userDataPath) {
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(__dirname, '..', '..', 'node_modules', 'sql.js', 'dist', file),
  });
  const filePath = path.join(userDataPath, 'ledger-local.sqlite');
  require('./settings').assertLocalBooksFile(filePath);
  fs.mkdirSync(userDataPath, { recursive: true });
  const database = fs.existsSync(filePath) ? new SQL.Database(fs.readFileSync(filePath)) : new SQL.Database();
  core.setDatabase(database, filePath);
  migrate();
  return core.database();
}

module.exports = {
  seedChartOfAccounts,
  seedEntityProfile,
  migrate,
  initDatabase,
};
