const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const db = require('../electron/db');

const out = path.join(__dirname, 'proof-tax-prep.json');

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

app
  .whenReady()
  .then(async () => {
    Menu.setApplicationMenu(null);
    await db.initDatabase(path.join(app.getPath('userData'), 'tax-prep-proof-db'));

    const handlers = {
      'expenses:list': (_e, f) => db.listExpenses(f || {}),
      'expenses:categories': () => db.getExpenseCategories(),
      'clients:list': (_e, f) => db.listClients(f || {}),
      'clients:get': (_e, id) => db.getClient(id),
      'clients:crm': (_e, id) => db.getClientCrm(id),
      'clients:create': (_e, p) => db.createClient(p),
      'clients:openFollowups': () => db.listOpenFollowups(),
      'invoices:list': (_e, f) => db.listInvoices(f || {}),
      'invoices:get': (_e, id) => db.getInvoice(id),
      'invoices:create': (_e, p) => db.createInvoice(p),
      'tax:get': (_e, year) => db.getTaxPrep(year),
      'tax:updateProfile': (_e, payload) => db.updateTaxProfile(payload || {}),
      'tax:updateFiling': (_e, id, status) => db.updateTaxFilingStatus(id, status),
      'export:excel': async () => ({ canceled: true }),
      'db:path': () => db.getDatabasePath(),
    };
    Object.entries(handlers).forEach(([c, fn]) => ipcMain.handle(c, fn));

    let client = db.listClients({})[0];
    if (!client) {
      client = db.createClient({
        name: 'Tax Prep Co',
        contact: 'tax@example.com',
        address: 'Austin, TX',
        pipeline_stage: 'active',
        notes: '',
      });
    }
    if (!db.listInvoices({}).length) {
      db.createInvoice({
        client_id: client.id,
        issue_date: `${new Date().getFullYear()}-03-01`,
        status: 'paid',
        notes: 'Tax proof',
        items: [{ description: 'Services', quantity: 1, unit_price: 80000 }],
      });
    }
    if (!db.listExpenses({}).length) {
      db.createExpense({
        amount: 12000,
        date: `${new Date().getFullYear()}-02-15`,
        category: 'Software',
        notes: 'Tools',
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
      `document.querySelector('.tab[data-tab="tax"]').click(); true`,
      true
    );
    await sleep(1200);

    const ui = await win.webContents.executeJavaScript(
      `(() => {
        const root = document.getElementById('detail-root');
        return {
          hasTaxTab: !!document.querySelector('.tab[data-tab="tax"]'),
          overviewTitle: root.querySelector('h2')?.textContent || '',
          hasDisclaimer: !!root.querySelector('.tax-disclaimer'),
          filingCount: document.querySelectorAll('#list-root .list-item').length,
          hasFranchise: /franchise/i.test(root.innerText),
          hasSE: /self-employment/i.test(root.innerText),
          hasRecords: /Records tied to this DB/i.test(root.innerText),
        };
      })()`,
      true
    );

    const prep = db.getTaxPrep(new Date().getFullYear());
    const payload = {
      ui,
      books: prep.books,
      filingKeys: prep.filings.map((f) => f.filing_key),
      franchiseUnder: prep.franchise.underThreshold,
      seTotal: prep.selfEmployment.total,
      hasPir: prep.filings.some((f) => f.filing_key === 'tx_pir'),
      ok:
        ui.hasTaxTab &&
        ui.hasDisclaimer &&
        ui.filingCount > 0 &&
        ui.hasFranchise &&
        ui.hasSE &&
        ui.hasRecords &&
        prep.filings.some((f) => f.filing_key === 'tx_pir') &&
        prep.filings.some((f) => f.filing_key === 'federal_income'),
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
