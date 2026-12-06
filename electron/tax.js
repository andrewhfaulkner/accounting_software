const {
  CLASSIFICATIONS,
  FRANCHISE,
  SELF_EMPLOYMENT,
  ESTIMATED,
  SALES_TAX,
  UNEMPLOYMENT,
  BUSINESS_PERSONAL_PROPERTY,
  QBI,
} = require('./tax-constants');

function nextYearLabel(monthDay, taxYear) {
  // January estimated payment after year-end belongs to the following calendar date year.
  if (monthDay.startsWith('01-')) {
    return `${taxYear + 1}-${monthDay}`;
  }
  return `${taxYear}-${monthDay}`;
}

function buildFilingDefs(profile, taxYear, books) {
  const classification = CLASSIFICATIONS[profile.classification] || CLASSIFICATIONS.smllc_disregarded;
  const defs = [];

  defs.push({
    filing_key: 'federal_income',
    title: classification.federalForm,
    authority: 'Federal',
    due_date: `${taxYear}-${classification.federalDue}`,
    form_hint: classification.federalForm,
    notes:
      'From Texas LLC Taxes research: federal due dates for calendar-year entities. Owners still report pass-through amounts on their personal returns.',
  });

  if (classification.seTaxLikely) {
    ESTIMATED.dueMonthDays.forEach((md, index) => {
      defs.push({
        filing_key: `federal_estimated_${index + 1}`,
        title: `${ESTIMATED.form} quarterly estimate #${index + 1}`,
        authority: 'Federal',
        due_date: nextYearLabel(md, taxYear),
        form_hint: ESTIMATED.form,
        notes: `Pass-through owners generally make quarterly estimates if they expect to owe $${ESTIMATED.oweThreshold.toLocaleString()} or more after withholding/credits. Covers income tax and self-employment tax.`,
      });
    });
  }

  if (profile.has_employees) {
    [
      { key: '941_q1', title: 'Form 941 (Q1)', due: `${taxYear}-04-30` },
      { key: '941_q2', title: 'Form 941 (Q2)', due: `${taxYear}-07-31` },
      { key: '941_q3', title: 'Form 941 (Q3)', due: `${taxYear}-10-31` },
      { key: '941_q4', title: 'Form 941 (Q4)', due: `${taxYear + 1}-01-31` },
    ].forEach((item) => {
      defs.push({
        filing_key: item.key,
        title: item.title,
        authority: 'Federal',
        due_date: item.due,
        form_hint: 'Form 941',
        notes:
          'Quarterly employment-tax return for income-tax withholding plus employer/employee Social Security and Medicare. A disregarded SMLLC uses its own EIN for employment-tax reporting.',
      });
    });
    defs.push({
      filing_key: '940_annual',
      title: 'Form 940 (annual FUTA)',
      authority: 'Federal',
      due_date: `${taxYear + 1}-01-31`,
      form_hint: 'Form 940',
      notes:
        'Annual FUTA — research cites 6.0% on the first $7,000 of wages per employee, usually reduced to a 0.6% net rate via the state credit.',
    });

    UNEMPLOYMENT.quarterlyDue.forEach((md, index) => {
      const dueYear = md.startsWith('01-') ? taxYear + 1 : taxYear;
      defs.push({
        filing_key: `twc_ui_q${index + 1}`,
        title: `Texas UI wage report Q${index + 1}`,
        authority: 'Texas Workforce Commission',
        due_date: `${dueYear}-${md}`,
        form_hint: 'TWC quarterly wage report',
        notes: `Taxable wage base is the first $${UNEMPLOYMENT.wageBase.toLocaleString()} per employee. 2026 new-employer rate cited as 2.70% (or industry average if higher). Texas has no state income-tax withholding.`,
      });
    });
  }

  defs.push({
    filing_key: 'tx_pir',
    title: FRANCHISE.pirForm,
    authority: 'Texas Comptroller',
    due_date: `${taxYear + 1}-${FRANCHISE.dueMonthDay}`,
    form_hint: 'Form 05-102 / 05-167',
    notes:
      'Required even when under the franchise no-tax-due threshold. Lists officers/managers/members and registered agent. Failure to file can lead to forfeiture of the right to transact business in Texas. Due May 15 (next business day if weekend/holiday) for the report year.',
  });

  const overFranchise = books.invoiceRevenue >= FRANCHISE.noTaxDueThreshold;
  defs.push({
    filing_key: 'tx_franchise',
    title: overFranchise
      ? 'Texas franchise tax report (tax may be due)'
      : 'Texas franchise tax report (no tax due if under threshold)',
    authority: 'Texas Comptroller',
    due_date: `${taxYear + 1}-${FRANCHISE.dueMonthDay}`,
    form_hint: 'Franchise tax report',
    notes: overFranchise
      ? `Books invoice revenue is at/above the $${FRANCHISE.noTaxDueThreshold.toLocaleString()} no-tax-due threshold. Standard rate 0.75% of taxable margin; retail/wholesale 0.375%; EZ Computation 0.331% of apportioned revenue if annualized total revenue ≤ $${FRANCHISE.ezRevenueCap.toLocaleString()}. Confirm official total revenue and margin with a tax professional.`
      : `No-tax-due threshold is $${FRANCHISE.noTaxDueThreshold.toLocaleString()} annualized total revenue. At or below that amount, no franchise tax is owed; still file the PIR/OIR. The former No Tax Due Report was discontinued for reports due on/after Jan 1, 2024.`,
  });

  if (profile.sells_taxable_items) {
    defs.push({
      filing_key: 'tx_sales_tax',
      title: 'Texas sales & use tax returns',
      authority: 'Texas Comptroller',
      due_date: `${taxYear}-01-${String(SALES_TAX.returnDueDay).padStart(2, '0')}`,
      form_hint: 'Sales tax return',
      notes: `State rate 6.25%; locals may add up to 2% (combined max 8.25%). Filing frequency is assigned by the Comptroller. Returns due on the 20th of the month following the reporting period. File even for zero-sales periods. Remote-seller nexus generally at $${SALES_TAX.remoteNexusRevenue.toLocaleString()} Texas revenue in the preceding 12 months.`,
    });
  }

  defs.push({
    filing_key: 'tx_bpp',
    title: `Business personal property rendition (${BUSINESS_PERSONAL_PROPERTY.renditionForm})`,
    authority: 'Local appraisal district',
    due_date: `${taxYear}-${BUSINESS_PERSONAL_PROPERTY.dueMonthDay}`,
    form_hint: BUSINESS_PERSONAL_PROPERTY.renditionForm,
    notes: `Beginning tax year 2026, $${BUSINESS_PERSONAL_PROPERTY.exemptionPerLocation2026.toLocaleString()} exemption per location. If appraised value is at/under the exemption, no tax is typically owed and rendition may be reduced/eliminated. Otherwise file by April 15 (extendable to May 15 on written request).`,
  });

  return defs;
}

function estimateSelfEmploymentTax(netProfit) {
  const net = Number(netProfit) || 0;
  if (net <= 0) {
    return {
      applicable: true,
      netProfit: net,
      netEarnings: 0,
      socialSecurity: 0,
      medicare: 0,
      total: 0,
      halfDeduction: 0,
      notes: 'No SE tax estimate when net profit is zero or negative.',
    };
  }
  const netEarnings = net * SELF_EMPLOYMENT.netEarningsFactor;
  const ssBase = Math.min(netEarnings, SELF_EMPLOYMENT.socialSecurityWageBase2026);
  const socialSecurity = ssBase * SELF_EMPLOYMENT.socialSecurityRate;
  const medicare = netEarnings * SELF_EMPLOYMENT.medicareRate;
  const total = socialSecurity + medicare;
  return {
    applicable: true,
    netProfit: net,
    netEarnings,
    socialSecurity,
    medicare,
    total,
    halfDeduction: total / 2,
    wageBase: SELF_EMPLOYMENT.socialSecurityWageBase2026,
    notes:
      'Schedule SE style estimate from the research: net profit × 92.35%, then 12.4% Social Security up to the $184,500 (2026) wage base plus 2.9% Medicare on all net earnings. Additional 0.9% Medicare above $200k single / $250k MFJ is not auto-applied here. One-half of SE tax is deductible above-the-line. Illustrative only.',
  };
}

function franchiseSnapshot(invoiceRevenue) {
  const revenue = Number(invoiceRevenue) || 0;
  const underThreshold = revenue < FRANCHISE.noTaxDueThreshold;
  const ezEligible = revenue <= FRANCHISE.ezRevenueCap;
  return {
    threshold: FRANCHISE.noTaxDueThreshold,
    invoiceRevenue: revenue,
    underThreshold,
    status: underThreshold
      ? 'Under no-tax-due threshold — PIR/OIR still required; no franchise tax owed on this books measure.'
      : 'At or above no-tax-due threshold on books invoice revenue — franchise tax report and possible tax due.',
    rates: {
      standard: FRANCHISE.standardRate,
      retailWholesale: FRANCHISE.retailWholesaleRate,
      ez: FRANCHISE.ezRate,
    },
    ezEligible,
    ezIllustrativeTax: !underThreshold && ezEligible ? revenue * FRANCHISE.ezRate : null,
    notes:
      'Franchise tax uses Comptroller “total revenue,” not necessarily invoice totals in this app. EZ figure shown only as 0.331% × books invoice revenue when over the threshold and ≤ $20M; Long Form margin (70% of revenue, COGS, compensation, or statutory deduction) is not computed here because those inputs are not fully tracked.',
  };
}

function qbiIllustration(netProfit) {
  const net = Number(netProfit) || 0;
  if (net <= 0) {
    return { applicable: false, maxIllustration: 0, notes: 'No QBI illustration without positive profit.' };
  }
  return {
    applicable: true,
    maxIllustration: net * QBI.maxPercent,
    percent: QBI.maxPercent,
    notes: `${QBI.code}: up to 20% of qualified business income for pass-throughs, subject to limitations, SSTB rules, and wage/UBIA tests. This app only shows 20% × books net profit as an upper-bound illustration.`,
  };
}

function recordsChecklist(books) {
  return [
    {
      id: 'invoices',
      label: 'Income / receipts',
      source: 'Invoices tab',
      count: books.invoiceCount,
      amount: books.invoiceRevenue,
      detail: 'Invoice totals for the tax year (all non-deleted invoices by issue date).',
    },
    {
      id: 'expenses',
      label: 'Ordinary business expenses',
      source: 'Expenses tab',
      count: books.expenseCount,
      amount: books.expenseTotal,
      detail: 'Expense totals for the tax year by date — feed Schedule C / margin support.',
    },
    {
      id: 'expense_categories',
      label: 'Expense categories',
      source: 'Expenses tab',
      count: books.categories.length,
      amount: null,
      detail: books.categories.length
        ? `Categories in use: ${books.categories.join(', ')}`
        : 'No categorized expenses yet. Categories help separate COGS-like costs vs compensation-like costs for franchise margin work with a CPA.',
    },
    {
      id: 'clients',
      label: 'Customer / payer records',
      source: 'Clients tab',
      count: books.clientCount,
      amount: null,
      detail: 'Useful for Forms 1099 and audit support when paying vendors or documenting customers.',
    },
  ];
}

module.exports = {
  CLASSIFICATIONS,
  FRANCHISE,
  SELF_EMPLOYMENT,
  ESTIMATED,
  SALES_TAX,
  UNEMPLOYMENT,
  BUSINESS_PERSONAL_PROPERTY,
  QBI,
  buildFilingDefs,
  estimateSelfEmploymentTax,
  franchiseSnapshot,
  qbiIllustration,
  recordsChecklist,
};
