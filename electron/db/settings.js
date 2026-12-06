const core = require('./core');
const fs = require('fs');
const path = require('path');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;


function getDatabasePath() {
  return core.databasePath();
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

module.exports = {
  getDatabasePath,
  sameFilePath,
  linkedDatabaseRow,
  listLinkedDatabases,
  externalConnection,
  linkDatabase,
  unlinkDatabase,
  writeBooksCopy,
  backupLinkedDatabase,
  backupAllLinkedDatabases,
};
