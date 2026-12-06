const core = require('./core');
const { ENTITY_TYPES, FRANCHISE, SALES_TAX, SELF_EMPLOYMENT, ESTIMATED, BPP, UNEMPLOYMENT, FORM_1099, QBI } = require('../tax-constants');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;

function getEntityProfile(...args) { return require('./company').getEntityProfile(...args); }
function profitAndLoss(...args) { return require('./reports').profitAndLoss(...args); }
function vendorPayTotals(...args) { return require('./vendors').vendorPayTotals(...args); }

function booksRevenueExpenses(year) {
  const pl = profitAndLoss({ year });
  return {
    year: pl.year,
    revenue: pl.totalIncome,
    cogs: pl.totalCogs,
    expenses: pl.totalExpenses,
    netProfit: pl.netIncome,
  };
}

function estimateSelfEmployment(netProfit) {
  const net = Number(netProfit) || 0;
  if (net <= 0) {
    return { applicable: true, total: 0, netEarnings: 0, halfDeduction: 0, notes: 'No SE tax on zero/negative profit.' };
  }
  const netEarnings = money(net * SELF_EMPLOYMENT.netEarningsFactor);
  const ss = money(Math.min(netEarnings, SELF_EMPLOYMENT.socialSecurityWageBase2026) * SELF_EMPLOYMENT.socialSecurityRate);
  const medicare = money(netEarnings * SELF_EMPLOYMENT.medicareRate);
  const total = money(ss + medicare);
  return {
    applicable: true,
    netProfit: net,
    netEarnings,
    socialSecurity: ss,
    medicare,
    total,
    halfDeduction: money(total / 2),
    notes: 'Schedule SE style estimate: profit × 92.35%, then 12.4% SS to wage base + 2.9% Medicare.',
  };
}

function franchiseCalculator(revenue, cogs = 0, compensation = 0) {
  const totalRevenue = money(revenue);
  const underThreshold = totalRevenue < FRANCHISE.noTaxDueThreshold;
  const seventy = money(totalRevenue * 0.7);
  const minusCogs = money(Math.max(0, totalRevenue - money(cogs)));
  const cappedComp = Math.min(money(compensation), FRANCHISE.compensationDeductionLimit);
  const minusComp = money(Math.max(0, totalRevenue - cappedComp));
  const taxableMargin = money(Math.min(seventy, minusCogs, minusComp));
  const ezEligible = totalRevenue <= FRANCHISE.ezRevenueCap;
  return {
    threshold: FRANCHISE.noTaxDueThreshold,
    totalRevenue,
    underThreshold,
    status: underThreshold
      ? 'Under no-tax-due threshold — PIR/OIR still required; no franchise tax owed on this measure.'
      : 'At/above threshold — franchise tax may be due.',
    longForm: {
      seventyPercent: seventy,
      revenueMinusCogs: minusCogs,
      revenueMinusCompensation: minusComp,
      taxableMargin,
      taxAtStandard: money(taxableMargin * FRANCHISE.standardRate),
      taxAtRetail: money(taxableMargin * FRANCHISE.retailWholesaleRate),
    },
    ez: {
      eligible: ezEligible,
      tax: underThreshold || !ezEligible ? null : money(totalRevenue * FRANCHISE.ezRate),
      rate: FRANCHISE.ezRate,
    },
    notes:
      'Illustrative only from books revenue/COGS/compensation. Comptroller total revenue and apportionment may differ. EZ disallows margin deductions/credits.',
  };
}

function buildComplianceDefs(profile, year, books) {
  const entity = ENTITY_TYPES[profile.entity_type] || ENTITY_TYPES.smllc_disregarded;
  const defs = [
    {
      item_key: 'federal_return',
      title: `Federal income mapping (${entity.taxMapping})`,
      authority: 'Federal',
      due_date: profile.entity_type === 'smllc_disregarded' || profile.entity_type === 'c_corp' ? `${year}-04-15` : `${year}-03-15`,
      notes: 'Prepare tax-ready books for CPA/tax software. This app does not e-file returns.',
    },
    {
      item_key: 'tx_pir',
      title: 'Texas Public/Ownership Information Report',
      authority: 'Texas Comptroller',
      due_date: `${year + 1}-05-15`,
      notes: 'Required even under the franchise no-tax-due threshold. Due May 15.',
    },
    {
      item_key: 'tx_franchise',
      title: books.revenue >= FRANCHISE.noTaxDueThreshold ? 'Texas franchise tax report' : 'Texas franchise threshold check / report',
      authority: 'Texas Comptroller',
      due_date: `${year + 1}-05-15`,
      notes: `No-tax-due threshold $${FRANCHISE.noTaxDueThreshold.toLocaleString()}.`,
    },
    {
      item_key: 'tx_bpp',
      title: 'Business personal property rendition',
      authority: 'Local appraisal district',
      due_date: `${year}-04-15`,
      notes: `$${BPP.exemptionPerLocation2026.toLocaleString()} exemption per location (2026).`,
    },
  ];

  if (entity.ownerVsEmployee === 'owner_draws' || entity.ownerVsEmployee === 'salary_and_distributions') {
    ESTIMATED.dueMonthDays.forEach((md, i) => {
      const dueYear = md.startsWith('01-') ? year + 1 : year;
      defs.push({
        item_key: `est_${i + 1}`,
        title: `Federal estimated tax #${i + 1}`,
        authority: 'Federal',
        due_date: `${dueYear}-${md}`,
        notes: `Form 1040-ES style reminder if expected tax ≥ $${ESTIMATED.oweThreshold}.`,
      });
    });
  }

  if (profile.sells_taxable_items) {
    defs.push({
      item_key: 'tx_sales_tax',
      title: 'Texas sales & use tax returns',
      authority: 'Texas Comptroller',
      due_date: `${year}-01-20`,
      notes: `State 6.25%; combined max 8.25%. Nexus alert at $${SALES_TAX.remoteNexusRevenue.toLocaleString()}. File even for zero periods.`,
    });
  }

  if (profile.has_employees) {
    ['04-30', '07-31', '10-31', '01-31'].forEach((md, i) => {
      const dueYear = md.startsWith('01-') ? year + 1 : year;
      defs.push({
        item_key: `941_q${i + 1}`,
        title: `Form 941 support Q${i + 1}`,
        authority: 'Federal',
        due_date: `${dueYear}-${md}`,
        notes: 'Payroll data export support — not a full payroll engine.',
      });
      defs.push({
        item_key: `twc_q${i + 1}`,
        title: `Texas UI / TWC Q${i + 1}`,
        authority: 'Texas Workforce Commission',
        due_date: `${dueYear}-${md}`,
        notes: `Wage base $${UNEMPLOYMENT.wageBase.toLocaleString()}; new-employer rate often 2.70%.`,
      });
    });
    defs.push({
      item_key: '940',
      title: 'Form 940 (FUTA) support',
      authority: 'Federal',
      due_date: `${year + 1}-01-31`,
      notes: 'Annual FUTA support from payroll wages.',
    });
  }

  return defs;
}

function syncComplianceCalendar(taxYear) {
  assertDb();
  const year = Number(taxYear) || currentYear();
  const profile = getEntityProfile();
  const books = booksRevenueExpenses(year);
  const defs = buildComplianceDefs(profile, year, books);
  const existing = queryAll(`SELECT * FROM compliance_items WHERE tax_year = ?`, [year]);
  const byKey = new Map(existing.map((r) => [r.item_key, r]));
  defs.forEach((def) => {
    const prior = byKey.get(def.item_key);
    if (prior) {
      core.database().run(
        `UPDATE compliance_items SET title=?, authority=?, due_date=?, notes=? WHERE id=?`,
        [def.title, def.authority, def.due_date, def.notes, prior.id]
      );
      byKey.delete(def.item_key);
    } else {
      core.database().run(
        `INSERT INTO compliance_items (tax_year, item_key, title, authority, due_date, notes, status)
         VALUES (?, ?, ?, ?, ?, ?, 'open')`,
        [year, def.item_key, def.title, def.authority, def.due_date, def.notes]
      );
    }
  });
  byKey.forEach((row) => {
    if (row.status !== 'done') core.database().run(`DELETE FROM compliance_items WHERE id = ?`, [row.id]);
  });
  persist();
  return listComplianceItems(year);
}

function listComplianceItems(taxYear) {
  assertDb();
  const year = Number(taxYear) || currentYear();
  return queryAll(`SELECT * FROM compliance_items WHERE tax_year = ? ORDER BY due_date, id`, [year]);
}

function updateComplianceItem(id, status) {
  assertDb();
  const value = String(status || 'open').toLowerCase();
  if (!['open', 'done', 'na'].includes(value)) throw new Error('Invalid status');
  core.database().run(
    `UPDATE compliance_items SET status=?, completed_at=CASE WHEN ?='done' THEN datetime('now') ELSE NULL END WHERE id=?`,
    [value, value, Number(id)]
  );
  persist();
  return queryAll(`SELECT * FROM compliance_items WHERE id = ?`, [Number(id)])[0];
}

function salesTaxSummary(year) {
  const y = Number(year) || currentYear();
  const rows = queryAll(`SELECT COALESCE(SUM(taxable_subtotal),0) AS taxable_sales,
              COALESCE(SUM(sales_tax_amount),0) AS tax_collected,
              COUNT(*) AS invoice_count
       FROM invoices
       WHERE deleted_at IS NULL AND taxable = 1 AND status IN ('sent','paid')
         AND substr(issue_date,1,4)=?`, [String(y)])[0];
  const profile = getEntityProfile();
  const revenue = booksRevenueExpenses(y).revenue;
  return {
    year: y,
    taxableSales: money(rows.taxable_sales),
    taxCollected: money(rows.tax_collected),
    invoiceCount: Number(rows.invoice_count || 0),
    defaultRate: profile.default_sales_tax_rate,
    stateRate: SALES_TAX.stateRate,
    combinedMax: SALES_TAX.combinedMax,
    nexusThreshold: SALES_TAX.remoteNexusRevenue,
    nexusAlert: revenue >= SALES_TAX.remoteNexusRevenue,
    notes:
      'Taxable sales are the tax base stored on each posted invoice (after discounts and non-taxable lines). Texas sales tax is stated separately on the invoice PDF. Confirm taxable-service classifications and local rates before filing.',
  };
}

function getTaxAccounting(taxYear) {
  assertDb();
  const year = Number(taxYear) || currentYear();
  const profile = getEntityProfile();
  if (Number(profile.tax_year) !== year) {
    core.database().run(`UPDATE entity_profile SET tax_year=?, updated_at=datetime('now') WHERE id=1`, [year]);
    persist();
  }
  const books = booksRevenueExpenses(year);
  const calendar = syncComplianceCalendar(year);
  const entity = ENTITY_TYPES[profile.entity_type] || ENTITY_TYPES.smllc_disregarded;
  const se =
    entity.ownerVsEmployee === 'owner_draws'
      ? estimateSelfEmployment(books.netProfit)
      : {
          applicable: false,
          total: 0,
          notes: 'SE estimate applies to disregarded/partnership owners; S-corp uses wages/FICA instead.',
        };
  const franchise = franchiseCalculator(books.revenue, books.cogs, 0);
  const salesTax = salesTaxSummary(year);
  const form1099 = vendorPayTotals(year);
  return {
    disclaimer:
      'Educational tax-accounting helpers for Texas LLCs. Not tax advice and not an e-file product. Verify with IRS/Comptroller/CPA.',
    profile: getEntityProfile(),
    books,
    franchise,
    selfEmployment: se,
    qbi:
      books.netProfit > 0
        ? {
            maxIllustration: money(books.netProfit * QBI.maxPercent),
            notes: 'Upper-bound QBI illustration (20% × books net); limitations may apply.',
          }
        : { maxIllustration: 0, notes: 'No QBI illustration without profit.' },
    salesTax,
    form1099,
    calendar,
    constants: {
      franchiseThreshold: FRANCHISE.noTaxDueThreshold,
      salesTaxCombinedMax: SALES_TAX.combinedMax,
      bppExemption: BPP.exemptionPerLocation2026,
      form1099Threshold: FORM_1099.necThreshold,
    },
  };
}

module.exports = {
  booksRevenueExpenses,
  estimateSelfEmployment,
  franchiseCalculator,
  buildComplianceDefs,
  syncComplianceCalendar,
  listComplianceItems,
  updateComplianceItem,
  salesTaxSummary,
  getTaxAccounting,
};
