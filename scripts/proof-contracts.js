const fs = require('fs');
const os = require('os');
const path = require('path');
const db = require('../electron/db');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function plusDays(days) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'versa-contracts-'));
  await db.initDatabase(dir);
  const customer = db.createCustomer({ name: 'Contract Co', email: 'c@example.com' });
  const deal = db.createDeal({ customer_id: customer.id, name: 'Won work', stage: 'lead', estimated_value: 1200 });
  db.updateDeal(deal.id, { stage: 'won', customer_id: customer.id });
  const contract = db.createContract({
    customer_id: customer.id,
    deal_id: deal.id,
    type: 'msa',
    status: 'draft',
    value: 1200,
    renewal_date: plusDays(20),
    notice_period_days: 30,
  });
  const signed = db.setContractStatus(contract.id, 'signed');
  assert(signed.status === 'signed', 'contract did not sign');
  const first = db.listContractReminders();
  const second = db.listContractReminders();
  const windows = first.filter((row) => row.contract_id === contract.id).map((row) => row.window_days);
  assert(windows.includes(30) && windows.includes(60) && windows.includes(90), 'renewal windows missing');
  assert(first.length === second.length, 'reminders were inserted again');
  const pdf = await db.contractSummaryPdf(contract.id);
  assert(pdf.buffer.slice(0, 4).toString() === '%PDF', 'summary is not a PDF');
  console.log(JSON.stringify({ ok: true, reminders: windows, bytes: pdf.buffer.length }));
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
