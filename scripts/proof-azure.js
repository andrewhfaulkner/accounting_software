const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../electron/db');
const secrets = require('../electron/secrets');
const azure = require('../electron/azure');
const azureBooks = require('../electron/azure-books');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function fakeJwt(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `eyJhbGciOiJub25lIn0.${body}.sig`;
}

async function main() {
  azure.resetSignInState();
  const parsed = azure.parseConnector('ODBC Driver 18 for SQL Server;Database=books');
  assert(parsed.driver === 'ODBC Driver 18 for SQL Server', 'driver was not parsed');
  assert(parsed.database === 'books', 'database was not parsed');
  const braced = azure.parseConnector('Driver={ODBC Driver 18 for SQL Server};Initial Catalog=VerseBooks');
  assert(braced.database === 'VerseBooks', 'initial catalog was not parsed');
  const plan = azure.planSqlConnection({
    url: 'https://contoso.database.windows.net/extra',
    port: 1433,
    connector: 'ODBC Driver 18 for SQL Server;Database=books',
  });
  assert(plan.azure === true, 'azure host was not recognized');
  assert(plan.host === 'contoso.database.windows.net', 'host was not the server name');
  assert(plan.ledger === 'sqlite', 'azure plan moved the ledger');
  assert(azure.planSqlConnection({ url: 'db.example.com', port: 5432, connector: 'postgres' }).azure === false, 'postgres was treated as azure sql');

  let seenConfig = null;
  const opened = await azureBooks.openLinkedSql({
    link: { db_url: 'contoso.database.windows.net', port: 1433, connector: 'ODBC Driver 18 for SQL Server;Database=books' },
    booksPath: path.join(os.tmpdir(), 'ledger-local.sqlite'),
    token: 'sql-access-token',
    connectImpl: async (config) => {
      seenConfig = config;
      return { database: 'books' };
    },
  });
  assert(seenConfig.server === 'contoso.database.windows.net', 'sql server was not the host');
  assert(seenConfig.options.port === 1433, 'sql port was not used');
  assert(seenConfig.options.database === 'books', 'sql database was not the connector database');
  assert(seenConfig.options.encrypt === true, 'azure sql encryption was off');
  assert(seenConfig.authentication.type === 'azure-active-directory-access-token', 'sql auth did not use the azure token');
  assert(seenConfig.authentication.options.token === 'sql-access-token', 'sql token was not passed');
  assert(seenConfig.options.appName.includes('ODBC Driver 18'), 'driver name was not used');
  assert(!JSON.stringify(seenConfig.options).includes('ledger-local.sqlite'), 'sql config included the books file');
  assert(opened.info.database === 'books', 'connection did not report the database');
  assert(opened.booksPath.endsWith('ledger-local.sqlite'), 'connection changed the books path');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'versa-azure-'));
  await db.initDatabase(dir);
  const booksBefore = db.getDatabasePath();
  assert(path.basename(booksBefore).toLowerCase() === 'ledger-local.sqlite', 'working books are not the local sqlite file');
  const savedSettings = db.setAzureSettings({
    tenant: '',
    clientId: '',
    storageAccount: '',
    container: '',
    backupEnabled: false,
  });
  assert(savedSettings.azure_tenant === '', 'tenant was not left empty');
  assert(savedSettings.azure_client_id === '', 'client id was not left empty');
  assert(savedSettings.azure_storage_account === '', 'storage account was not left empty');
  assert(savedSettings.azure_container === '', 'container was not left empty');
  assert(Number(savedSettings.azure_backup_enabled) === 0, 'blob upload was enabled by default');
  let rejected = false;
  try {
    db.setAzureSettings({ tenant: '', clientId: '', storageAccount: '', container: '', backupEnabled: true });
  } catch (error) {
    rejected = /storage account/i.test(error.message);
  }
  assert(rejected, 'empty blob settings were accepted');
  const copyPath = path.join(dir, 'copy.sqlite');
  fs.writeFileSync(copyPath, '');
  const linked = db.linkDatabase({ name: 'File copy', path: copyPath, url: 'db.example.com', port: 5432, connector: 'postgres' });
  assert(db.getDatabasePath() === booksBefore, 'linking a database moved the open books');

  const calls = [];
  const tenant = '11111111-1111-1111-1111-111111111111';
  const clientId = '22222222-2222-2222-2222-222222222222';
  const refresh = 'refresh-token-not-in-books';
  await azure.beginSignIn({
    tenant,
    clientId,
    dir,
    safeStorage: null,
    minWaitMs: 0,
    fetchImpl: async (url, options) => {
      const body = String(options.body);
      calls.push({ url, body });
      if (url.endsWith('/devicecode')) {
        return {
          ok: true,
          json: async () => ({
            user_code: 'ABCD-EFGH',
            device_code: 'device-code-secret',
            verification_uri: 'https://microsoft.com/devicelogin',
            interval: 5,
            message: 'Enter the code',
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          access_token: 'access-token-not-in-books',
          refresh_token: refresh,
          expires_in: 3600,
          id_token: fakeJwt({ preferred_username: 'owner@contoso.com' }),
        }),
      };
    },
  });
  let status = azure.publicStatus(dir, null);
  for (let i = 0; i < 50 && !status.signedIn; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    status = azure.publicStatus(dir, null);
  }
  assert(calls[0] && !calls[0].body.includes('client_secret'), 'device code sent a client secret');
  assert(!calls[0].body.includes('device-code-secret'), 'device code request echoed the device code');
  assert(status.signedIn === true, 'sign-in did not store a session');
  assert(status.account === 'owner@contoso.com', 'signed-in account was not read from the id token');
  const shown = JSON.stringify(status);
  assert(!shown.includes(refresh), 'status included the refresh token');
  assert(!shown.includes('device-code-secret'), 'status included the device code');
  assert(!shown.includes('access-token-not-in-books'), 'status included the access token');
  const sqlite = fs.readFileSync(path.join(dir, 'ledger-local.sqlite'));
  assert(!sqlite.includes(Buffer.from(refresh)), 'refresh token leaked into the books file');
  assert(!sqlite.includes(Buffer.from('access-token-not-in-books')), 'access token leaked into the books file');
  assert(db.getDatabasePath() === booksBefore, 'sign-in moved the open books');

  const backupFile = path.join(dir, 'ledger-local-stamp.sqlite');
  fs.writeFileSync(backupFile, Buffer.concat([Buffer.from('SQLite format 3'), Buffer.alloc(8)]));
  let upload = null;
  const uploaded = await azureBooks.uploadBackupFile({
    filePath: backupFile,
    booksPath: booksBefore,
    account: 'VersaBooksAcct',
    container: 'Books-Backup',
    token: 'blob-access-token',
    fetchImpl: async (url, options) => {
      upload = { url, headers: options.headers, body: Buffer.from(options.body) };
      return { ok: true, status: 201, text: async () => '' };
    },
  });
  assert(upload.url === 'https://versabooksacct.blob.core.windows.net/books-backup/versa/ledger-local-stamp.sqlite', 'blob url was not account/container/file');
  assert(upload.headers.Authorization === 'Bearer blob-access-token', 'blob upload did not use the bearer token');
  assert(upload.headers['x-ms-blob-type'] === 'BlockBlob', 'blob type was not set');
  assert(!upload.headers['x-ms-date'], 'blob upload used a shared key header');
  assert(upload.body.subarray(0, 15).toString() === 'SQLite format 3', 'blob body was not the sqlite books');
  assert(uploaded.blobName === 'versa/ledger-local-stamp.sqlite', 'blob name was not returned');
  assert(!JSON.stringify(uploaded).includes('blob-access-token'), 'upload result included the token');
  assert(db.getDatabasePath() === booksBefore, 'blob upload moved the open books');

  db.markLinkedConnection(linked.id, { ok: true, driver: parsed.driver, database: 'books' });
  const link = db.listLinkedDatabases()[0];
  assert(link.path === copyPath, 'azure connection rewrote the linked file path');
  assert(link.azure_database === 'books', 'connected database was not stored');
  assert(db.getDatabasePath() === booksBefore, 'marking a connection moved the open books');

  assert(secrets.readSecret(dir, null).azure.refreshToken === refresh, 'refresh token was not stored locally');
  console.log(JSON.stringify({
    ok: true,
    books: path.basename(db.getDatabasePath()),
    empty: {
      tenant: savedSettings.azure_tenant,
      clientId: savedSettings.azure_client_id,
      storageAccount: savedSettings.azure_storage_account,
      container: savedSettings.azure_container,
    },
  }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
