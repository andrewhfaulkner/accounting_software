const fs = require('fs');
const path = require('path');

const shared = {
  db: null,
  dbPath: null,
  crmApi: null,
  workApi: null,
  contractsApi: null,
  persistTimer: null,
};

const PERSIST_DELAY_MS = 400;

function database() {
  if (!shared.db) throw new Error('Database is not initialized');
  return shared.db;
}

function databasePath() {
  return shared.dbPath;
}

function setDatabase(databaseHandle, filePath) {
  shared.db = databaseHandle;
  shared.dbPath = filePath;
}

function crmApi() {
  return shared.crmApi;
}

function setCrmApi(api) {
  shared.crmApi = api;
}

function workApi() {
  return shared.workApi;
}

function setWorkApi(api) {
  shared.workApi = api;
}

function contractsApi() {
  return shared.contractsApi;
}

function setContractsApi(api) {
  shared.contractsApi = api;
}

function normalizeCustomerName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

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
  const stmt = database().prepare(sql);
  if (params.length) stmt.bind(params);
  const rows = [];
  while (stmt.step()) rows.push(stmt.getAsObject());
  stmt.free();
  return rows;
}

function assertDb() {
  if (!shared.db || !shared.dbPath) throw new Error('Database is not initialized');
}

function writeDatabaseFile() {
  assertDb();
  const buffer = Buffer.from(shared.db.export());
  fs.mkdirSync(path.dirname(shared.dbPath), { recursive: true });
  const tempPath = `${shared.dbPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempPath, buffer);
  fs.renameSync(tempPath, shared.dbPath);
  return { path: shared.dbPath, bytes: buffer.length };
}

function flushPersist() {
  if (shared.persistTimer) {
    clearTimeout(shared.persistTimer);
    shared.persistTimer = null;
  }
  return writeDatabaseFile();
}

function schedulePersist() {
  assertDb();
  if (shared.persistTimer) clearTimeout(shared.persistTimer);
  shared.persistTimer = setTimeout(() => {
    shared.persistTimer = null;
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
  return rowsFrom(database().exec('SELECT last_insert_rowid() AS id'))[0].id;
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
  database().run(
    `INSERT INTO audit_events (entity_type, entity_id, action, detail, created_at)
     VALUES (?, ?, ?, ?, datetime('now'))`,
    [entityType, entityId == null ? null : Number(entityId), action, String(detail || '')]
  );
}

function columnNames(table) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) throw new Error('Invalid table name');
  return rowsFrom(database().exec(`PRAGMA table_info(${table})`)).map((column) => column.name);
}

function ensureColumn(table, column, ddlType) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(column)) throw new Error('Invalid column name');
  if (!columnNames(table).includes(column)) {
    database().run(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddlType}`);
    return true;
  }
  return false;
}

module.exports = {
  database,
  databasePath,
  setDatabase,
  crmApi,
  setCrmApi,
  workApi,
  setWorkApi,
  contractsApi,
  setContractsApi,
  normalizeCustomerName,
  rowsFrom,
  queryAll,
  assertDb,
  flushPersist,
  persist,
  lastId,
  money,
  today,
  currentYear,
  audit,
  columnNames,
  ensureColumn,
};
