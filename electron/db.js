const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

let db = null;
let dbPath = null;

const ALLOWED_STATUSES = new Set(['draft', 'sent', 'paid']);
const ALLOWED_PIPELINE = new Set([
  'lead',
  'qualified',
  'proposal',
  'active',
  'won',
  'lost',
]);
const ALLOWED_ACTIVITY_TYPES = new Set([
  'note',
  'call',
  'email',
  'meeting',
  'status_change',
  'followup',
  'other',
]);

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

function assertDbReady() {
  if (!db || !dbPath) {
    throw new Error('Database is not initialized');
  }
}

function normalizeStatus(status) {
  const value = String(status || 'draft').toLowerCase();
  if (!ALLOWED_STATUSES.has(value)) {
    throw new Error(`Invalid invoice status: ${status}`);
  }
  return value;
}

function persist() {
  assertDbReady();

  const data = db.export();
  const buffer = Buffer.from(data);
  const dir = path.dirname(dbPath);
  fs.mkdirSync(dir, { recursive: true });

  const tempPath = `${dbPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tempPath, buffer);
    fs.renameSync(tempPath, dbPath);
  } catch (error) {
    try {
      if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
    } catch (_) {
      // ignore cleanup failures
    }
    throw new Error(`Failed to persist SQLite database to disk: ${error.message}`);
  }

  const stats = fs.statSync(dbPath);
  if (!stats.size) {
    throw new Error('SQLite database file is empty after persist');
  }

  return { path: dbPath, bytes: stats.size };
}

function columnNames(table) {
  return rowsFrom(db.exec(`PRAGMA table_info(${table})`)).map((c) => c.name);
}

function ensureColumn(table, column, ddlType) {
  const cols = columnNames(table);
  if (!cols.includes(column)) {
    db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddlType}`);
  }
}

function migrate() {
  db.run('PRAGMA foreign_keys = ON;');

  db.run(`
    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      amount REAL NOT NULL,
      date TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'General',
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS clients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      contact TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      pipeline_stage TEXT NOT NULL DEFAULT 'lead',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS client_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT,
      FOREIGN KEY (client_id) REFERENCES clients(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS client_followups (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      due_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      completed_at TEXT,
      deleted_at TEXT,
      FOREIGN KEY (client_id) REFERENCES clients(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS client_activities (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER NOT NULL,
      activity_type TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (client_id) REFERENCES clients(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS invoices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      client_id INTEGER,
      client_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft',
      issue_date TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      deleted_at TEXT,
      FOREIGN KEY (client_id) REFERENCES clients(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS invoice_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      description TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit_price REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (invoice_id) REFERENCES invoices(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS invoice_status_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      from_status TEXT,
      to_status TEXT NOT NULL,
      changed_at TEXT NOT NULL DEFAULT (datetime('now')),
      reason TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (invoice_id) REFERENCES invoices(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS invoice_audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (invoice_id) REFERENCES invoices(id)
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS tax_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      legal_name TEXT NOT NULL DEFAULT '',
      classification TEXT NOT NULL DEFAULT 'smllc_disregarded',
      tax_year INTEGER NOT NULL,
      has_employees INTEGER NOT NULL DEFAULT 0,
      sells_taxable_items INTEGER NOT NULL DEFAULT 0,
      has_ein INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS tax_filings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      tax_year INTEGER NOT NULL,
      filing_key TEXT NOT NULL,
      title TEXT NOT NULL,
      authority TEXT NOT NULL,
      due_date TEXT NOT NULL,
      form_hint TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'open',
      completed_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(tax_year, filing_key)
    );
  `);

  ensureColumn('expenses', 'deleted_at', 'TEXT');
  ensureColumn('invoices', 'deleted_at', 'TEXT');
  ensureColumn('invoices', 'client_id', 'INTEGER');
  ensureColumn('invoice_items', 'created_at', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('invoice_items', 'updated_at', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('clients', 'pipeline_stage', "TEXT NOT NULL DEFAULT 'lead'");

  persist();
}

function normalizePipeline(stage) {
  const value = String(stage || 'lead').toLowerCase();
  if (!ALLOWED_PIPELINE.has(value)) {
    throw new Error(`Invalid pipeline stage: ${stage}`);
  }
  return value;
}

function normalizeActivityType(type) {
  const value = String(type || 'other').toLowerCase();
  if (!ALLOWED_ACTIVITY_TYPES.has(value)) {
    throw new Error(`Invalid activity type: ${type}`);
  }
  return value;
}

function recordClientActivity(clientId, activityType, summary = '') {
  db.run(
    `INSERT INTO client_activities (client_id, activity_type, summary, created_at)
     VALUES ($client_id, $activity_type, $summary, datetime('now'))`,
    {
      $client_id: clientId,
      $activity_type: normalizeActivityType(activityType),
      $summary: String(summary || '').trim(),
    }
  );
}

async function initDatabase(userDataPath) {
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', file),
  });

  dbPath = path.join(userDataPath, 'accounting.sqlite');
  fs.mkdirSync(userDataPath, { recursive: true });

  if (fs.existsSync(dbPath)) {
    const fileBuffer = fs.readFileSync(dbPath);
    db = new SQL.Database(fileBuffer);
  } else {
    db = new SQL.Database();
  }

  migrate();
  return db;
}

function closeDatabase() {
  if (db) {
    persist();
    db.close();
  }
  db = null;
}

function getDatabasePath() {
  return dbPath;
}

function lastInsertId() {
  return db.exec('SELECT last_insert_rowid() AS id')[0].values[0][0];
}

function listExpenses({ category = '', search = '' } = {}) {
  assertDbReady();
  let sql = 'SELECT * FROM expenses WHERE deleted_at IS NULL';
  const params = {};

  if (category) {
    sql += ' AND category = $category';
    params.$category = category;
  }
  if (search) {
    sql += ' AND (notes LIKE $search OR category LIKE $search)';
    params.$search = `%${search}%`;
  }

  sql += ' ORDER BY date DESC, id DESC';
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function getExpenseCategories() {
  assertDbReady();
  const result = db.exec(
    "SELECT DISTINCT category FROM expenses WHERE deleted_at IS NULL AND category <> '' ORDER BY category COLLATE NOCASE"
  );
  return rowsFrom(result).map((r) => r.category);
}

function createExpense({ amount, date, category, notes }) {
  assertDbReady();
  db.run(
    `INSERT INTO expenses (amount, date, category, notes, created_at, updated_at, deleted_at)
     VALUES ($amount, $date, $category, $notes, datetime('now'), datetime('now'), NULL)`,
    {
      $amount: Number(amount),
      $date: date,
      $category: category || 'General',
      $notes: notes || '',
    }
  );
  const id = lastInsertId();
  persist();
  return getExpense(id);
}

function getExpense(id, { includeDeleted = false } = {}) {
  assertDbReady();
  const sql = includeDeleted
    ? 'SELECT * FROM expenses WHERE id = ?'
    : 'SELECT * FROM expenses WHERE id = ? AND deleted_at IS NULL';
  const stmt = db.prepare(sql);
  stmt.bind([id]);
  const row = stmt.step() ? stmt.getAsObject() : null;
  stmt.free();
  return row;
}

function updateExpense(id, { amount, date, category, notes }) {
  assertDbReady();
  const existing = getExpense(id);
  if (!existing) {
    throw new Error(`Expense ${id} not found`);
  }

  db.run(
    `UPDATE expenses
     SET amount = $amount,
         date = $date,
         category = $category,
         notes = $notes,
         updated_at = datetime('now')
     WHERE id = $id AND deleted_at IS NULL`,
    {
      $id: id,
      $amount: Number(amount),
      $date: date,
      $category: category || 'General',
      $notes: notes || '',
    }
  );
  persist();
  return getExpense(id);
}

function deleteExpense(id) {
  assertDbReady();
  db.run(
    `UPDATE expenses
     SET deleted_at = datetime('now'),
         updated_at = datetime('now')
     WHERE id = ? AND deleted_at IS NULL`,
    [id]
  );
  persist();
  return { ok: true, softDeleted: true };
}

function listClientNotes(clientId) {
  const stmt = db.prepare(
    `SELECT * FROM client_notes
     WHERE client_id = ? AND deleted_at IS NULL
     ORDER BY created_at DESC, id DESC`
  );
  stmt.bind([clientId]);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function listClientFollowups(clientId, { includeDone = true } = {}) {
  let sql =
    'SELECT * FROM client_followups WHERE client_id = ? AND deleted_at IS NULL';
  if (!includeDone) {
    sql += " AND status = 'open'";
  }
  sql += ' ORDER BY due_date ASC, id ASC';
  const stmt = db.prepare(sql);
  stmt.bind([clientId]);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function listClientActivities(clientId) {
  const stmt = db.prepare(
    `SELECT * FROM client_activities
     WHERE client_id = ?
     ORDER BY created_at DESC, id DESC`
  );
  stmt.bind([clientId]);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function attachClientCrm(client) {
  if (!client) return null;
  return {
    ...client,
    notes_timeline: listClientNotes(client.id),
    followups: listClientFollowups(client.id),
    activities: listClientActivities(client.id),
    open_followups: listClientFollowups(client.id, { includeDone: false }).length,
  };
}

function listClients({ search = '', pipeline_stage = '' } = {}) {
  assertDbReady();
  let sql = 'SELECT * FROM clients WHERE deleted_at IS NULL';
  const params = {};
  if (pipeline_stage) {
    sql += ' AND pipeline_stage = $pipeline_stage';
    params.$pipeline_stage = normalizePipeline(pipeline_stage);
  }
  if (search) {
    sql +=
      ' AND (name LIKE $search OR contact LIKE $search OR address LIKE $search OR notes LIKE $search)';
    params.$search = `%${search}%`;
  }
  sql += ' ORDER BY name COLLATE NOCASE ASC, id ASC';
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows.map((row) => ({
    ...row,
    open_followups: listClientFollowups(row.id, { includeDone: false }).length,
  }));
}

function getClient(id, { includeDeleted = false, withCrm = false } = {}) {
  assertDbReady();
  const sql = includeDeleted
    ? 'SELECT * FROM clients WHERE id = ?'
    : 'SELECT * FROM clients WHERE id = ? AND deleted_at IS NULL';
  const stmt = db.prepare(sql);
  stmt.bind([id]);
  const row = stmt.step() ? stmt.getAsObject() : null;
  stmt.free();
  if (!row) return null;
  return withCrm ? attachClientCrm(row) : row;
}

function createClient({ name, contact, address, notes, pipeline_stage }) {
  assertDbReady();
  const trimmedName = String(name || '').trim();
  if (!trimmedName) {
    throw new Error('Client name is required');
  }
  const stage = normalizePipeline(pipeline_stage || 'lead');

  db.run(
    `INSERT INTO clients (
       name, contact, address, notes, pipeline_stage, created_at, updated_at, deleted_at
     ) VALUES (
       $name, $contact, $address, $notes, $pipeline_stage, datetime('now'), datetime('now'), NULL
     )`,
    {
      $name: trimmedName,
      $contact: String(contact || '').trim(),
      $address: String(address || '').trim(),
      $notes: String(notes || '').trim(),
      $pipeline_stage: stage,
    }
  );
  const id = lastInsertId();
  recordClientActivity(id, 'status_change', `Client created in pipeline stage ${stage}`);
  if (String(notes || '').trim()) {
    db.run(
      `INSERT INTO client_notes (client_id, body, created_at, deleted_at)
       VALUES (?, ?, datetime('now'), NULL)`,
      [id, String(notes).trim()]
    );
    recordClientActivity(id, 'note', 'Initial onboarding note added');
  }
  persist();
  return getClient(id, { withCrm: true });
}

function updateClient(id, { name, contact, address, notes, pipeline_stage }) {
  assertDbReady();
  const existing = getClient(id);
  if (!existing) {
    throw new Error(`Client ${id} not found`);
  }

  const trimmedName = String(name || '').trim();
  if (!trimmedName) {
    throw new Error('Client name is required');
  }
  const stage = normalizePipeline(pipeline_stage || existing.pipeline_stage || 'lead');

  db.run(
    `UPDATE clients
     SET name = $name,
         contact = $contact,
         address = $address,
         notes = $notes,
         pipeline_stage = $pipeline_stage,
         updated_at = datetime('now')
     WHERE id = $id AND deleted_at IS NULL`,
    {
      $id: id,
      $name: trimmedName,
      $contact: String(contact || '').trim(),
      $address: String(address || '').trim(),
      $notes: String(notes || '').trim(),
      $pipeline_stage: stage,
    }
  );

  if ((existing.pipeline_stage || 'lead') !== stage) {
    recordClientActivity(
      id,
      'status_change',
      `Pipeline ${existing.pipeline_stage || 'lead'} → ${stage}`
    );
  }
  recordClientActivity(id, 'other', 'Client profile updated');
  persist();
  return getClient(id, { withCrm: true });
}

function deleteClient(id) {
  assertDbReady();
  recordClientActivity(id, 'other', 'Client soft-deleted');
  db.run(
    `UPDATE clients
     SET deleted_at = datetime('now'),
         updated_at = datetime('now')
     WHERE id = ? AND deleted_at IS NULL`,
    [id]
  );
  persist();
  return { ok: true, softDeleted: true };
}

function addClientNote(clientId, body) {
  assertDbReady();
  const client = getClient(clientId);
  if (!client) throw new Error('Client not found');
  const text = String(body || '').trim();
  if (!text) throw new Error('Note body is required');

  db.run(
    `INSERT INTO client_notes (client_id, body, created_at, deleted_at)
     VALUES (?, ?, datetime('now'), NULL)`,
    [clientId, text]
  );
  const id = lastInsertId();
  recordClientActivity(clientId, 'note', text.slice(0, 120));
  persist();
  return listClientNotes(clientId).find((row) => row.id === id);
}

function addClientFollowup(clientId, { title, due_date }) {
  assertDbReady();
  const client = getClient(clientId);
  if (!client) throw new Error('Client not found');
  const trimmed = String(title || '').trim();
  if (!trimmed) throw new Error('Follow-up title is required');
  if (!due_date) throw new Error('Follow-up due date is required');

  db.run(
    `INSERT INTO client_followups (
       client_id, title, due_date, status, created_at, updated_at, completed_at, deleted_at
     ) VALUES (
       ?, ?, ?, 'open', datetime('now'), datetime('now'), NULL, NULL
     )`,
    [clientId, trimmed, due_date]
  );
  const id = lastInsertId();
  recordClientActivity(clientId, 'followup', `Follow-up scheduled: ${trimmed} (${due_date})`);
  persist();
  return listClientFollowups(clientId).find((row) => row.id === id);
}

function completeClientFollowup(followupId) {
  assertDbReady();
  const stmt = db.prepare(
    'SELECT * FROM client_followups WHERE id = ? AND deleted_at IS NULL'
  );
  stmt.bind([followupId]);
  const row = stmt.step() ? stmt.getAsObject() : null;
  stmt.free();
  if (!row) throw new Error('Follow-up not found');

  db.run(
    `UPDATE client_followups
     SET status = 'done',
         completed_at = datetime('now'),
         updated_at = datetime('now')
     WHERE id = ?`,
    [followupId]
  );
  recordClientActivity(row.client_id, 'followup', `Follow-up completed: ${row.title}`);
  persist();
  return listClientFollowups(row.client_id).find((item) => item.id === followupId);
}

function addClientActivity(clientId, { activity_type, summary }) {
  assertDbReady();
  const client = getClient(clientId);
  if (!client) throw new Error('Client not found');
  recordClientActivity(clientId, activity_type || 'other', summary || '');
  persist();
  return listClientActivities(clientId)[0];
}

function getClientCrm(clientId) {
  return getClient(clientId, { withCrm: true });
}

function listOpenFollowups() {
  assertDbReady();
  const result = db.exec(
    `SELECT f.*, c.name AS client_name
     FROM client_followups f
     JOIN clients c ON c.id = f.client_id
     WHERE f.deleted_at IS NULL
       AND f.status = 'open'
       AND c.deleted_at IS NULL
     ORDER BY f.due_date ASC, f.id ASC`
  );
  return rowsFrom(result);
}

function resolveInvoiceClient({ client_id, client_name }) {
  let clientId = client_id ? Number(client_id) : null;
  let clientName = String(client_name || '').trim();
  let client = null;

  if (clientId) {
    client = getClient(clientId);
    if (!client) {
      throw new Error(`Saved client ${clientId} not found`);
    }
    clientName = client.name;
  } else if (clientName) {
    // Keep free-text fallback for legacy invoices, but prefer saved clients when chosen.
    clientId = null;
  } else {
    throw new Error('Select a saved client or enter a client name');
  }

  return { client_id: clientId, client_name: clientName, client };
}

function listStatusHistory(invoiceId) {
  const stmt = db.prepare(
    `SELECT * FROM invoice_status_history
     WHERE invoice_id = ?
     ORDER BY changed_at ASC, id ASC`
  );
  stmt.bind([invoiceId]);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function listAuditEvents(invoiceId) {
  const stmt = db.prepare(
    `SELECT * FROM invoice_audit_events
     WHERE invoice_id = ?
     ORDER BY created_at ASC, id ASC`
  );
  stmt.bind([invoiceId]);
  const rows = [];
  while (stmt.step()) {
    rows.push(stmt.getAsObject());
  }
  stmt.free();
  return rows;
}

function recordStatusChange(invoiceId, fromStatus, toStatus, reason = '') {
  db.run(
    `INSERT INTO invoice_status_history (invoice_id, from_status, to_status, changed_at, reason)
     VALUES ($invoice_id, $from_status, $to_status, datetime('now'), $reason)`,
    {
      $invoice_id: invoiceId,
      $from_status: fromStatus,
      $to_status: toStatus,
      $reason: reason || '',
    }
  );
}

function recordAuditEvent(invoiceId, eventType, detail = '') {
  db.run(
    `INSERT INTO invoice_audit_events (invoice_id, event_type, detail, created_at)
     VALUES ($invoice_id, $event_type, $detail, datetime('now'))`,
    {
      $invoice_id: invoiceId,
      $event_type: eventType,
      $detail: detail || '',
    }
  );
}

function attachItems(invoice) {
  if (!invoice) return null;
  const stmt = db.prepare(
    'SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id ASC'
  );
  stmt.bind([invoice.id]);
  const items = [];
  while (stmt.step()) {
    items.push(stmt.getAsObject());
  }
  stmt.free();

  const total = items.reduce(
    (sum, item) => sum + Number(item.quantity) * Number(item.unit_price),
    0
  );

  const client = invoice.client_id ? getClient(invoice.client_id, { includeDeleted: true }) : null;

  return {
    ...invoice,
    client,
    items,
    total: Math.round(total * 100) / 100,
    status_history: listStatusHistory(invoice.id),
    audit_events: listAuditEvents(invoice.id),
  };
}

function getInvoice(id, { includeDeleted = false } = {}) {
  assertDbReady();
  const sql = includeDeleted
    ? 'SELECT * FROM invoices WHERE id = ?'
    : 'SELECT * FROM invoices WHERE id = ? AND deleted_at IS NULL';
  const stmt = db.prepare(sql);
  stmt.bind([id]);
  const row = stmt.step() ? stmt.getAsObject() : null;
  stmt.free();
  return attachItems(row);
}

function listInvoices({ status = '', search = '' } = {}) {
  assertDbReady();
  let sql = 'SELECT * FROM invoices WHERE deleted_at IS NULL';
  const params = {};

  if (status) {
    sql += ' AND status = $status';
    params.$status = status;
  }
  if (search) {
    sql += ' AND (client_name LIKE $search OR notes LIKE $search)';
    params.$search = `%${search}%`;
  }

  sql += ' ORDER BY issue_date DESC, id DESC';
  const stmt = db.prepare(sql);
  stmt.bind(params);
  const invoices = [];
  while (stmt.step()) {
    invoices.push(stmt.getAsObject());
  }
  stmt.free();
  return invoices.map(attachItems);
}

function listAllStatusHistory() {
  assertDbReady();
  const result = db.exec(
    `SELECT h.*, i.client_name, i.deleted_at AS invoice_deleted_at
     FROM invoice_status_history h
     LEFT JOIN invoices i ON i.id = h.invoice_id
     ORDER BY h.changed_at ASC, h.id ASC`
  );
  return rowsFrom(result);
}

function replaceInvoiceItems(invoiceId, items) {
  db.run('DELETE FROM invoice_items WHERE invoice_id = ?', [invoiceId]);
  (items || []).forEach((item) => {
    db.run(
      `INSERT INTO invoice_items (
         invoice_id, description, quantity, unit_price, created_at, updated_at
       ) VALUES (
         $invoice_id, $description, $quantity, $unit_price, datetime('now'), datetime('now')
       )`,
      {
        $invoice_id: invoiceId,
        $description: item.description || '',
        $quantity: Number(item.quantity) || 0,
        $unit_price: Number(item.unit_price) || 0,
      }
    );
  });
}

function createInvoice({ client_id, client_name, status, issue_date, notes, items }) {
  assertDbReady();
  const normalizedStatus = normalizeStatus(status);
  const resolved = resolveInvoiceClient({ client_id, client_name });

  db.run(
    `INSERT INTO invoices (client_id, client_name, status, issue_date, notes, created_at, updated_at, deleted_at)
     VALUES ($client_id, $client_name, $status, $issue_date, $notes, datetime('now'), datetime('now'), NULL)`,
    {
      $client_id: resolved.client_id,
      $client_name: resolved.client_name,
      $status: normalizedStatus,
      $issue_date: issue_date,
      $notes: notes || '',
    }
  );
  const id = lastInsertId();
  replaceInvoiceItems(id, items);
  recordStatusChange(id, null, normalizedStatus, 'invoice_created');
  recordAuditEvent(
    id,
    'created',
    `Invoice created with status ${normalizedStatus}; client_id=${resolved.client_id || 'none'}`
  );
  persist();
  return getInvoice(id);
}

function updateInvoice(id, { client_id, client_name, status, issue_date, notes, items }) {
  assertDbReady();
  const existing = getInvoice(id);
  if (!existing) {
    throw new Error(`Invoice ${id} not found`);
  }

  const normalizedStatus = normalizeStatus(status);
  const resolved = resolveInvoiceClient({ client_id, client_name });
  db.run(
    `UPDATE invoices
     SET client_id = $client_id,
         client_name = $client_name,
         status = $status,
         issue_date = $issue_date,
         notes = $notes,
         updated_at = datetime('now')
     WHERE id = $id AND deleted_at IS NULL`,
    {
      $id: id,
      $client_id: resolved.client_id,
      $client_name: resolved.client_name,
      $status: normalizedStatus,
      $issue_date: issue_date,
      $notes: notes || '',
    }
  );
  replaceInvoiceItems(id, items);

  if (existing.status !== normalizedStatus) {
    recordStatusChange(id, existing.status, normalizedStatus, 'status_updated');
  }
  recordAuditEvent(
    id,
    'updated',
    `Invoice updated; status ${existing.status} -> ${normalizedStatus}; lines=${(items || []).length}; client_id=${resolved.client_id || 'none'}`
  );
  persist();
  return getInvoice(id);
}

function deleteInvoice(id) {
  assertDbReady();
  const existing = getInvoice(id);
  if (!existing) {
    return { ok: true, missing: true };
  }

  recordAuditEvent(id, 'soft_deleted', `Invoice soft-deleted for client ${existing.client_name}`);
  db.run(
    `UPDATE invoices
     SET deleted_at = datetime('now'),
         updated_at = datetime('now')
     WHERE id = ? AND deleted_at IS NULL`,
    [id]
  );
  persist();
  return { ok: true, softDeleted: true };
}

function recordPdfGenerated(invoiceId, filePath) {
  assertDbReady();
  const existing = getInvoice(invoiceId);
  if (!existing) {
    throw new Error('Invoice not found');
  }
  recordAuditEvent(invoiceId, 'pdf_generated', `PDF saved to ${filePath}`);
  persist();
  return { ok: true };
}

const ALLOWED_TAX_CLASS = new Set([
  'smllc_disregarded',
  'multi_partnership',
  's_corp',
  'c_corp',
]);
const ALLOWED_FILING_STATUS = new Set(['open', 'done', 'na']);

function currentTaxYear() {
  return new Date().getFullYear();
}

function getTaxProfile(taxYear = currentTaxYear()) {
  assertDbReady();
  const year = Number(taxYear) || currentTaxYear();
  let rows = rowsFrom(db.exec('SELECT * FROM tax_profile WHERE id = 1'));
  if (!rows.length) {
    db.run(
      `INSERT INTO tax_profile (id, legal_name, classification, tax_year, has_employees, sells_taxable_items, has_ein, notes, updated_at)
       VALUES (1, '', 'smllc_disregarded', $year, 0, 0, 0, '', datetime('now'))`,
      { $year: year }
    );
    persist();
    rows = rowsFrom(db.exec('SELECT * FROM tax_profile WHERE id = 1'));
  }
  const profile = rows[0];
  return {
    ...profile,
    has_employees: Number(profile.has_employees) === 1,
    sells_taxable_items: Number(profile.sells_taxable_items) === 1,
    has_ein: Number(profile.has_ein) === 1,
    tax_year: Number(profile.tax_year) || year,
  };
}

function updateTaxProfile(payload = {}) {
  assertDbReady();
  const existing = getTaxProfile(payload.tax_year);
  const classification = String(payload.classification || existing.classification);
  if (!ALLOWED_TAX_CLASS.has(classification)) {
    throw new Error(`Invalid tax classification: ${classification}`);
  }
  const taxYear = Number(payload.tax_year || existing.tax_year || currentTaxYear());
  db.run(
    `UPDATE tax_profile
     SET legal_name = $legal_name,
         classification = $classification,
         tax_year = $tax_year,
         has_employees = $has_employees,
         sells_taxable_items = $sells_taxable_items,
         has_ein = $has_ein,
         notes = $notes,
         updated_at = datetime('now')
     WHERE id = 1`,
    {
      $legal_name: String(payload.legal_name ?? existing.legal_name ?? '').trim(),
      $classification: classification,
      $tax_year: taxYear,
      $has_employees: payload.has_employees ? 1 : 0,
      $sells_taxable_items: payload.sells_taxable_items ? 1 : 0,
      $has_ein: payload.has_ein ? 1 : 0,
      $notes: String(payload.notes ?? existing.notes ?? '').trim(),
    }
  );
  persist();
  syncTaxFilings(taxYear);
  return getTaxPrep(taxYear);
}

function getBooksForTaxYear(taxYear) {
  assertDbReady();
  const yearNum = Number(taxYear) || currentTaxYear();
  const year = String(yearNum);

  const invoices = rowsFrom(
    db.exec(
      `SELECT id FROM invoices
       WHERE deleted_at IS NULL
         AND substr(issue_date, 1, 4) = '${year}'`
    )
  );
  let invoiceRevenue = 0;
  invoices.forEach((inv) => {
    const itemSum = rowsFrom(
      db.exec(
        `SELECT COALESCE(SUM(quantity * unit_price), 0) AS total
         FROM invoice_items WHERE invoice_id = ${Number(inv.id)}`
      )
    );
    invoiceRevenue += Number(itemSum[0]?.total || 0);
  });
  invoiceRevenue = Math.round(invoiceRevenue * 100) / 100;

  const expenseRows = rowsFrom(
    db.exec(
      `SELECT COUNT(*) AS count,
              COALESCE(SUM(amount), 0) AS total
       FROM expenses
       WHERE deleted_at IS NULL
         AND substr(date, 1, 4) = '${year}'`
    )
  );
  const categoryRows = rowsFrom(
    db.exec(
      `SELECT DISTINCT category
       FROM expenses
       WHERE deleted_at IS NULL
         AND substr(date, 1, 4) = '${year}'
       ORDER BY category COLLATE NOCASE`
    )
  );
  const clientRows = rowsFrom(
    db.exec(`SELECT COUNT(*) AS count FROM clients WHERE deleted_at IS NULL`)
  );

  const expenseTotal = Number(expenseRows[0]?.total || 0);
  return {
    taxYear: yearNum,
    invoiceCount: invoices.length,
    invoiceRevenue,
    expenseCount: Number(expenseRows[0]?.count || 0),
    expenseTotal,
    netProfit: Math.round((invoiceRevenue - expenseTotal) * 100) / 100,
    categories: categoryRows.map((row) => row.category),
    clientCount: Number(clientRows[0]?.count || 0),
  };
}

function listTaxFilings(taxYear) {
  assertDbReady();
  const year = Number(taxYear) || currentTaxYear();
  return rowsFrom(
    db.exec(
      `SELECT * FROM tax_filings
       WHERE tax_year = ${year}
       ORDER BY due_date ASC, id ASC`
    )
  );
}

function syncTaxFilings(taxYear) {
  assertDbReady();
  const tax = require('./tax');
  const year = Number(taxYear) || currentTaxYear();
  const profile = getTaxProfile(year);
  const books = getBooksForTaxYear(year);
  const defs = tax.buildFilingDefs(profile, year, books);
  const existing = listTaxFilings(year);
  const byKey = new Map(existing.map((row) => [row.filing_key, row]));

  defs.forEach((def) => {
    const prior = byKey.get(def.filing_key);
    if (prior) {
      db.run(
        `UPDATE tax_filings
         SET title = $title,
             authority = $authority,
             due_date = $due_date,
             form_hint = $form_hint,
             notes = $notes,
             updated_at = datetime('now')
         WHERE id = $id`,
        {
          $id: prior.id,
          $title: def.title,
          $authority: def.authority,
          $due_date: def.due_date,
          $form_hint: def.form_hint,
          $notes: def.notes,
        }
      );
      byKey.delete(def.filing_key);
    } else {
      db.run(
        `INSERT INTO tax_filings
          (tax_year, filing_key, title, authority, due_date, form_hint, notes, status, created_at, updated_at)
         VALUES
          ($tax_year, $filing_key, $title, $authority, $due_date, $form_hint, $notes, 'open', datetime('now'), datetime('now'))`,
        {
          $tax_year: year,
          $filing_key: def.filing_key,
          $title: def.title,
          $authority: def.authority,
          $due_date: def.due_date,
          $form_hint: def.form_hint,
          $notes: def.notes,
        }
      );
    }
  });

  // Remove obsolete generated keys that are no longer applicable, unless marked done.
  byKey.forEach((row) => {
    if (row.status === 'done') return;
    db.run('DELETE FROM tax_filings WHERE id = ?', [row.id]);
  });

  persist();
  return listTaxFilings(year);
}

function updateTaxFilingStatus(id, status) {
  assertDbReady();
  const value = String(status || 'open').toLowerCase();
  if (!ALLOWED_FILING_STATUS.has(value)) {
    throw new Error(`Invalid filing status: ${status}`);
  }
  const rows = rowsFrom(db.exec(`SELECT * FROM tax_filings WHERE id = ${Number(id)}`));
  if (!rows.length) throw new Error('Filing not found');
  db.run(
    `UPDATE tax_filings
     SET status = $status,
         completed_at = CASE WHEN $status = 'done' THEN datetime('now') ELSE NULL END,
         updated_at = datetime('now')
     WHERE id = $id`,
    { $id: Number(id), $status: value }
  );
  persist();
  return rowsFrom(db.exec(`SELECT * FROM tax_filings WHERE id = ${Number(id)}`))[0];
}

function getTaxPrep(taxYear) {
  assertDbReady();
  const tax = require('./tax');
  const year = Number(taxYear) || currentTaxYear();
  const profile = getTaxProfile(year);
  // Keep profile tax_year aligned when reading a specific year
  if (profile.tax_year !== year) {
    db.run(`UPDATE tax_profile SET tax_year = ?, updated_at = datetime('now') WHERE id = 1`, [year]);
    persist();
  }
  const books = getBooksForTaxYear(year);
  const filings = syncTaxFilings(year);
  const classification = tax.CLASSIFICATIONS[profile.classification] || tax.CLASSIFICATIONS.smllc_disregarded;
  const se = classification.seTaxLikely
    ? tax.estimateSelfEmploymentTax(books.netProfit)
    : {
        applicable: false,
        total: 0,
        notes: 'SE tax estimate applies to default disregarded / partnership owners per the research; S/C-corp paths use payroll/FICA instead.',
      };
  return {
    disclaimer:
      'Educational tax-prep helper based on the bundled Texas LLC Taxes research (2026/2027 cycle). Not tax, legal, or accounting advice. Verify current IRS and Texas Comptroller rules with a qualified professional before filing.',
    profile: getTaxProfile(year),
    classification,
    books,
    filings,
    franchise: tax.franchiseSnapshot(books.invoiceRevenue),
    selfEmployment: se,
    qbi: tax.qbiIllustration(books.netProfit),
    records: tax.recordsChecklist(books),
    constants: {
      franchiseThreshold: tax.FRANCHISE.noTaxDueThreshold,
      salesTaxState: tax.SALES_TAX.stateRate,
      salesTaxCombinedMax: tax.SALES_TAX.combinedMax,
      bppExemption: tax.BUSINESS_PERSONAL_PROPERTY.exemptionPerLocation2026,
      seWageBase: tax.SELF_EMPLOYMENT.socialSecurityWageBase2026,
    },
  };
}

module.exports = {
  initDatabase,
  closeDatabase,
  getDatabasePath,
  persist,
  listExpenses,
  getExpenseCategories,
  createExpense,
  getExpense,
  updateExpense,
  deleteExpense,
  listClients,
  getClient,
  getClientCrm,
  createClient,
  updateClient,
  deleteClient,
  addClientNote,
  addClientFollowup,
  completeClientFollowup,
  addClientActivity,
  listOpenFollowups,
  listInvoices,
  getInvoice,
  createInvoice,
  updateInvoice,
  deleteInvoice,
  listAllStatusHistory,
  recordPdfGenerated,
  getTaxProfile,
  updateTaxProfile,
  getTaxPrep,
  listTaxFilings,
  syncTaxFilings,
  updateTaxFilingStatus,
  getBooksForTaxYear,
};
