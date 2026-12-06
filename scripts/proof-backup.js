const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../electron/db');
const secrets = require('../electron/secrets');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'versa-backup-'));
  await db.initDatabase(dir);
  const customer = db.createCustomer({ name: "O'Brien Backup", email: 'b@example.com' });
  const backupDir = path.join(dir, 'copies');
  fs.mkdirSync(backupDir);
  const saved = db.backupCompanyFile(backupDir);
  assert(fs.existsSync(saved.path), 'backup file missing');
  assert(saved.path.endsWith('.sqlite'), 'backup is not a sqlite file');
  db.createCustomer({ name: 'After backup', email: 'after@example.com' });
  db.flushPersist();
  const restored = await db.restoreCompanyFile(saved.path);
  assert(fs.existsSync(restored.safety), 'safety copy missing');
  const names = db.listCustomers({}).map((row) => row.name);
  assert(names.includes(customer.name), 'restore dropped the original customer');
  assert(!names.includes('After backup'), 'restore kept edits made after the backup');

  const key = secrets.readKey(dir, null);
  const sealed = secrets.encryptSnapshot(Buffer.from('SQLite format 3 proof'), key);
  const opened = secrets.decryptSnapshot(sealed, key).toString();
  assert(opened.startsWith('SQLite format 3'), 'encrypted snapshot did not round-trip');
  const secret = secrets.readSecret(dir, null);
  secrets.writeSecret(dir, { token: 'not-in-sqlite' }, null);
  assert(secrets.readSecret(dir, null).token === 'not-in-sqlite', 'token was not stored');
  const sqlite = fs.readFileSync(path.join(dir, 'ledger-local.sqlite'));
  assert(!sqlite.includes(Buffer.from('not-in-sqlite')), 'token leaked into the database file');
  assert(secret && typeof secret === 'object', 'secret reader failed before a token existed');
  console.log(JSON.stringify({ ok: true, backup: path.basename(saved.path) }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
