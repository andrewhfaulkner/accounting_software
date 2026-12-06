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
      'dashboard:get': (_e, year) => db.dashboard(year),
      'accounts:list': (_e, opts) => db.listAccounts(opts || {}),
      'journal:list': (_e, f) => db.listJournalEntries(f || {}),
      'reports:pl': (_e, year) => db.profitAndLoss({ year }),
      'reports:bs': (_e, asOf) => db.balanceSheet({ asOf }),
      'reports:tb': (_e, year) => db.trialBalance({ year }),
      'reports:cf': (_e, year) => db.cashFlow({ year }),
      'customers:list': (_e, f) => db.listCustomers(f || {}),
      'customers:get': (_e, id) => db.getCustomer(id),
      'vendors:list': (_e, f) => db.listVendors(f || {}),
      'invoices:list': (_e, f) => db.listInvoices(f || {}),
      'invoices:get': (_e, id) => db.getInvoice(id),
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
      'tax:get': (_e, year) => db.getTaxAccounting(year),
      'tax:preview': (_e, p) => db.franchisePreview(p?.revenue, p?.cogs, p?.compensation),
      'tax:updateProfile': (_e, payload) => db.updateEntityProfile(payload || {}),
      'tax:updateCompliance': (_e, id, status) => db.updateComplianceItem(id, status),
      'export:excel': async () => ({ canceled: true }),
      'db:path': () => db.getDatabasePath(),
      'settings:backupState': () => ({ status_label: 'Local only', remote_enabled: 0 }),
    };
    Object.entries(handlers).forEach(([c, fn]) => ipcMain.handle(c, fn));

    db.updateCompanyProfile({
      legal_name: 'Tax Prep Co',
      address_line1: '1 Main St',
      city: 'Austin',
      state: 'TX',
      setup_complete: true,
    });
    let client = db.listCustomers({})[0];
    if (!client) {
      client = db.createCustomer({
        name: 'Tax Prep Co',
        email: 'tax@example.com',
      });
    }
    if (!db.listInvoices({}).length) {
      db.createInvoice({
        customer_id: client.id,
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
    await sleep(800);
    await win.webContents.executeJavaScript(
      `document.querySelector('#subnav [data-sub="compliance"]').click(); true`,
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

    const prep = db.getTaxAccounting(new Date().getFullYear());
    const payload = {
      ui,
      books: prep.books,
      filingKeys: (prep.calendar || []).map((f) => f.item_key),
      franchiseUnder: prep.franchise.underThreshold,
      seTotal: prep.selfEmployment.total,
      hasPir: (prep.calendar || []).some((f) => f.item_key === 'tx_pir'),
      ok:
        ui.hasTaxTab &&
        ui.hasDisclaimer &&
        ui.filingCount > 0 &&
        ui.hasFranchise &&
        ui.hasSE &&
        ui.hasRecords &&
        (prep.calendar || []).some((f) => f.item_key === 'tx_pir') &&
        (prep.calendar || []).some((f) => f.item_key === 'federal_return'),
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
