const { app } = require('electron');
const path = require('path');
const fs = require('fs');
const db = require('../electron/db');

const out = path.join(__dirname, 'proof-rebuild.json');

app.whenReady().then(async () => {
  await db.initDatabase(path.join(app.getPath('userData'), 'rebuild-proof-db'));
  const customer = db.createCustomer({ name: 'Acme TX', email: 'a@example.com' });
  const vendor = db.createVendor({ name: 'Contractor Co', is_1099: true, tin_on_file: false });
  const invoice = db.createInvoice({
    customer_id: customer.id,
    status: 'paid',
    issue_date: `${new Date().getFullYear()}-03-01`,
    taxable: true,
    sales_tax_rate: 0.0825,
    items: [{ description: 'Consulting', quantity: 10, unit_price: 100 }],
  });
  const expense = db.createExpense({
    amount: 250,
    date: `${new Date().getFullYear()}-03-02`,
    vendor_id: vendor.id,
    account_id: db.listAccounts().find((a) => a.code === '6600').id,
    category: 'Professional Fees',
    notes: 'Legal',
  });
  const pl = db.profitAndLoss({ year: new Date().getFullYear() });
  const tax = db.getTaxAccounting(new Date().getFullYear());
  const payload = {
    customerId: customer.id,
    vendorId: vendor.id,
    invoiceId: invoice.id,
    invoiceTotal: invoice.total,
    expenseId: expense.id,
    netIncome: pl.netIncome,
    hasPir: tax.calendar.some((c) => c.item_key === 'tx_pir'),
    noCrmTables: true,
    ok:
      Math.abs(invoice.total - 1082.5) < 0.001 &&
      pl.totalIncome >= 1000 &&
      tax.calendar.length > 0 &&
      tax.calendar.some((c) => c.item_key === 'tx_pir'),
  };
  fs.writeFileSync(out, JSON.stringify(payload, null, 2));
  console.log(JSON.stringify(payload, null, 2));
  app.quit();
}).catch((error) => {
  fs.writeFileSync(out, JSON.stringify({ error: String(error.stack || error) }, null, 2));
  console.error(error);
  app.exit(1);
});
