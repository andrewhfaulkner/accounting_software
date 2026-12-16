'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const db = require('../electron/db');
const secrets = require('../electron/secrets');
const personal = require('../electron/personal-backup');
const azure = require('../electron/azure');
const azureBooks = require('../electron/azure-books');
const box = require('../backup/versa-backup-box');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function listenFetch(serverUrl) {
  return async (url, options = {}) => {
    const target = new URL(url);
    const body = options.body ? Buffer.from(options.body) : null;
    return new Promise((resolve, reject) => {
      const req = http.request({
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: options.method || 'GET',
        headers: options.headers || {},
      }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const bytes = Buffer.concat(chunks);
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            arrayBuffer: async () => bytes,
            text: async () => bytes.toString('utf8'),
          });
        });
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  };
}

async function main() {
  assert(personal.normalizePersonalUrl('https://backup.example/versa/') === 'https://backup.example/versa', 'https address was not kept');
  assert(personal.normalizePersonalUrl('http://127.0.0.1:8787') === 'http://127.0.0.1:8787', 'localhost http was rejected');
  let rejected = false;
  try { personal.normalizePersonalUrl('http://backup.example'); } catch (error) { rejected = /HTTPS/.test(error.message); }
  assert(rejected, 'plain http off localhost was accepted');
  rejected = false;
  try { personal.normalizePersonalUrl('https://user:secret@backup.example'); } catch (error) { rejected = /token/.test(error.message); }
  assert(rejected, 'token in the address was accepted');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'versa-personal-'));
  await db.initDatabase(dir);
  const books = db.getDatabasePath();
  assert(path.basename(books) === 'ledger-local.sqlite', 'books moved off the local sqlite file');
  const customer = db.createCustomer({ name: 'Personal Backup Co', email: 'p@example.com' });
  const saved = db.backupCompanyFile(dir);
  const token = 'personal-token-not-in-books';
  secrets.writeSecret(dir, { personalToken: token }, null);
  assert(!fs.readFileSync(books).includes(Buffer.from(token)), 'personal token leaked into the books file');

  const snapDir = path.join(dir, 'box');
  const started = await box.start({ dir: snapDir, port: 0, host: '127.0.0.1', token, cert: '', key: '' });
  const fetchImpl = listenFetch(started.url);
  db.setPersonalBackup({ url: started.url, enabled: true });
  const uploaded = await personal.uploadSnapshot({
    baseUrl: started.url,
    filePath: saved.path,
    token,
    fetchImpl,
  });
  assert(uploaded.fileName === path.basename(saved.path), 'upload did not use the timestamped sqlite name');
  assert(fs.existsSync(path.join(snapDir, uploaded.fileName)), 'backup box did not store the snapshot');

  db.createCustomer({ name: 'After personal backup', email: 'after@example.com' });
  db.flushPersist();
  const downloaded = await personal.downloadLatest({ baseUrl: started.url, token, fetchImpl });
  const restorePath = path.join(dir, 'from-personal.sqlite');
  fs.writeFileSync(restorePath, downloaded.bytes);
  const restored = await db.restoreCompanyFile(restorePath);
  const names = db.listCustomers({}).map((row) => row.name);
  assert(names.includes(customer.name), 'personal restore dropped the backed-up customer');
  assert(!names.includes('After personal backup'), 'personal restore kept edits made after the backup');
  assert(fs.existsSync(restored.safety), 'personal restore did not write a safety copy');

  const denied = await fetchImpl(personal.joinBackupUrl(started.url, 'latest'), { method: 'GET', headers: {} });
  assert(denied.status === 401, 'backup box accepted a download without the token');

  started.server.close();

  const listed = await azure.listSqliteBlobs({
    account: 'VersaBooksAcct',
    container: 'Books-Backup',
    token: 'blob-access-token',
    fetchImpl: async (url, options) => {
      assert(String(url).includes('restype=container'), 'azure list did not ask for the container');
      assert(options.headers.Authorization === 'Bearer blob-access-token', 'azure list dropped the bearer token');
      return {
        ok: true,
        status: 200,
        text: async () => '<EnumerationResults><Blobs><Blob><Name>versa/ledger-local-2026-01-01T00-00-00-000Z.sqlite</Name></Blob><Blob><Name>versa/ledger-local-2026-12-15T00-00-00-000Z.sqlite</Name></Blob></Blobs></EnumerationResults>',
      };
    },
  });
  assert(listed.latest === 'versa/ledger-local-2026-12-15T00-00-00-000Z.sqlite', 'azure restore did not pick the newest snapshot');

  const sqliteBytes = fs.readFileSync(db.getDatabasePath());
  const downloadedAzure = await azureBooks.downloadLatestBackup({
    booksPath: db.getDatabasePath(),
    account: 'VersaBooksAcct',
    container: 'Books-Backup',
    token: 'blob-access-token',
    fetchImpl: async (url) => {
      if (String(url).includes('comp=list')) {
        return {
          ok: true,
          status: 200,
          text: async () => `<EnumerationResults><Blobs><Blob><Name>${listed.latest}</Name></Blob></Blobs></EnumerationResults>`,
        };
      }
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => sqliteBytes,
        text: async () => sqliteBytes.toString('utf8'),
      };
    },
  });
  assert(downloadedAzure.bytes.subarray(0, 15).toString() === 'SQLite format 3', 'azure download was not the sqlite books');
  assert(db.getDatabasePath() === books, 'azure download moved the open books');

  let shareRejected = false;
  try {
    await db.restoreCompanyFile('\\\\fileserver\\books\\ledger-local.sqlite');
  } catch (error) {
    shareRejected = /network share/.test(error.message);
  }
  assert(shareRejected, 'restore from a network share was allowed');

  console.log(JSON.stringify({ ok: true, uploaded: uploaded.fileName, azure: listed.latest }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
