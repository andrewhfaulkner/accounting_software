const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const db = require('../electron/db');
const { generateInvoicePdfBuffer } = require('../electron/pdf');

const out = path.join(__dirname, 'proof-pdf-preview.json');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

app
  .whenReady()
  .then(async () => {
    Menu.setApplicationMenu(null);
    await db.initDatabase(path.join(app.getPath('userData'), 'pdf-preview-proof-db'));

    const map = {
      'dashboard:get': (_e, year) => db.dashboard(year),
      'accounts:list': (_e, opts) => db.listAccounts(opts || {}),
      'journal:list': (_e, f) => db.listJournalEntries(f || {}),
      'customers:list': (_e, f) => db.listCustomers(f || {}),
      'customers:get': (_e, id) => db.getCustomer(id),
      'vendors:list': (_e, f) => db.listVendors(f || {}),
      'expenses:list': (_e, f) => db.listExpenses(f || {}),
      'crm:stages': () => db.crmStages(),
      'crm:products:list': (_e, f) => db.listProducts(f || {}),
      'crm:deals:list': (_e, f) => db.listDeals(f || {}),
      'crm:quotes:list': (_e, f) => db.listQuotes(f || {}),
      'work:members:list': (_e, f) => db.listMembers(f || {}),
      'work:engagements:list': (_e, f) => db.listEngagements(f || {}),
      'work:time:list': (_e, f) => db.listTime(f || {}),
      'company:get': () => db.getCompanyProfile(),
      'settings:links': () => db.listLinkedDatabases(),
      'settings:backupState': () => ({ status_label: 'Local only', remote_enabled: 0 }),
      'invoices:list': (_e, f) => db.listInvoices(f || {}),
      'invoices:get': (_e, id) => db.getInvoice(id),
      'invoices:create': (_e, p) => db.createInvoice(p),
      'invoices:update': (_e, id, p) => db.updateInvoice(id, p),
      'invoices:delete': (_e, id) => db.deleteInvoice(id),
      'invoices:pdfPreview': async (_e, id) => {
        const { buffer, invoice, fileName } = await generateInvoicePdfBuffer(id);
        return {
          ok: true,
          invoiceId: invoice.id,
          fileName,
          base64: buffer.toString('base64'),
        };
      },
      'export:excel': async () => ({ canceled: true }),
      'db:path': () => db.getDatabasePath(),
    };
    Object.entries(map).forEach(([c, fn]) => ipcMain.handle(c, fn));

    db.updateCompanyProfile({
      legal_name: 'PDF Preview Co',
      address_line1: '1 Preview Lane',
      city: 'Austin',
      state: 'TX',
      setup_complete: true,
    });
    let client = db.listCustomers({})[0];
    if (!client) {
      client = db.createCustomer({
        name: 'PDF Preview Co',
        email: 'preview@example.com',
      });
    }

    let invoice = db.listInvoices({})[0];
    if (!invoice) {
      invoice = db.createInvoice({
        customer_id: client.id,
        issue_date: new Date().toISOString().slice(0, 10),
        status: 'sent',
        notes: 'Preview proof invoice',
        items: [{ description: 'Consulting', quantity: 2, unit_price: 150 }],
      });
    }

    const win = new BrowserWindow({
      width: 1280,
      height: 820,
      show: true,
      webPreferences: {
        preload: path.join(__dirname, '..', 'electron', 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
      },
    });

    await win.loadFile(path.join(__dirname, '..', 'src', 'index.html'));
    await sleep(1200);

    await win.webContents.executeJavaScript(
      `document.querySelector('.tab[data-tab="books"]').click(); document.querySelector('#subnav [data-sub="invoices"]')?.click(); true`,
      true
    );
    await sleep(800);
    await win.webContents.executeJavaScript(
      `document.querySelector('.list-item[data-id="${invoice.id}"]')?.click(); true`,
      true
    );
    await sleep(900);

    const hasPdfBtn = await win.webContents.executeJavaScript(
      `!!document.getElementById('detail-pdf')`,
      true
    );

    await win.webContents.executeJavaScript(
      `document.getElementById('detail-pdf').click(); true`,
      true
    );
    await sleep(1200);

    const previewUi = await win.webContents.executeJavaScript(
      `(() => {
        const modal = document.getElementById('pdf-preview');
        const frame = document.getElementById('pdf-preview-frame');
        return {
          visible: modal && !modal.classList.contains('hidden'),
          title: document.getElementById('pdf-preview-title')?.textContent || '',
          subtitle: document.getElementById('pdf-preview-subtitle')?.textContent || '',
          frameSrcKind: frame?.src?.startsWith('blob:')
            ? 'blob'
            : frame?.src?.startsWith('data:')
              ? 'data'
              : (frame?.src || '').slice(0, 32),
          hasSave: !!document.getElementById('pdf-preview-save'),
          hasOpen: !!document.getElementById('pdf-preview-open'),
        };
      })()`,
      true
    );

    const { buffer, fileName } = await generateInvoicePdfBuffer(invoice.id);
    const header = buffer.slice(0, 5).toString('utf8');
    const tempPath = path.join(app.getPath('temp'), fileName);
    fs.writeFileSync(tempPath, buffer);

    const payload = {
      hasPdfBtn,
      previewUi,
      pdfHeader: header,
      fileName,
      bytes: buffer.length,
      tempPath,
      previewOk:
        hasPdfBtn &&
        previewUi.visible &&
        previewUi.frameSrcKind === 'blob' &&
        previewUi.hasSave &&
        previewUi.hasOpen &&
        header === '%PDF-',
    };
    fs.writeFileSync(out, JSON.stringify(payload, null, 2));
    console.log(JSON.stringify(payload, null, 2));
    app.quit();
  })
  .catch((error) => {
    fs.writeFileSync(out, JSON.stringify({ error: String(error.stack || error) }, null, 2));
    console.error(error);
    app.exit(1);
  });
