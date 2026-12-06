/**
 * Figures and rules taken only from Texas_LLC_Taxes_Research.pdf
 * (2026/2027 report cycle). Educational prep helpers — not tax advice.
 */

const CLASSIFICATIONS = {
  smllc_disregarded: {
    id: 'smllc_disregarded',
    label: 'Single-member LLC (disregarded)',
    federalForm: 'Owner Form 1040 + Schedule C/E/F',
    federalDue: '04-15',
    paysEntityFederalReturn: false,
    seTaxLikely: true,
  },
  multi_partnership: {
    id: 'multi_partnership',
    label: 'Multi-member LLC (partnership default)',
    federalForm: 'Form 1065 + Schedule K-1s',
    federalDue: '03-15',
    paysEntityFederalReturn: true,
    seTaxLikely: true,
  },
  s_corp: {
    id: 's_corp',
    label: 'LLC taxed as S-corporation',
    federalForm: 'Form 1120-S + Schedule K-1s',
    federalDue: '03-15',
    paysEntityFederalReturn: true,
    seTaxLikely: false,
  },
  c_corp: {
    id: 'c_corp',
    label: 'LLC taxed as C-corporation',
    federalForm: 'Form 1120',
    federalDue: '04-15',
    paysEntityFederalReturn: true,
    seTaxLikely: false,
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
  pirForm: 'Public Information Report (Form 05-102) or Ownership Information Report (Form 05-167)',
};

const SELF_EMPLOYMENT = {
  netEarningsFactor: 0.9235,
  socialSecurityRate: 0.124,
  medicareRate: 0.029,
  combinedRate: 0.153,
  socialSecurityWageBase2026: 184_500,
  additionalMedicareRate: 0.009,
  additionalMedicareThresholdSingle: 200_000,
  additionalMedicareThresholdMfj: 250_000,
};

const ESTIMATED = {
  oweThreshold: 1_000,
  dueMonthDays: ['04-15', '06-15', '09-15', '01-15'],
  form: 'Form 1040-ES',
};

const SALES_TAX = {
  stateRate: 0.0625,
  localMax: 0.02,
  combinedMax: 0.0825,
  remoteNexusRevenue: 500_000,
  returnDueDay: 20,
};

const UNEMPLOYMENT = {
  wageBase: 9_000,
  newEmployerRate2026: 0.027,
  quarterlyDue: ['04-30', '07-31', '10-31', '01-31'],
};

const BUSINESS_PERSONAL_PROPERTY = {
  exemptionPerLocation2026: 125_000,
  renditionForm: 'Form 50-144',
  dueMonthDay: '04-15',
  extensionMonthDay: '05-15',
};

const QBI = {
  maxPercent: 0.2,
  code: 'IRC § 199A',
};

module.exports = {
  CLASSIFICATIONS,
  FRANCHISE,
  SELF_EMPLOYMENT,
  ESTIMATED,
  SALES_TAX,
  UNEMPLOYMENT,
  BUSINESS_PERSONAL_PROPERTY,
  QBI,
};
