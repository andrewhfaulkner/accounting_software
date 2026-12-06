require('./bootstrap-vendor');

const XLSX = require('xlsx');
const db = require('./db');

function sheet(rows) {
  return XLSX.utils.json_to_sheet(rows.length ? rows : [{ note: 'No rows' }]);
}

async function exportToExcel(filePath) {
  const year = new Date().getFullYear();
  const wb = XLSX.utils.book_new();
  const pl = db.profitAndLoss({ year });
  const bs = db.balanceSheet({});
  const tb = db.trialBalance({ year });
  const tax = db.getTaxAccounting(year);

  const company = db.getCompanyProfile();
  XLSX.utils.book_append_sheet(
    wb,
    sheet([
      {
        legal_name: company.legal_name,
        dba_name: company.dba_name,
        contact_name: company.contact_name,
        phone: company.phone,
        email: company.email,
        website: company.website,
        address_line1: company.address_line1,
        address_line2: company.address_line2,
        city: company.city,
        state: company.state,
        postal_code: company.postal_code,
        country: company.country,
        ein: company.ein,
        texas_taxpayer_number: company.texas_taxpayer_number,
        entity_type: company.entity_type,
        tax_year: company.tax_year,
        default_sales_tax_rate: company.default_sales_tax_rate,
        payment_terms: company.payment_terms,
        payment_instructions: company.payment_instructions,
        has_logo: company.has_logo,
      },
    ]),
    'Company Profile'
  );
  XLSX.utils.book_append_sheet(wb, sheet(db.listAccounts({ activeOnly: false })), 'Accounts');
  const customers = db.listCustomers();
  XLSX.utils.book_append_sheet(
    wb,
    sheet(
      customers.map((c) => {
        const full = db.getCustomer(c.id);
        return {
          ...c,
          contact_count: full?.contacts?.length || 0,
          account_count: full?.accounts?.length || 0,
        };
      })
    ),
    'Customers'
  );
  XLSX.utils.book_append_sheet(
    wb,
    sheet(
      customers.flatMap((c) => {
        const full = db.getCustomer(c.id);
        return (full?.contacts || []).map((contact) => ({
          customer_id: c.id,
          customer_name: c.name,
          ...contact,
        }));
      })
    ),
    'Customer Contacts'
  );
  XLSX.utils.book_append_sheet(
    wb,
    sheet(
      customers.flatMap((c) => {
        const full = db.getCustomer(c.id);
        return (full?.accounts || []).map((account) => ({
          customer_id: c.id,
          customer_name: c.name,
          ...account,
        }));
      })
    ),
    'Customer Accounts'
  );
  XLSX.utils.book_append_sheet(wb, sheet(db.listVendors()), 'Vendors');
  XLSX.utils.book_append_sheet(wb, sheet(db.listInvoices()), 'Invoices');
  XLSX.utils.book_append_sheet(wb, sheet(db.listExpenses()), 'Expenses');
  XLSX.utils.book_append_sheet(
    wb,
    sheet(
      db.listJournalEntries().flatMap((e) =>
        e.lines.map((l) => ({
          entry_id: e.id,
          entry_date: e.entry_date,
          memo: e.memo,
          account: `${l.account_code} ${l.account_name}`,
          debit: l.debit,
          credit: l.credit,
        }))
      )
    ),
    'Journal'
  );
  XLSX.utils.book_append_sheet(
    wb,
    sheet([
      { metric: 'Revenue', amount: pl.totalIncome },
      { metric: 'COGS', amount: pl.totalCogs },
      { metric: 'Expenses', amount: pl.totalExpenses },
      { metric: 'Net income', amount: pl.netIncome },
    ]),
    'PL Summary'
  );
  XLSX.utils.book_append_sheet(wb, sheet(tb.rows), 'Trial Balance');
  XLSX.utils.book_append_sheet(
    wb,
    sheet([
      { metric: 'Total assets', amount: bs.totalAssets },
      { metric: 'Total liabilities', amount: bs.totalLiabilities },
      { metric: 'Total equity', amount: bs.totalEquity },
    ]),
    'Balance Sheet'
  );
  XLSX.utils.book_append_sheet(wb, sheet(tax.calendar), 'Compliance');
  XLSX.utils.book_append_sheet(wb, sheet(tax.form1099), '1099 Watch');
  XLSX.utils.book_append_sheet(wb, sheet(db.listProducts()), 'Products');
  XLSX.utils.book_append_sheet(wb, sheet(db.listDeals()), 'Deals');
  XLSX.utils.book_append_sheet(wb, sheet(db.listActivities()), 'Activities');
  const quotes = db.listQuotes();
  XLSX.utils.book_append_sheet(
    wb,
    sheet(quotes.map(({ items, ...quote }) => quote)),
    'Quotes'
  );
  XLSX.utils.book_append_sheet(
    wb,
    sheet(
      quotes.flatMap((quote) =>
        (quote.items || []).map((item) => ({
          quote_id: quote.id,
          customer_id: quote.customer_id,
          deal_id: quote.deal_id,
          ...item,
        }))
      )
    ),
    'Quote Lines'
  );
  const crm = db.crmSummary(year);
  XLSX.utils.book_append_sheet(
    wb,
    sheet([
      { metric: 'Open pipeline', amount: crm.openPipelineValue },
      { metric: 'Weighted pipeline', amount: crm.weightedPipeline },
      { metric: 'Won value', amount: crm.wonValue },
      { metric: 'Invoiced from deals', amount: crm.invoicedFromDeals },
      { metric: 'Collected from deals', amount: crm.collectedFromDeals },
      { metric: 'Linked expenses', amount: crm.linkedExpenseTotal },
      { metric: 'Open tasks', amount: crm.openTaskCount },
      { metric: 'Overdue tasks', amount: crm.overdueTaskCount },
      ...crm.stages.map((stage) => ({
        metric: `Stage ${stage.label}`,
        amount: stage.value,
        count: stage.count,
        weighted: stage.weighted,
      })),
    ]),
    'CRM Summary'
  );
  XLSX.utils.book_append_sheet(wb, sheet(db.listActivities({ openOnly: true, taskOnly: true })), 'Open Tasks');
  XLSX.utils.book_append_sheet(wb, sheet(db.listEngagements()), 'Engagements');
  XLSX.utils.book_append_sheet(wb, sheet(db.listTime()), 'Time Entries');
  XLSX.utils.book_append_sheet(wb, sheet(db.listTasks()), 'Tasks');
  XLSX.utils.book_append_sheet(wb, sheet(db.listMembers()), 'Team');
  const delivery = db.workProfitability(year);
  XLSX.utils.book_append_sheet(
    wb,
    sheet(
      delivery.engagements.map((engagement) => ({
        customer: engagement.customer_name,
        engagement: engagement.name,
        type: engagement.engagement_type,
        status: engagement.status,
        consumed_percent: engagement.consumed_percent,
        deferred_balance: engagement.deferred_balance,
        revenue: engagement.economics.billed_revenue,
        labor_cost: engagement.economics.labor_cost,
        passthrough_cost: engagement.economics.passthrough_cost,
        estimated_margin: engagement.economics.estimated_margin,
        unbilled: engagement.economics.unbilled,
        invoiced: engagement.economics.invoiced,
        paid: engagement.economics.paid,
        outstanding: engagement.economics.outstanding,
      }))
    ),
    'Client Profit'
  );
  XLSX.utils.book_append_sheet(wb, sheet(db.listAuditEvents({ limit: 500 })), 'Audit');

  XLSX.writeFile(wb, filePath);
  return {
    path: filePath,
    accounts: db.listAccounts({ activeOnly: false }).length,
    invoices: db.listInvoices().length,
    expenses: db.listExpenses().length,
  };
}

module.exports = { exportToExcel };
