const core = require('./core');
const fs = require('fs');
const path = require('path');
const azure = require('../azure');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;


function getDatabasePath() {
  return core.databasePath();
}

function sameFilePath(left, right) {
  return path.resolve(String(left || '')).toLowerCase() === path.resolve(String(right || '')).toLowerCase();
}

function isNetworkSharePath(filePath) {
  const text = String(filePath || '');
  return text.startsWith('\\\\') || text.startsWith('//') || /^smb:/i.test(text) || /^file:\/\//i.test(text);
}

function assertLocalBooksFile(filePath) {
  if (isNetworkSharePath(filePath)) {
    throw new Error('Versa keeps the books in a local SQLite file. Do not open that file over a network share.');
  }
}

const LINKED_DATABASE_COLUMNS = 'id, name, path, db_url, port, connector, created_at, last_backup_at, azure_driver, azure_database, azure_connected_at, azure_last_error';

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
  if (sameFilePath(dest, core.databasePath())) throw new Error('That file is the open books. Choose a different database.');
  if (fs.existsSync(dest) && fs.statSync(dest).isDirectory()) throw new Error('Choose a database file, not a folder.');
  const connection = externalConnection({ url, port, connector });
  const label = String(name || '').trim() || path.basename(dest);
  const existing = queryAll(`SELECT id FROM linked_databases WHERE lower(path) = lower(?)`, [dest]);
  if (existing.length) throw new Error('That database is already linked.');
  core.database().run(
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

function markLinkedConnection(id, { ok, driver = '', database = '', error = '' } = {}) {
  assertDb();
  const link = linkedDatabaseRow(id);
  if (!link) throw new Error('Linked database not found');
  const books = core.databasePath();
  if (ok) {
    core.database().run(
      `UPDATE linked_databases SET azure_driver = ?, azure_database = ?, azure_connected_at = datetime('now'), azure_last_error = '' WHERE id = ?`,
      [String(driver || '').slice(0, 200), String(database || '').slice(0, 128), link.id]
    );
    audit('linked_database', link.id, 'azure_sql_connected', String(database || ''));
  } else {
    core.database().run(
      `UPDATE linked_databases SET azure_last_error = ? WHERE id = ?`,
      [String(error || 'Azure SQL connection failed').slice(0, 400), link.id]
    );
  }
  persist();
  if (core.databasePath() !== books) throw new Error('The open books must stay in the local SQLite file.');
  const saved = linkedDatabaseRow(link.id);
  if (saved.path !== link.path) throw new Error('The open books must stay in the local SQLite file.');
  return saved;
}

function unlinkDatabase(id) {
  assertDb();
  const link = linkedDatabaseRow(id);
  if (!link) throw new Error('Linked database not found');
  core.database().run(`DELETE FROM linked_databases WHERE id = ?`, [link.id]);
  audit('linked_database', link.id, 'unlinked', link.path);
  persist();
  return { id: link.id, path: link.path };
}

function writeBooksCopy(dest) {
  assertDb();
  const buffer = Buffer.from(core.database().export());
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
  if (sameFilePath(dest, core.databasePath())) throw new Error('That file is the open books. Choose a different database.');
  const previous = link.last_backup_at || null;
  core.database().run(`UPDATE linked_databases SET last_backup_at = datetime('now') WHERE id = ?`, [link.id]);
  audit('linked_database', link.id, 'backed_up', dest);
  flushPersist();
  try {
    writeBooksCopy(dest);
  } catch (error) {
    core.database().run(`UPDATE linked_databases SET last_backup_at = ? WHERE id = ?`, [previous, link.id]);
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

function ensureBackupState() {
  core.database().run(`
    CREATE TABLE IF NOT EXISTS backup_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      last_local_backup_at TEXT,
      last_local_backup_path TEXT,
      remote_enabled INTEGER NOT NULL DEFAULT 0,
      remote_kind TEXT NOT NULL DEFAULT '',
      remote_target TEXT NOT NULL DEFAULT '',
      remote_last_success_at TEXT,
      remote_last_error TEXT NOT NULL DEFAULT ''
    );
  `);
  ensureColumn('backup_state', 'azure_tenant', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('backup_state', 'azure_client_id', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('backup_state', 'azure_storage_account', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('backup_state', 'azure_container', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('backup_state', 'azure_backup_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('backup_state', 'azure_last_success_at', 'TEXT');
  ensureColumn('backup_state', 'azure_last_error', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('backup_state', 'personal_url', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('backup_state', 'personal_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('backup_state', 'personal_last_success_at', 'TEXT');
  ensureColumn('backup_state', 'personal_last_error', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('backup_state', 'last_backup_target', "TEXT NOT NULL DEFAULT ''");
  core.database().run(`INSERT OR IGNORE INTO backup_state (id) VALUES (1)`);
}

function backupState() {
  assertDb();
  ensureBackupState();
  return (
    queryAll(
      `SELECT last_local_backup_at, last_local_backup_path, remote_enabled, remote_kind, remote_target,
              remote_last_success_at, remote_last_error, azure_tenant, azure_client_id,
              azure_storage_account, azure_container, azure_backup_enabled, azure_last_success_at, azure_last_error,
              personal_url, personal_enabled, personal_last_success_at, personal_last_error, last_backup_target
       FROM backup_state WHERE id = 1`
    )[0] || null
  );
}

function backupCompanyFile(destDir) {
  assertDb();
  flushPersist();
  const dir = String(destDir || '').trim()
    ? path.resolve(String(destDir))
    : path.dirname(core.databasePath());
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new Error('Choose a folder for the backup');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dest = path.join(dir, `ledger-local-${stamp}.sqlite`);
  writeBooksCopy(dest);
  ensureBackupState();
  core.database().run(
    `UPDATE backup_state SET last_local_backup_at = datetime('now'), last_local_backup_path = ? WHERE id = 1`,
    [dest]
  );
  audit('backup', 1, 'local', dest);
  flushPersist();
  return { path: dest, ...backupState() };
}

async function restoreCompanyFile(filePath) {
  assertDb();
  flushPersist();
  assertLocalBooksFile(filePath);
  assertLocalBooksFile(core.databasePath());
  const chosen = path.resolve(String(filePath || ''));
  if (!fs.existsSync(chosen) || !fs.statSync(chosen).isFile()) throw new Error('Backup file not found');
  const bytes = fs.readFileSync(chosen);
  if (bytes.subarray(0, 15).toString() !== 'SQLite format 3') {
    throw new Error('Choose a Versa SQLite backup. Close other copies of Versa before restoring.');
  }
  const current = core.databasePath();
  if (sameFilePath(chosen, current)) throw new Error('That file is already the open books.');
  const safety = `${current}.before-restore-${Date.now()}`;
  fs.copyFileSync(current, safety);
  fs.copyFileSync(chosen, current);
  const initSqlJs = require('sql.js');
  const SQL = await initSqlJs({
    locateFile: (file) => path.join(__dirname, '..', '..', 'node_modules', 'sql.js', 'dist', file),
  });
  core.setDatabase(new SQL.Database(fs.readFileSync(current)), current);
  require('./schema').migrate();
  audit('backup', 1, 'restored', chosen);
  flushPersist();
  return { path: current, safety, bytes: bytes.length };
}

function setRemoteMeta({ enabled = false, kind = '', target = '' } = {}) {
  assertDb();
  ensureBackupState();
  const mode = String(kind || '').toLowerCase();
  if (enabled && mode !== 'folder' && mode !== 'https') throw new Error('Remote backup uses a folder or an HTTPS address');
  const destination = String(target || '').trim();
  if (enabled && !destination) throw new Error('Enter a folder or an HTTPS address');
  if (enabled && mode === 'https' && !/^https:\/\//i.test(destination)) {
    throw new Error('Remote upload address must start with https://');
  }
  core.database().run(
    `UPDATE backup_state SET remote_enabled=?, remote_kind=?, remote_target=?, remote_last_error='' WHERE id=1`,
    [enabled ? 1 : 0, enabled ? mode : '', enabled ? destination : '']
  );
  audit('backup', 1, enabled ? 'remote_on' : 'remote_off', enabled ? destination : '');
  flushPersist();
  return backupState();
}

function setAzureSettings({ tenant = '', clientId = '', storageAccount = '', container = '', backupEnabled = false } = {}) {
  assertDb();
  ensureBackupState();
  const azureTenant = azure.normalizeTenant(tenant);
  const azureClientId = azure.normalizeClientId(clientId);
  const account = azure.normalizeStorageAccount(storageAccount);
  const blobContainer = azure.normalizeContainer(container);
  const enabled = !!backupEnabled;
  if (enabled && (!account || !blobContainer)) throw new Error('Enter a storage account and a blob container.');
  if (enabled && (!azureTenant || !azureClientId)) throw new Error('Enter a tenant ID and an application (client) ID.');
  const books = core.databasePath();
  core.database().run(
    `UPDATE backup_state
     SET azure_tenant = ?, azure_client_id = ?, azure_storage_account = ?, azure_container = ?, azure_backup_enabled = ?, azure_last_error = ''
     WHERE id = 1`,
    [azureTenant, azureClientId, account, blobContainer, enabled ? 1 : 0]
  );
  audit('backup', 1, enabled ? 'azure_on' : 'azure_off', account && blobContainer ? `${account}/${blobContainer}` : '');
  flushPersist();
  if (core.databasePath() !== books) throw new Error('The open books must stay in the local SQLite file.');
  return backupState();
}

function recordAzureBackup({ ok, error = '' } = {}) {
  assertDb();
  ensureBackupState();
  if (ok) {
    core.database().run(
      `UPDATE backup_state SET azure_last_success_at = datetime('now'), azure_last_error = '' WHERE id = 1`
    );
  } else {
    core.database().run(
      `UPDATE backup_state SET azure_last_error = ? WHERE id = 1`,
      [String(error || 'Azure backup failed').slice(0, 400)]
    );
  }
  flushPersist();
  return backupState();
}

function setPersonalBackup({ url = '', enabled = false } = {}) {
  assertDb();
  ensureBackupState();
  const personal = require('../personal-backup');
  const address = personal.normalizePersonalUrl(url);
  const on = !!enabled && !!address;
  if (enabled && !address) throw new Error('Enter a personal backup HTTPS address.');
  core.database().run(
    `UPDATE backup_state SET personal_url = ?, personal_enabled = ?, personal_last_error = '' WHERE id = 1`,
    [address, on ? 1 : 0]
  );
  audit('backup', 1, on ? 'personal_on' : 'personal_off', address);
  flushPersist();
  return backupState();
}

function recordPersonalBackup({ ok, error = '' } = {}) {
  assertDb();
  ensureBackupState();
  if (ok) {
    core.database().run(
      `UPDATE backup_state SET personal_last_success_at = datetime('now'), personal_last_error = '' WHERE id = 1`
    );
  } else {
    core.database().run(
      `UPDATE backup_state SET personal_last_error = ? WHERE id = 1`,
      [String(error || 'Personal backup failed').slice(0, 400)]
    );
  }
  flushPersist();
  return backupState();
}

function recordBackupTarget(target) {
  assertDb();
  ensureBackupState();
  const label = String(target || 'local').slice(0, 40);
  core.database().run(`UPDATE backup_state SET last_backup_target = ? WHERE id = 1`, [label]);
  flushPersist();
  return backupState();
}

function backupTargetLabel(state) {
  const target = String((state && state.last_backup_target) || '');
  if (target === 'both') return 'Azure and personal';
  if (target === 'azure') return 'Azure';
  if (target === 'personal') return 'personal';
  if (state && state.last_local_backup_at) return 'local';
  return '';
}

function recordRemoteResult({ ok, error = '' } = {}) {
  assertDb();
  ensureBackupState();
  if (ok) {
    core.database().run(
      `UPDATE backup_state SET remote_last_success_at=datetime('now'), remote_last_error='' WHERE id=1`
    );
  } else {
    core.database().run(`UPDATE backup_state SET remote_last_error=? WHERE id=1`, [String(error || 'Remote backup failed')]);
  }
  flushPersist();
  return backupState();
}

module.exports = {
  getDatabasePath,
  sameFilePath,
  isNetworkSharePath,
  assertLocalBooksFile,
  linkedDatabaseRow,
  listLinkedDatabases,
  externalConnection,
  linkDatabase,
  markLinkedConnection,
  unlinkDatabase,
  writeBooksCopy,
  backupLinkedDatabase,
  backupAllLinkedDatabases,
  backupState,
  backupCompanyFile,
  restoreCompanyFile,
  setRemoteMeta,
  setAzureSettings,
  recordAzureBackup,
  setPersonalBackup,
  recordPersonalBackup,
  recordBackupTarget,
  backupTargetLabel,
  recordRemoteResult,
};
