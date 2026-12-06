/**
 * Texas / federal figures aligned with Small_Business_Accounting_Software_Capabilities.docx
 * and the earlier Texas LLC research (2026/2027 cycle). Educational helpers only.
 */

const ENTITY_TYPES = {
  smllc_disregarded: {
    id: 'smllc_disregarded',
    label: 'Single-member LLC (disregarded)',
    taxMapping: 'Schedule C',
    ownerVsEmployee: 'owner_draws',
  },
  multi_partnership: {
    id: 'multi_partnership',
    label: 'Multi-member LLC (partnership)',
    taxMapping: 'Form 1065 / K-1',
    ownerVsEmployee: 'owner_draws',
  },
  s_corp: {
    id: 's_corp',
    label: 'LLC taxed as S-corporation',
    taxMapping: 'Form 1120-S / K-1 + W-2',
    ownerVsEmployee: 'salary_and_distributions',
  },
  c_corp: {
    id: 'c_corp',
    label: 'LLC taxed as C-corporation',
    taxMapping: 'Form 1120',
    ownerVsEmployee: 'salary',
  },
};

const FRANCHISE = {
  noTaxDueThreshold: 2_650_000,
  standardRate: 0.0075,
  retailWholesaleRate: 0.00375,
  ezRate: 0.00331,
  ezRevenueCap: 20_000_000,
  compensationDeductionLimit: 480_000,
  dueMonthDay: '05-15',
};

const SALES_TAX = {
  stateRate: 0.0625,
  localMax: 0.02,
  combinedMax: 0.0825,
  remoteNexusRevenue: 500_000,
};

const SELF_EMPLOYMENT = {
  netEarningsFactor: 0.9235,
  socialSecurityRate: 0.124,
  medicareRate: 0.029,
  socialSecurityWageBase2026: 184_500,
};

const ESTIMATED = {
  oweThreshold: 1_000,
  dueMonthDays: ['04-15', '06-15', '09-15', '01-15'],
};

const BPP = {
  exemptionPerLocation2026: 125_000,
  dueMonthDay: '04-15',
};

const UNEMPLOYMENT = {
  wageBase: 9_000,
  newEmployerRate2026: 0.027,
};

const FORM_1099 = {
  necThreshold: 600,
};

const QBI = { maxPercent: 0.2 };

module.exports = {
  ENTITY_TYPES,
  FRANCHISE,
  SALES_TAX,
  SELF_EMPLOYMENT,
  ESTIMATED,
  BPP,
  UNEMPLOYMENT,
  FORM_1099,
  QBI,
};
