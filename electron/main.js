const { app, BrowserWindow, ipcMain, dialog, Menu, shell, safeStorage } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('./books-client');
const localApi = require('./local-api');
const secrets = require('./secrets');
const azure = require('./azure');
const azureBooks = require('./azure-books');
const personalBackup = require('./personal-backup');
const updates = require('./updates');
const { appUserModelId } = require('./app-id');

// The window and installer say Versa. Books stay in the folder Electron already used
// for this package so a rename does not open an empty database.
function keepExistingBooksFolder() {
  const fileName = 'ledger-local.sqlite';
  const appData = app.getPath('appData');
  const candidates = ['ledger-local', 'Ledger Local', 'Versa'].map((name) => path.join(appData, name));
  const existing = candidates.find((dir) => fs.existsSync(path.join(dir, fileName)));
  app.setPath('userData', existing || path.join(appData, 'ledger-local'));
}
keepExistingBooksFolder();

let localApiHandle = null;
let booksPath = path.join(app.getPath('userData'), 'ledger-local.sqlite');

// Windows ties the taskbar button to the Versa shortcut when this matches
// build.appId. The packaged package.json drops the build field, so a missing
// id uses com.ledgerlocal.app instead of crashing at launch.
if (process.platform === 'win32') {
  app.setAppUserModelId(appUserModelId(require('../package.json')));
}

function windowIconPath() {
  const candidates = [
    path.join(process.resourcesPath || '', 'icon.ico'),
    path.join(__dirname, '..', 'build', 'icon.ico'),
  ];
  return candidates.find((candidate) => candidate && fs.existsSync(candidate));
}

function remoteStatus(state) {
  if (!state || !Number(state.remote_enabled)) return 'Local only';
  if (state.remote_last_error) return `Remote backup failed — ${state.remote_last_error}`;
  if (state.remote_last_success_at) return `Remote backup enabled — last success ${state.remote_last_success_at}`;
  return 'Remote backup enabled — not run yet';
}

async function backupView() {
  const state = await db.backupState();
  let hasToken = false;
  let hasPersonalToken = false;
  let azureSignIn = { phase: 'idle', signedIn: false, account: '', userCode: '', verificationUri: '', message: '', error: '' };
  try {
    const stored = secrets.readSecret(app.getPath('userData'), safeStorage);
    hasToken = !!stored.token;
    hasPersonalToken = !!stored.personalToken;
  } catch (_) {}
  try {
    azureSignIn = azure.publicStatus(app.getPath('userData'), safeStorage);
  } catch (_) {}
  return {
    ...state,
    remote_enabled: Number(state.remote_enabled) === 1,
    has_token: hasToken,
    status_label: remoteStatus(state),
    azure_backup_enabled: Number(state.azure_backup_enabled) === 1,
    personal_enabled: Number(state.personal_enabled) === 1,
    has_personal_token: hasPersonalToken,
    backup_target_label: db.backupTargetLabel(state),
    azure_signed_in: !!azureSignIn.signedIn,
    azure_account: azureSignIn.account || '',
    azure_sign_in: {
      phase: azureSignIn.phase || 'idle',
      userCode: azureSignIn.userCode || '',
      verificationUri: azureSignIn.verificationUri || '',
      message: azureSignIn.message || '',
      error: azureSignIn.error || '',
    },
  };
}

async function uploadAzureBooks(filePath) {
  const state = await db.backupState();
  if (!Number(state.azure_backup_enabled)) return { skipped: true };
  try {
    const token = await azure.accessToken({
      dir: app.getPath('userData'),
      safeStorage,
      scope: azure.STORAGE_SCOPE,
      tenant: state.azure_tenant,
      clientId: state.azure_client_id,
    });
    const uploaded = await azureBooks.uploadBackupFile({
      filePath,
      booksPath: db.getDatabasePath(),
      account: state.azure_storage_account,
      container: state.azure_container,
      token,
    });
    await db.recordAzureBackup({ ok: true });
    return { ok: true, account: uploaded.account, container: uploaded.container, blob: uploaded.blobName };
  } catch (error) {
    const message = error.message || 'Azure backup failed';
    try { await db.recordAzureBackup({ ok: false, error: message }); } catch (_) {}
    return { ok: false, error: message };
  }
}

async function connectAzureLink(link) {
  const books = db.getDatabasePath();
  const state = await db.backupState();
  const token = await azure.accessToken({
    dir: app.getPath('userData'),
    safeStorage,
    scope: azure.SQL_SCOPE,
    tenant: state.azure_tenant,
    clientId: state.azure_client_id,
  });
  const opened = await azureBooks.openLinkedSql({ link, booksPath: books, token });
  if (db.getDatabasePath() !== books) throw new Error('The open books must stay in the local SQLite file.');
  return opened;
}

function personalToken() {
  try {
    return String(secrets.readSecret(app.getPath('userData'), safeStorage).personalToken || '');
  } catch (_) {
    return '';
  }
}

async function uploadPersonalSnapshot(filePath) {
  const state = await db.backupState();
  if (!Number(state.personal_enabled) || !state.personal_url) return { skipped: true };
  try {
    const uploaded = await personalBackup.uploadSnapshot({
      baseUrl: state.personal_url,
      filePath,
      token: personalToken(),
    });
    await db.recordPersonalBackup({ ok: true });
    return { ok: true, fileName: uploaded.fileName, url: uploaded.url };
  } catch (error) {
    const message = reachError(error, 'Versa could not upload the snapshot to the personal backup address.');
    try { await db.recordPersonalBackup({ ok: false, error: message }); } catch (_) {}
    return { ok: false, error: message };
  }
}

function writeRestoreTemp(bytes, label) {
  if (!bytes || bytes.subarray(0, 15).toString() !== 'SQLite format 3') {
    throw new Error('That download is not a Versa SQLite backup.');
  }
  const dir = path.join(os.tmpdir(), 'versa-restore');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, `${label}-${Date.now()}.sqlite`);
  fs.writeFileSync(dest, bytes);
  return dest;
}

async function downloadAzureRestoreFile() {
  const state = await db.backupState();
  if (!state.azure_storage_account || !state.azure_container) {
    throw new Error('Save an Azure storage account and container before restoring from Azure.');
  }
  try {
    const token = await azure.accessToken({
      dir: app.getPath('userData'),
      safeStorage,
      scope: azure.STORAGE_SCOPE,
      tenant: state.azure_tenant,
      clientId: state.azure_client_id,
    });
    const downloaded = await azureBooks.downloadLatestBackup({
      booksPath: db.getDatabasePath(),
      account: state.azure_storage_account,
      container: state.azure_container,
      token,
    });
    return { path: writeRestoreTemp(downloaded.bytes, 'azure'), blob: downloaded.blobName };
  } catch (error) {
    throw new Error(reachError(error, 'Versa could not download a snapshot from Azure.'));
  }
}

function reachError(error, fallback) {
  const message = String((error && error.message) || fallback);
  if (/fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|certificate|CERT_/i.test(message)) return fallback;
  return message;
}

async function downloadPersonalRestoreFile() {
  const state = await db.backupState();
  if (!state.personal_url) throw new Error('Save a personal backup address before restoring from it.');
  try {
    const downloaded = await personalBackup.downloadLatest({
      baseUrl: state.personal_url,
      token: personalToken(),
    });
    return { path: writeRestoreTemp(downloaded.bytes, 'personal'), url: downloaded.url };
  } catch (error) {
    throw new Error(reachError(error, 'Versa could not download a snapshot from the personal backup address.'));
  }
}

async function uploadRemoteSnapshot(snapshotPath) {
  const state = await db.backupState();
  if (!Number(state.remote_enabled)) return { skipped: true };
  const plain = fs.readFileSync(snapshotPath);
  const key = secrets.readKey(app.getPath('userData'), safeStorage);
  const encrypted = secrets.encryptSnapshot(plain, key);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  try {
    if (state.remote_kind === 'folder') {
      fs.mkdirSync(state.remote_target, { recursive: true });
      const dest = path.join(state.remote_target, `versa-${stamp}.sqlite.enc`);
      fs.writeFileSync(dest, encrypted);
    } else if (state.remote_kind === 'https') {
      const secret = secrets.readSecret(app.getPath('userData'), safeStorage);
      const headers = { 'content-type': 'application/octet-stream' };
      if (secret.token) headers.authorization = `Bearer ${secret.token}`;
      const response = await fetch(state.remote_target, { method: 'PUT', body: encrypted, headers });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
    } else {
      throw new Error('Choose a folder or an HTTPS address');
    }
    await db.recordRemoteResult({ ok: true });
    return { ok: true };
  } catch (error) {
    const message = error.message || 'Remote backup failed';
    await db.recordRemoteResult({ ok: false, error: message });
    return { ok: false, error: message };
  }
}

let mainWindow = null;

function restoreRendererFocus(win = mainWindow) {
  if (!win || win.isDestroyed()) return;
  try {
    if (process.platform === 'win32') {
      win.blur();
      win.focus();
    }
    win.webContents.focus();
  } catch (_) {}
}

function buildAppMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: 'Edit',
        submenu: [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ],
      },
      {
        label: 'View',
        submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { role: 'togglefullscreen' }],
      },
      { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'close' }] },
      {
        label: 'Help',
        submenu: [
          {
            label: 'Check for updates',
            click: () => {
              checkForAppUpdates(true).then((result) => sendUpdateStatus(result)).catch(() => {});
            },
          },
        ],
      },
      {
        label: 'Settings',
        submenu: [
          {
            label: 'Linked databases',
            click: () => {
              if (!mainWindow || mainWindow.isDestroyed()) return;
              mainWindow.webContents.send('navigate', 'settings');
            },
          },
        ],
      },
    ])
  );
}

async function startBooksService() {
  booksPath = path.join(app.getPath('userData'), 'ledger-local.sqlite');
  const started = await localApi.startLocalApi({
    booksPath,
    userData: app.getPath('userData'),
    accessLog: path.join(app.getPath('userData'), 'versa-api-access.log'),
  });
  localApiHandle = started;
  db.connect(started);
}

async function stopBooksService() {
  const handle = localApiHandle;
  localApiHandle = null;
  if (handle && typeof handle.stop === 'function') await handle.stop();
}

async function createWindow() {
  if (!localApiHandle) await startBooksService();
  buildAppMenu();
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1024,
    minHeight: 680,
    show: false,
    title: 'Versa',
    icon: windowIconPath(),
    backgroundColor: '#f3f1ec',
    frame: false,
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  // Keep Edit shortcuts on the application menu, but do not show File, Edit,
  // View, Window, Help, or Settings across the top of the window.
  mainWindow.setMenu(null);
  mainWindow.setMenuBarVisibility(false);
  mainWindow.once('ready-to-show', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.setMenu(null);
    mainWindow.maximize();
    mainWindow.show();
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  const tellMaximized = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('window:maximized', mainWindow.isMaximized());
  };
  mainWindow.on('maximize', tellMaximized);
  mainWindow.on('unmaximize', tellMaximized);
  mainWindow.on('focus', () => {
    try {
      mainWindow.webContents.focus();
    } catch (_) {}
  });
}

function withWindow(fn) {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  fn(mainWindow);
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  return mainWindow.isMaximized();
}

app.whenReady().then(async () => {
  try {
    await createWindow();
    checkForAppUpdates(false);
  } catch (error) {
    const message = error && error.message ? error.message : 'Versa could not start the local books service.';
    try {
      await stopBooksService();
    } catch (_) {}
    dialog.showErrorBox('Versa could not start', message);
    app.quit();
  }
});

function sendUpdateStatus(result) {
  if (!result || !result.message) return;
  const send = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindow.webContents.send('updates:status', result);
  };
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.webContents.isLoading()) mainWindow.webContents.once('did-finish-load', send);
  else send();
}

function checkForAppUpdates(manual) {
  return updates.checkForPortableUpdate({ app, manual, env: process.env }).then((result) => {
    if (!manual && result && result.update) sendUpdateStatus(result);
    return result;
  });
}
let stoppingApi = false;
app.on('before-quit', (event) => {
  if (!localApiHandle || stoppingApi) return;
  event.preventDefault();
  stoppingApi = true;
  stopBooksService()
    .catch(() => {})
    .finally(() => app.quit());
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

function handle(channel, fn) {
  ipcMain.handle(channel, fn);
}

handle('app:version', () => app.getVersion());
handle('updates:check', () => checkForAppUpdates(true));
handle('updates:apply', () => updates.applyPortableUpdate(app, process.env));
handle('window:minimize', () => withWindow((win) => win.minimize()));
handle('window:toggle-maximize', () => withWindow((win) => {
  if (win.isMaximized()) win.unmaximize();
  else win.maximize();
}));
handle('window:close', () => withWindow((win) => win.close()));
handle('window:is-maximized', () => !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized()));

handle('dashboard:get', (_e, year) => db.dashboard(year));
handle('accounts:list', (_e, opts) => db.listAccounts(opts || {}));
handle('accounts:create', (_e, p) => db.createAccount(p));
handle('accounts:update', (_e, id, p) => db.updateAccount(id, p));
handle('journal:list', (_e, f) => db.listJournalEntries(f || {}));
handle('journal:create', (_e, p) => db.createJournalEntry(p));
handle('journal:get', (_e, id) => db.getJournalEntry(id));
handle('reports:pl', (_e, year) => db.profitAndLoss({ year }));
handle('reports:bs', (_e, asOf) => db.balanceSheet({ asOf }));
handle('reports:tb', (_e, year) => db.trialBalance({ year }));
handle('reports:cf', (_e, year) => db.cashFlowSimple({ year }));
handle('customers:list', (_e, f) => db.listCustomers(f || {}));
handle('customers:get', (_e, id) => db.getCustomer(id));
handle('customers:getByAccountNumber', (_e, accountNumber) => db.getCustomerByAccountNumber(accountNumber));
handle('customers:nextAccountNumber', () => db.nextCustomerAccountNumber());
handle('customers:create', (_e, p) => db.createCustomer(p));
handle('customers:update', (_e, id, p) => db.updateCustomer(id, p));
handle('customers:delete', (_e, id) => db.deleteCustomer(id));
handle('workLogs:list', (_e, f) => db.listWorkLogs(f || {}));
handle('workLogs:create', (_e, p) => db.createWorkLog(p || {}));
handle('workLogs:delete', (_e, id) => db.deleteWorkLog(id));
handle('work:members:list', (_e, f) => db.listMembers(f || {}));
handle('work:members:get', (_e, id) => db.getMember(id));
handle('work:members:create', (_e, p) => db.createMember(p || {}));
handle('work:members:update', (_e, id, p) => db.updateMember(id, p || {}));
handle('work:members:delete', (_e, id) => db.deleteMember(id));
handle('work:engagements:list', (_e, f) => db.listEngagements(f || {}));
handle('work:engagements:get', (_e, id) => db.getEngagement(id));
handle('work:engagements:create', (_e, p) => db.createEngagement(p || {}));
handle('work:engagements:update', (_e, id, p) => db.updateEngagement(id, p || {}));
handle('work:engagements:delete', (_e, id) => db.deleteEngagement(id));
handle('work:tasks:list', (_e, f) => db.listTasks(f || {}));
handle('work:tasks:create', (_e, p) => db.createTask(p || {}));
handle('work:tasks:update', (_e, id, p) => db.updateTask(id, p || {}));
handle('work:tasks:delete', (_e, id) => db.deleteTask(id));
handle('work:time:list', (_e, f) => db.listTime(f || {}));
handle('work:time:create', (_e, p) => db.createTime(p || {}));
handle('work:time:update', (_e, id, p) => db.updateTime(id, p || {}));
handle('work:time:approve', (_e, p) => db.approveTime(p || {}));
handle('work:time:delete', (_e, id) => db.deleteTime(id));
handle('work:time:start', (_e, p) => db.startTimer(p || {}));
handle('work:time:stop', (_e, id) => db.stopTimer(id));
handle('work:time:running', () => db.runningTimer());
handle('work:receipt', (_e, p) => db.recordRetainerReceipt(p || {}));
handle('work:recognize', (_e, p) => db.recognizeRetainer(p || {}));
handle('work:passthrough', (_e, p) => db.recordPassThrough(p || {}));
handle('work:draftInvoice', (_e, p) => db.draftWorkInvoice(p || {}));
handle('work:customer', (_e, id, year) => db.customerWork(id, year));
handle('work:profitability', (_e, year) => db.workProfitability(year));
handle('vendors:list', (_e, f) => db.listVendors(f || {}));
handle('vendors:get', (_e, id) => db.getVendor(id));
handle('vendors:create', (_e, p) => db.createVendor(p));
handle('vendors:update', (_e, id, p) => db.updateVendor(id, p));
handle('vendors:delete', (_e, id) => db.deleteVendor(id));
handle('vendors:1099', (_e, year) => db.vendorPayTotals(year));
handle('invoices:list', (_e, f) => db.listInvoices(f || {}));
handle('invoices:get', (_e, id) => db.getInvoice(id));
handle('invoices:create', (_e, p) => db.createInvoice(p));
handle('invoices:update', (_e, id, p) => db.updateInvoice(id, p));
handle('invoices:delete', (_e, id) => db.deleteInvoice(id));
handle('expenses:list', (_e, f) => db.listExpenses(f || {}));
handle('expenses:get', (_e, id) => db.getExpense(id));
handle('expenses:create', (_e, p) => db.createExpense(p));
handle('expenses:update', (_e, id, p) => db.updateExpense(id, p));
handle('expenses:delete', (_e, id) => db.deleteExpense(id));
handle('crm:stages', () => db.crmStages());
handle('crm:summary', (_e, year) => db.crmSummary(year));
handle('crm:match', (_e, p) => db.matchCustomer(p || {}));
handle('crm:duplicates', () => db.findDuplicateCustomers());
handle('crm:products:list', (_e, f) => db.listProducts(f || {}));
handle('crm:products:get', (_e, id) => db.getProduct(id));
handle('crm:products:create', (_e, p) => db.createProduct(p));
handle('crm:products:update', (_e, id, p) => db.updateProduct(id, p));
handle('crm:products:delete', (_e, id) => db.deleteProduct(id));
handle('crm:deals:list', (_e, f) => db.listDeals(f || {}));
handle('crm:deals:get', (_e, id) => db.getDeal(id));
handle('crm:deals:create', (_e, p) => db.createDeal(p));
handle('crm:deals:update', (_e, id, p) => db.updateDeal(id, p));
handle('crm:deals:delete', (_e, id) => db.deleteDeal(id));
handle('crm:deals:convert', (_e, id) => db.convertDealToInvoice(id));
handle('crm:activities:list', (_e, f) => db.listActivities(f || {}));
handle('crm:activities:create', (_e, p) => db.createActivity(p));
handle('crm:activities:update', (_e, id, p) => db.updateActivity(id, p));
handle('crm:activities:complete', (_e, id) => db.completeActivity(id));
handle('crm:activities:delete', (_e, id) => db.deleteActivity(id));
handle('crm:quotes:list', (_e, f) => db.listQuotes(f || {}));
handle('crm:quotes:get', (_e, id) => db.getQuote(id));
handle('crm:quotes:create', (_e, p) => db.createQuote(p));
handle('crm:quotes:update', (_e, id, p) => db.updateQuote(id, p));
handle('crm:quotes:accept', (_e, id) => db.acceptQuote(id));
handle('crm:quotes:decline', (_e, id) => db.declineQuote(id));
handle('crm:import', async () => {
  const XLSX = require('xlsx');
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import customers',
    filters: [{ name: 'Spreadsheets', extensions: ['xlsx', 'xls', 'csv'] }],
    properties: ['openFile'],
  });
  restoreRendererFocus();
  if (result.canceled || !result.filePaths?.[0]) return { canceled: true };
  const workbook = XLSX.readFile(result.filePaths[0]);
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  return { canceled: false, file: result.filePaths[0], ...(await db.importCustomers(rows)) };
});
handle('tax:get', (_e, year) => db.getTaxAccounting(year));
handle('tax:preview', (_e, p) => db.franchisePreview(p?.revenue, p?.cogs, p?.compensation));
handle('tax:updateProfile', (_e, p) => db.updateEntityProfile(p || {}));
handle('tax:updateCompliance', (_e, id, status) => db.updateComplianceItem(id, status));
handle('tax:salesSummary', (_e, year) => db.salesTaxSummary(year));
handle('company:get', () => db.getCompanyProfile());
handle('company:update', (_e, p) => db.updateCompanyProfile(p || {}));
handle('company:setLogo', (_e, p) => db.setCompanyLogo(p || {}));
handle('company:clearLogo', () => db.clearCompanyLogo());
handle('audit:list', (_e, limit) => db.listAuditEvents({ limit }));
handle('db:path', () => db.getDatabasePath());
handle('settings:links', () => db.listLinkedDatabases());
handle('settings:link', async (_e, p) => {
  const books = db.getDatabasePath();
  const plan = azure.planSqlConnection(p || {});
  let connected = null;
  if (plan.azure) connected = await connectAzureLink(p || {});
  const row = await db.linkDatabase(p || {});
  if (db.getDatabasePath() !== books) throw new Error('The open books must stay in the local SQLite file.');
  if (!connected) return row;
  return db.markLinkedConnection(row.id, {
    ok: true,
    driver: connected.plan.driver,
    database: connected.info.database || connected.plan.database,
  });
});
handle('settings:connect', async (_e, id) => {
  const link = await db.linkedDatabaseRow(id);
  if (!link) throw new Error('Linked database not found');
  try {
    const connected = await connectAzureLink(link);
    return db.markLinkedConnection(link.id, {
      ok: true,
      driver: connected.plan.driver,
      database: connected.info.database || connected.plan.database,
    });
  } catch (error) {
    await db.markLinkedConnection(link.id, { ok: false, error: error.message || 'Azure SQL connection failed' });
    throw error;
  }
});
handle('settings:unlink', (_e, id) => db.unlinkDatabase(id));
handle('settings:backup', (_e, id) => db.backupLinkedDatabase(id));
handle('settings:backupAll', () => db.backupAllLinkedDatabases());
handle('settings:pick', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Link an external database',
    filters: [{ name: 'SQLite database', extensions: ['sqlite', 'sqlite3', 'db'] }],
    properties: ['openFile'],
  });
  restoreRendererFocus();
  if (result.canceled || !result.filePaths?.[0]) return { canceled: true };
  return { canceled: false, path: result.filePaths[0] };
});
handle('settings:pickNew', async () => {
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'New backup database',
    defaultPath: 'versa-books-backup.sqlite',
    filters: [{ name: 'SQLite database', extensions: ['sqlite', 'sqlite3', 'db'] }],
  });
  restoreRendererFocus();
  if (result.canceled || !result.filePath) return { canceled: true };
  return { canceled: false, path: result.filePath };
});
handle('settings:backupState', () => backupView());
handle('settings:backupNow', async (_e, dest) => {
  const saved = await db.backupCompanyFile(dest || '');
  const remote = await uploadRemoteSnapshot(saved.path);
  const azureBackup = await uploadAzureBooks(saved.path);
  const personal = await uploadPersonalSnapshot(saved.path);
  const azureOk = !!(azureBackup && azureBackup.ok);
  const personalOk = !!(personal && personal.ok);
  const target = azureOk && personalOk ? 'both' : azureOk ? 'azure' : personalOk ? 'personal' : 'local';
  await db.recordBackupTarget(target);
  return { ...saved, remote, azure: azureBackup, personal, backup_target: target, ...(await backupView()) };
});
handle('settings:restore', (_e, filePath) => db.restoreCompanyFile(filePath));
handle('settings:restoreRemote', async (_e, source) => {
  const kind = String(source || '');
  const downloaded = kind === 'azure'
    ? await downloadAzureRestoreFile()
    : kind === 'personal'
      ? await downloadPersonalRestoreFile()
      : null;
  if (!downloaded) throw new Error('Choose Azure or the personal backup address.');
  const restored = await db.restoreCompanyFile(downloaded.path);
  try { fs.unlinkSync(downloaded.path); } catch (_) {}
  return { ...restored, source: kind, blob: downloaded.blob || '', url: downloaded.url || '' };
});
handle('settings:pickRestore', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Restore a Versa backup',
    filters: [{ name: 'SQLite database', extensions: ['sqlite', 'sqlite3', 'db'] }],
    properties: ['openFile'],
  });
  restoreRendererFocus();
  if (result.canceled || !result.filePaths?.[0]) return { canceled: true };
  return { canceled: false, path: result.filePaths[0] };
});
handle('settings:remoteSave', async (_e, payload = {}) => {
  const saved = await db.setRemoteMeta(payload);
  if (payload.token) {
    const current = secrets.readSecret(app.getPath('userData'), safeStorage);
    secrets.writeSecret(app.getPath('userData'), { ...current, token: String(payload.token) }, safeStorage);
  }
  return (await backupView()) || saved;
});
handle('settings:azureSave', async (_e, payload = {}) => {
  await db.setAzureSettings(payload || {});
  return backupView();
});
handle('settings:personalSave', async (_e, payload = {}) => {
  await db.setPersonalBackup(payload || {});
  if (payload.token) {
    const current = secrets.readSecret(app.getPath('userData'), safeStorage);
    secrets.writeSecret(app.getPath('userData'), { ...current, personalToken: String(payload.token) }, safeStorage);
  }
  return backupView();
});
handle('azure:startSignIn', async () => {
  const state = await db.backupState();
  const status = await azure.beginSignIn({
    tenant: state.azure_tenant,
    clientId: state.azure_client_id,
    dir: app.getPath('userData'),
    safeStorage,
  });
  const url = azure.allowedVerificationUrl(status.verificationUri);
  if (url) shell.openExternal(url).catch(() => {});
  return backupView();
});
handle('azure:cancelSignIn', () => {
  azure.cancelSignIn();
  return backupView();
});
handle('azure:signOut', () => {
  azure.signOut(app.getPath('userData'), safeStorage);
  return backupView();
});
handle('contracts:list', (_e, f) => db.listContracts(f || {}));
handle('contracts:get', (_e, id) => db.getContract(id));
handle('contracts:create', (_e, p) => db.createContract(p || {}));
handle('contracts:update', (_e, id, p) => db.updateContract(id, p || {}));
handle('contracts:status', (_e, id, status) => db.setContractStatus(id, status));
handle('contracts:delete', (_e, id) => db.deleteContract(id));
handle('contracts:reminders', () => db.listContractReminders());
handle('contracts:dismiss', (_e, id) => db.dismissContractReminder(id));
handle('contracts:pdf', async (_e, id) => {
  const pdf = await db.contractSummaryPdf(id);
  const fileName = pdf.file_name || pdf.fileName || `contract-${id}.pdf`;
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save contract summary',
    defaultPath: fileName,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  restoreRendererFocus();
  if (result.canceled || !result.filePath) return { canceled: true };
  fs.writeFileSync(result.filePath, Buffer.from(pdf.base64, 'base64'));
  return { canceled: false, path: result.filePath };
});

handle('export:excel', async () => {
  const stamp = new Date().toISOString().slice(0, 10);
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export to Excel',
    defaultPath: `versa-export-${stamp}.xlsx`,
    filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
  });
  restoreRendererFocus();
  if (result.canceled || !result.filePath) return { canceled: true };
  const exported = await db.exportExcel();
  fs.writeFileSync(result.filePath, Buffer.from(exported.base64, 'base64'));
  restoreRendererFocus();
  return {
    canceled: false,
    path: result.filePath,
    fileName: exported.file_name,
    byteLength: exported.byte_length,
  };
});

handle('invoices:pdfPreview', async (_e, id) => {
  const pdf = await db.invoicePdf(id);
  return {
    ok: true,
    invoiceId: pdf.invoice_id || id,
    invoiceNumber: pdf.invoice_number,
    fileName: pdf.file_name,
    base64: pdf.base64,
  };
});

async function saveInvoicePdf(id) {
  const pdf = await db.invoicePdf(id);
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save invoice PDF',
    defaultPath: pdf.file_name || `invoice-${id}.pdf`,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  restoreRendererFocus();
  if (result.canceled || !result.filePath) return { canceled: true };
  fs.writeFileSync(result.filePath, Buffer.from(pdf.base64, 'base64'));
  restoreRendererFocus();
  return { canceled: false, path: result.filePath, invoiceId: pdf.invoice_id || id, sha256: pdf.sha256, fileName: pdf.file_name };
}

handle('invoices:pdfSave', async (_e, id) => saveInvoicePdf(id));
handle('invoices:pdf', async (_e, id) => saveInvoicePdf(id));
handle('invoices:pdfOpen', async (_e, id) => {
  const pdf = await db.invoicePdf(id);
  const tempDir = path.join(os.tmpdir(), 'ledger-local-pdf');
  fs.mkdirSync(tempDir, { recursive: true });
  const tempPath = path.join(tempDir, pdf.file_name || `invoice-${id}.pdf`);
  fs.writeFileSync(tempPath, Buffer.from(pdf.base64, 'base64'));
  const openError = await shell.openPath(tempPath);
  if (openError) throw new Error(openError);
  return { ok: true, path: tempPath, invoiceId: pdf.invoice_id || id };
});
