const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../electron/db');

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

function accountBalance(report, code) {
  const rows = [...(report.assets || []), ...(report.liabilities || []), ...(report.equity || []), ...(report.income || [])];
  return rows.find((row) => row.code === code) || null;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ledger-client-work-'));
  await db.initDatabase(dir);
  const deferred = db.listAccounts({ activeOnly: false }).find((account) => account.code === '2300');
  assert(deferred && deferred.account_type === 'liability', 'deferred revenue account');

  const customer = db.createCustomer({ name: 'Northstar Agency Client', email: 'ap@northstar.test' });
  let missing = null;
  try {
    db.createEngagement({ name: 'Orphan', engagement_type: 'retainer' });
  } catch (error) {
    missing = error.message;
  }
  assert(missing && missing.includes('Customer'), missing || 'customer required');

  const member = db.createMember({ name: 'Ada', role: 'Producer', bill_rate: 150, cost_rate: 40 });
  const month = new Date().toISOString().slice(0, 7);
  const workDate = `${month}-06`;
  const retainer = db.createEngagement({
    customer_id: customer.id,
    name: 'Q4 Social Media Retainer',
    engagement_type: 'retainer',
    monthly_amount: 2000,
    included_hours: 10,
    alert_warn_pct: 50,
    alert_high_pct: 80,
    bill_rate: 150,
    start_date: workDate,
  });
  assert(retainer.customer_id === customer.id, 'engagement tied to customer');

  const task = db.createTask({
    engagement_id: retainer.id,
    description: 'Content calendar',
    assignee: 'Ada',
    estimated_hours: 4,
    billable: true,
  });
  assert(task.customer_id === customer.id, 'task tied to customer');

  let noProject = null;
  try {
    db.createTime({ customer_id: customer.id, hours: 1, billable: true, description: 'Loose time', work_date: workDate });
  } catch (error) {
    noProject = error.message;
  }
  assert(noProject && noProject.includes('Project'), noProject || 'project required');

  let noBillable = null;
  try {
    db.createTime({
      customer_id: customer.id,
      engagement_id: retainer.id,
      hours: 1,
      description: 'Missing flag',
      work_date: workDate,
    });
  } catch (error) {
    noBillable = error.message;
  }
  assert(noBillable && noBillable.toLowerCase().includes('billable'), noBillable || 'billable required');

  db.createTime({
    customer_id: customer.id,
    engagement_id: retainer.id,
    member_id: member.id,
    task_id: task.id,
    work_date: workDate,
    hours: 6,
    billable: true,
    description: 'Campaign setup',
  });
  const approved = db.approveTime({ engagement_id: retainer.id });
  assert(approved.length === 1 && approved[0].status === 'approved', 'time approved');
  assert(approved[0].bill_rate === 150 && approved[0].cost_rate === 40, 'rates from teammate');

  const burned = db.getEngagement(retainer.id);
  assert(burned.consumed_percent === 60, `burn ${burned.consumed_percent}`);
  assert(burned.alert === 'warn', `alert ${burned.alert}`);

  const receipt = db.recordRetainerReceipt({
    customer_id: customer.id,
    engagement_id: retainer.id,
    amount: 5000,
    receipt_date: workDate,
  });
  assert(receipt.deferred_balance === 5000, 'deferred after advance');
  let books = db.balanceSheet({ asOf: `${month}-28` });
  assert(books.balanced, 'books balanced after advance');
  assert(accountBalance(books, '2300').balance === 5000, 'liability 5000');

  const draw = db.draftWorkInvoice({
    customer_id: customer.id,
    engagement_id: retainer.id,
    include_retainer: true,
    retainer_amount: 2000,
    retainer_mode: 'draw',
    issue_date: workDate,
  });
  assert(draw.invoice.suppress_journal === 1, 'prepaid draw does not bill AR again');
  assert(draw.invoice.customer_id === customer.id, 'invoice tied to customer');
  assert(draw.recognized === 2000, 'draw recognized');
  assert(draw.deferred_balance === 3000, 'deferred remaining');
  const income = db.profitAndLoss({ year: Number(month.slice(0, 4)) });
  assert(income.totalIncome === 2000, `income ${income.totalIncome}`);
  books = db.balanceSheet({ asOf: `${month}-28` });
  assert(books.balanced, 'books balanced after recognition');

  db.updateInvoice(draw.invoice.id, { status: 'sent' });
  const sentDraw = db.getInvoice(draw.invoice.id);
  assert(!sentDraw.journal_entry_id, 'statement invoice stays off the AR journal');
  assert(db.profitAndLoss({ year: Number(month.slice(0, 4)) }).totalIncome === 2000, 'income not doubled');

  let short = null;
  try {
    db.draftWorkInvoice({
      customer_id: customer.id,
      engagement_id: retainer.id,
      include_retainer: true,
      retainer_amount: 4000,
      retainer_mode: 'draw',
      issue_date: workDate,
    });
  } catch (error) {
    short = error.message;
  }
  assert(short && short.includes('3000'), short || 'draw blocked');

  const bill = db.draftWorkInvoice({
    customer_id: customer.id,
    engagement_id: retainer.id,
    include_retainer: true,
    retainer_amount: 1000,
    retainer_mode: 'bill',
    issue_date: workDate,
  });
  assert(bill.invoice.defer_on_post === 1, 'billed retainer waits in deferred revenue');
  db.updateInvoice(bill.invoice.id, { status: 'sent' });
  const billed = db.getInvoice(bill.invoice.id);
  assert(billed.journal_entry_id, 'deferred invoice posted');
  books = db.balanceSheet({ asOf: `${month}-28` });
  assert(books.balanced, 'books balanced after deferred bill');
  assert(accountBalance(books, '2300').balance === 4000, `deferred ${accountBalance(books, '2300').balance}`);
  assert(db.profitAndLoss({ year: Number(month.slice(0, 4)) }).totalIncome === 2000, 'bill does not recognize income yet');

  db.createTime({
    customer_id: customer.id,
    engagement_id: retainer.id,
    member_id: member.id,
    work_date: workDate,
    hours: 1,
    billable: true,
    description: 'Still draft',
    status: 'draft',
  });
  const timeInvoice = db.draftWorkInvoice({
    customer_id: customer.id,
    engagement_id: retainer.id,
    include_time: true,
    issue_date: workDate,
  });
  assert(timeInvoice.invoice.work_source === 'time', 'time source');
  assert(timeInvoice.invoice.total === 900, `time total ${timeInvoice.invoice.total}`);
  assert(db.listTime({ engagement_id: retainer.id, unbilled: true }).length === 0, 'time linked to invoice');
  db.updateInvoice(timeInvoice.invoice.id, { status: 'sent' });
  assert(db.profitAndLoss({ year: Number(month.slice(0, 4)) }).totalIncome === 2900, 'time revenue');

  const pass = db.recordPassThrough({
    customer_id: customer.id,
    engagement_id: retainer.id,
    amount: 200,
    markup_percent: 10,
    notes: 'Media buy',
    date: workDate,
  });
  assert(Number(pass.pass_through) === 1 && Number(pass.engagement_id) === retainer.id, 'pass-through tagged');
  const rebilled = db.draftWorkInvoice({
    customer_id: customer.id,
    engagement_id: retainer.id,
    include_passthrough: true,
    issue_date: workDate,
  });
  assert(rebilled.invoice.total === 220, `rebill ${rebilled.invoice.total}`);
  db.updateInvoice(rebilled.invoice.id, { status: 'sent' });

  const profit = db.workProfitability(Number(month.slice(0, 4)));
  const row = profit.engagements.find((engagement) => engagement.id === retainer.id);
  assert(row.economics.billed_revenue === 3120, `revenue ${row.economics.billed_revenue}`);
  assert(row.economics.labor_cost === 280, `labor ${row.economics.labor_cost}`);
  assert(row.economics.passthrough_cost === 200, `pass cost ${row.economics.passthrough_cost}`);
  assert(row.economics.estimated_margin === 2640, `margin ${row.economics.estimated_margin}`);
  const customerRow = profit.customers.find((item) => item.customer_id === customer.id);
  assert(customerRow.economics.estimated_margin === 2640, 'customer margin');

  const snap = db.customerWork(customer.id, Number(month.slice(0, 4)));
  assert(snap.engagements.length === 1, 'customer hub lists engagements');
  assert(snap.financials.revenue === 3120, 'snapshot revenue');
  assert(snap.time.billable_hours === 7, `month billable hours ${snap.time.billable_hours}`);
  assert(snap.alerts.some((alert) => alert.alert === 'warn'), 'burn alert on the customer');

  const fixedDeal = db.createDeal({
    customer_id: customer.id,
    name: 'Website Redesign',
    stage: 'won',
    estimated_value: 8000,
  });
  const fixed = db.listEngagements({ customer_id: customer.id }).find((engagement) => engagement.deal_id === fixedDeal.id);
  assert(fixed && fixed.engagement_type === 'fixed_fee' && fixed.budget_amount === 8000, 'won deal opens a project');

  const retainerDeal = db.createDeal({
    customer_id: customer.id,
    name: 'Monthly Retainer',
    stage: 'proposal',
    estimated_value: 1500,
  });
  db.updateDeal(retainerDeal.id, { stage: 'won' });
  const opened = db.listEngagements({ customer_id: customer.id }).find((engagement) => engagement.deal_id === retainerDeal.id);
  assert(opened && opened.engagement_type === 'retainer' && opened.monthly_amount === 1500, 'retainer deal opens a retainer');

  const started = db.startTimer({
    customer_id: customer.id,
    engagement_id: retainer.id,
    billable: false,
    description: 'Internal check',
  });
  assert(started.running, 'timer running');
  let second = null;
  try {
    db.startTimer({
      customer_id: customer.id,
      engagement_id: retainer.id,
      billable: true,
      description: 'Another',
    });
  } catch (error) {
    second = error.message;
  }
  assert(second && second.includes('Stop'), second || 'one timer');
  const stopped = db.stopTimer(started.id);
  assert(!stopped.running && stopped.hours >= 0.01 && stopped.billable === false, 'timer stopped');

  db.deleteCustomer(customer.id);
  assert(db.listEngagements({ customer_id: customer.id }).length === 0, 'engagements leave with the customer');
  books = db.balanceSheet({ asOf: `${month}-28` });
  assert(books.balanced, 'books stay balanced');

  console.log(JSON.stringify({ ok: true, db: db.getDatabasePath(), revenue: 3120, margin: 2640 }, null, 2));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
