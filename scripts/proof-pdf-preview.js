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
      'expenses:list': (_e, f) => db.listExpenses(f || {}),
      'expenses:categories': () => db.getExpenseCategories(),
      'clients:list': (_e, f) => db.listClients(f || {}),
      'clients:get': (_e, id) => db.getClient(id),
      'clients:crm': (_e, id) => db.getClientCrm(id),
      'clients:create': (_e, p) => db.createClient(p),
      'clients:update': (_e, id, p) => db.updateClient(id, p),
      'clients:delete': (_e, id) => db.deleteClient(id),
      'clients:addNote': (_e, id, b) => db.addClientNote(id, b),
      'clients:addFollowup': (_e, id, p) => db.addClientFollowup(id, p),
      'clients:completeFollowup': (_e, id) => db.completeClientFollowup(id),
      'clients:addActivity': (_e, id, p) => db.addClientActivity(id, p),
      'clients:openFollowups': () => db.listOpenFollowups(),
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

    let client = db.listClients({})[0];
    if (!client) {
      client = db.createClient({
        name: 'PDF Preview Co',
        contact: 'preview@example.com',
        address: '1 Preview Lane',
        pipeline_stage: 'active',
        notes: '',
      });
    }

    let invoice = db.listInvoices({})[0];
    if (!invoice) {
      invoice = db.createInvoice({
        client_id: client.id,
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
      `document.querySelector('.tab[data-tab="invoices"]').click(); true`,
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
