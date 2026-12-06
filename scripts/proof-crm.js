const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../electron/db');

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-crm-'));
  await db.initDatabase(dir);

  const sales = db.listAccounts({ activeOnly: false }).find((account) => account.code === '4000');
  const other = db.listAccounts({ activeOnly: false }).find((account) => account.code === '4100');
  assert(sales && other, 'income accounts missing');

  const taxable = db.createProduct({
    name: 'Consulting',
    description: 'Taxable service',
    default_price: 100,
    taxable: true,
    income_account_id: sales.id,
  });
  const plain = db.createProduct({
    name: 'Written guide',
    description: 'Nontaxable',
    default_price: 50,
    taxable: false,
    income_account_id: other.id,
  });

  const customer = db.createCustomer({
    name: 'Northwind LLC',
    email: 'ap@northwind.test',
    external_crm_id: 'crm-north',
    industry: 'Wholesale',
    source: 'referral',
    owner: 'Ada',
    contacts: [{ name: 'Ann North', email: 'ann@northwind.test', title: 'Buyer', is_primary: true, source: 'referral' }],
  });
  assert(customer.normalized_name === 'northwind llc', 'normalized name');
  assert(customer.contacts[0].source === 'referral', 'contact source');
  assert(customer.relationship, 'relationship snapshot');

  const matched = db.matchCustomer({ email: 'ann@northwind.test' });
  assert(matched && matched.matchedOn === 'email' && matched.customer.id === customer.id, 'match contact email');
  const matchedExternal = db.matchCustomer({ external_crm_id: 'crm-north' });
  assert(matchedExternal.matchedOn === 'external_crm_id', 'match external id');

  const dup = db.createCustomer({ name: 'Other Co', email: 'ap@northwind.test' });
  const dupes = db.findDuplicateCustomers();
  assert(dupes.some((group) => group.match === 'email' && group.key === 'ap@northwind.test'), 'duplicate email');

  const imported = db.importCustomers([
    {
      Company: 'Northwind LLC',
      Email: 'ap@northwind.test',
      'External CRM ID': 'crm-north',
      Contact: 'Ann North',
      Phone: '512-555-0100',
    },
    { Company: 'New Prospect', Email: 'new@prospect.test', Source: 'web', Owner: 'Ada' },
  ]);
  assert(imported.updated === 1 && imported.created === 1, `import counts ${JSON.stringify(imported)}`);

  const deal = db.createDeal({
    customer_id: customer.id,
    name: 'Spring engagement',
    stage: 'proposal',
    estimated_value: 150,
    owner: 'Ada',
    next_action: 'Send quote',
    expected_close: '2026-12-20',
  });
  const quote = db.createQuote({
    deal_id: deal.id,
    issue_date: '2026-12-06',
    items: [
      { product_id: taxable.id, quantity: 1 },
      { product_id: plain.id, quantity: 1 },
    ],
  });
  assert(quote.subtotal === 150, `quote subtotal ${quote.subtotal}`);
  assert(quote.sales_tax_amount === 6.25, `quote tax ${quote.sales_tax_amount}`);
  assert(quote.total === 156.25, `quote total ${quote.total}`);

  const accepted = db.acceptQuote(quote.id);
  assert(accepted.created === true, 'invoice created from quote');
  assert(accepted.invoice.status === 'draft', 'draft invoice');
  assert(accepted.invoice.subtotal === 150, 'invoice subtotal');
  assert(accepted.invoice.sales_tax_amount === 6.25, 'invoice tax on taxable line only');
  assert(accepted.invoice.total === 156.25, 'invoice total');
  assert(accepted.deal.stage === 'won', 'deal won');
  assert(accepted.deal.invoice_id === accepted.invoice.id, 'deal linked');
  const again = db.acceptQuote(quote.id);
  assert(again.created === false && again.invoice.id === accepted.invoice.id, 'accept is idempotent');

  const sent = db.updateInvoice(accepted.invoice.id, {
    ...accepted.invoice,
    status: 'sent',
    items: accepted.invoice.items,
  });
  assert(sent.status === 'sent' && sent.journal_entry_id, 'sent posts journal');
  const entry = db.getJournalEntry(sent.journal_entry_id);
  const credit = (code) =>
    entry.lines.filter((line) => line.account_code === code).reduce((sum, line) => sum + line.credit, 0);
  assert(credit('4000') === 100, `sales credit ${credit('4000')}`);
  assert(credit('4100') === 50, `other income credit ${credit('4100')}`);
  assert(credit('2100') === 6.25, `tax credit ${credit('2100')}`);
  const debitAr = entry.lines.filter((line) => line.account_code === '1100').reduce((sum, line) => sum + line.debit, 0);
  assert(debitAr === 156.25, `AR debit ${debitAr}`);

  const paid = db.updateInvoice(sent.id, { ...sent, status: 'paid', items: sent.items });
  assert(paid.status === 'paid' && paid.payment_journal_entry_id, 'sent invoice can be marked paid');
  const wonDeal = db.getDeal(deal.id);
  assert(wonDeal.accounting_status === 'paid', `deal status ${wonDeal.accounting_status}`);
  assert(
    wonDeal.activities.some((activity) => activity.subject.includes(`Invoice #${paid.id}`) && activity.body.includes('Payment journal')),
    'activity links invoice and payment journal'
  );

  const tax = db.salesTaxSummary(2026);
  assert(tax.taxableSales === 100, `taxable sales ${tax.taxableSales}`);
  assert(tax.taxCollected === 6.25, `tax collected ${tax.taxCollected}`);

  const expense = db.createExpense({
    amount: 40,
    date: '2026-12-06',
    category: 'Delivery',
    customer_id: customer.id,
    deal_id: deal.id,
    notes: 'Job cost',
  });
  assert(expense.customer_id === customer.id && expense.journal_entry_id, 'expense linked and posted');
  const relinked = db.updateExpense(expense.id, { ...expense, notes: 'Job cost', customer_id: customer.id, deal_id: deal.id });
  assert(relinked.deal_id === deal.id, 'posted expense keeps deal link');

  let lostError = '';
  try {
    db.createDeal({ customer_id: customer.id, name: 'Lost deal', stage: 'lost', estimated_value: 20 });
  } catch (error) {
    lostError = error.message;
  }
  assert(lostError.includes('Loss reason'), lostError || 'loss reason was not required');
  db.createDeal({
    customer_id: customer.id,
    name: 'Lost deal',
    stage: 'lost',
    estimated_value: 20,
    loss_reason: 'Price',
  });

  const summary = db.crmSummary(2026);
  assert(summary.collectedFromDeals === 156.25, `collected ${summary.collectedFromDeals}`);
  assert(summary.linkedExpenseTotal === 40, `linked expenses ${summary.linkedExpenseTotal}`);
  assert(summary.wonCount >= 1 && summary.lostCount >= 1, 'win/loss counts');
  assert(summary.weightedPipeline === 0 || summary.openPipelineValue >= 0, 'pipeline totals');

  const classic = db.createInvoice({
    customer_id: dup.id,
    status: 'draft',
    taxable: true,
    sales_tax_rate: 0.0625,
    items: [{ description: 'Whole invoice', quantity: 2, unit_price: 10 }],
  });
  assert(classic.sales_tax_amount === 1.25, `header tax still applies ${classic.sales_tax_amount}`);

  const exempt = db.createCustomer({ name: 'Exempt City', tax_exempt: true, email: 'city@example.test' });
  const exemptInvoice = db.createInvoice({
    customer_id: exempt.id,
    status: 'draft',
    taxable: true,
    sales_tax_rate: 0.0625,
    items: [{ product_id: taxable.id, description: 'Consulting', quantity: 1, unit_price: 100, taxable: true }],
  });
  assert(exemptInvoice.sales_tax_amount === 0, 'tax-exempt customer');

  const task = db.createActivity({
    customer_id: customer.id,
    deal_id: deal.id,
    activity_type: 'task',
    subject: 'Call Ann',
    due_date: '2020-01-01',
  });
  assert(task.overdue, 'overdue task');
  const done = db.completeActivity(task.id);
  assert(done.status === 'done' && !done.overdue, 'task completed');

  const audits = db.listAuditEvents({ limit: 200 });
  assert(audits.some((event) => event.entity_type === 'invoice' && event.action === 'from_deal'), 'audit links invoice to deal');
  assert(audits.some((event) => event.entity_type === 'deal' && event.action === 'invoice_status'), 'audit links status to deal');

  console.log(JSON.stringify({ ok: true, db: db.getDatabasePath(), invoice: paid.id, deal: deal.id }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
