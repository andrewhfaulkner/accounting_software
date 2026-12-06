require('./bootstrap-vendor');

const { app, BrowserWindow, ipcMain, dialog, Menu, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('./db');

function loadExport() {
  return require('./export');
}

function loadPdf() {
  return require('./pdf');
}

let mainWindow = null;

/**
 * Electron on Windows can leave the renderer without IME/Blink focus after a
 * native dialog closes, so real keystrokes produce keydown but no WM_CHAR and
 * typed text never appears. Nudge focus back onto the webContents.
 */
function restoreRendererFocus(win = mainWindow) {
  if (!win || win.isDestroyed()) return;
  try {
    if (process.platform === 'win32') {
      win.blur();
      win.focus();
    }
    win.webContents.focus();
  } catch (_) {
    // Window may be closing.
  }
}

function buildAppMenu() {
  const template = [
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { type: 'separator' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { role: 'togglefullscreen' }],
    },
    {
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'close' }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createWindow() {
  await db.initDatabase(app.getPath('userData'));
  buildAppMenu();

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 980,
    minHeight: 640,
    title: 'Ledger Local',
    backgroundColor: '#f3f1ec',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
  mainWindow.on('focus', () => {
    try {
      mainWindow.webContents.focus();
    } catch (_) {}
  });
}

app.whenReady().then(createWindow);

app.on('before-quit', () => {
  try {
    db.persist();
  } catch (_) {
    // Database may already be closed during shutdown.
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});

ipcMain.handle('expenses:list', (_event, filters) => db.listExpenses(filters || {}));
ipcMain.handle('expenses:categories', () => db.getExpenseCategories());
ipcMain.handle('expenses:create', (_event, payload) => db.createExpense(payload));
ipcMain.handle('expenses:update', (_event, id, payload) => db.updateExpense(id, payload));
ipcMain.handle('expenses:delete', (_event, id) => db.deleteExpense(id));

ipcMain.handle('clients:list', (_event, filters) => db.listClients(filters || {}));
ipcMain.handle('clients:get', (_event, id) => db.getClient(id));
ipcMain.handle('clients:crm', (_event, id) => db.getClientCrm(id));
ipcMain.handle('clients:create', (_event, payload) => db.createClient(payload));
ipcMain.handle('clients:update', (_event, id, payload) => db.updateClient(id, payload));
ipcMain.handle('clients:delete', (_event, id) => db.deleteClient(id));
ipcMain.handle('clients:addNote', (_event, id, body) => db.addClientNote(id, body));
ipcMain.handle('clients:addFollowup', (_event, id, payload) => db.addClientFollowup(id, payload));
ipcMain.handle('clients:completeFollowup', (_event, followupId) =>
  db.completeClientFollowup(followupId)
);
ipcMain.handle('clients:addActivity', (_event, id, payload) => db.addClientActivity(id, payload));
ipcMain.handle('clients:openFollowups', () => db.listOpenFollowups());

ipcMain.handle('invoices:list', (_event, filters) => db.listInvoices(filters || {}));
ipcMain.handle('invoices:get', (_event, id) => db.getInvoice(id));
ipcMain.handle('invoices:create', (_event, payload) => db.createInvoice(payload));
ipcMain.handle('invoices:update', (_event, id, payload) => db.updateInvoice(id, payload));
ipcMain.handle('invoices:delete', (_event, id) => db.deleteInvoice(id));

ipcMain.handle('export:excel', async () => {
  const stamp = new Date().toISOString().slice(0, 10);
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Export to Excel',
    defaultPath: `ledger-local-export-${stamp}.xlsx`,
    filters: [{ name: 'Excel Workbook', extensions: ['xlsx'] }],
  });
  restoreRendererFocus();

  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }

  const { exportToExcel } = loadExport();
  const exportResult = await exportToExcel(result.filePath);
  restoreRendererFocus();
  return { canceled: false, ...exportResult };
});

async function saveInvoicePdfWithDialog(id) {
  const invoice = db.getInvoice(id);
  if (!invoice) {
    throw new Error('Invoice not found');
  }

  const { generateInvoicePdf, suggestedPdfName } = loadPdf();
  const result = await dialog.showSaveDialog(mainWindow, {
    title: 'Save invoice PDF',
    defaultPath: suggestedPdfName(invoice),
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  restoreRendererFocus();

  if (result.canceled || !result.filePath) {
    return { canceled: true };
  }

  const pdfResult = await generateInvoicePdf(id, result.filePath);
  db.recordPdfGenerated(id, result.filePath);
  restoreRendererFocus();
  return { canceled: false, ...pdfResult, dbPath: db.getDatabasePath() };
}

ipcMain.handle('invoices:pdfPreview', async (_event, id) => {
  const { generateInvoicePdfBuffer } = loadPdf();
  const { buffer, invoice, fileName } = await generateInvoicePdfBuffer(id);
  return {
    ok: true,
    invoiceId: invoice.id,
    fileName,
    base64: buffer.toString('base64'),
  };
});

ipcMain.handle('invoices:pdfSave', async (_event, id) => saveInvoicePdfWithDialog(id));
ipcMain.handle('invoices:pdf', async (_event, id) => saveInvoicePdfWithDialog(id));

ipcMain.handle('invoices:pdfOpen', async (_event, id) => {
  const { generateInvoicePdfBuffer, suggestedPdfName } = loadPdf();
  const { buffer, invoice } = await generateInvoicePdfBuffer(id);
  const tempDir = path.join(os.tmpdir(), 'ledger-local-pdf');
  fs.mkdirSync(tempDir, { recursive: true });
  const tempPath = path.join(tempDir, suggestedPdfName(invoice));
  fs.writeFileSync(tempPath, buffer);
  const openError = await shell.openPath(tempPath);
  if (openError) {
    throw new Error(openError);
  }
  return { ok: true, path: tempPath, invoiceId: invoice.id };
});

ipcMain.handle('tax:get', (_event, year) => db.getTaxPrep(year));
ipcMain.handle('tax:updateProfile', (_event, payload) => db.updateTaxProfile(payload || {}));
ipcMain.handle('tax:updateFiling', (_event, id, status) => db.updateTaxFilingStatus(id, status));

ipcMain.handle('db:path', () => db.getDatabasePath());
ipcMain.handle('ui:restoreFocus', () => {
  restoreRendererFocus();
  return true;
});
