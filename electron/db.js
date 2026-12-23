const { ENTITY_TYPES, SALES_TAX } = require('./tax-constants');
const core = require('./db/core');
const schema = require('./db/schema');
const settings = require('./db/settings');
const accounts = require('./db/accounts');
const journal = require('./db/journal');
const reports = require('./db/reports');
const customers = require('./db/customers');
const vendors = require('./db/vendors');
const invoices = require('./db/invoices');
const expenses = require('./db/expenses');
const company = require('./db/company');
const tax = require('./db/tax');

const api = {
  initDatabase: schema.initDatabase,
  persist: core.persist,
  flushPersist: core.flushPersist,
  getDatabasePath: settings.getDatabasePath,
  listLinkedDatabases: settings.listLinkedDatabases,
  linkDatabase: settings.linkDatabase,
  markLinkedConnection: settings.markLinkedConnection,
  linkedDatabaseRow: settings.linkedDatabaseRow,
  unlinkDatabase: settings.unlinkDatabase,
  backupLinkedDatabase: settings.backupLinkedDatabase,
  backupAllLinkedDatabases: settings.backupAllLinkedDatabases,
  backupState: settings.backupState,
  backupCompanyFile: settings.backupCompanyFile,
  restoreCompanyFile: settings.restoreCompanyFile,
  setRemoteMeta: settings.setRemoteMeta,
  setAzureSettings: settings.setAzureSettings,
  recordAzureBackup: settings.recordAzureBackup,
  setPersonalBackup: settings.setPersonalBackup,
  recordPersonalBackup: settings.recordPersonalBackup,
  recordBackupTarget: settings.recordBackupTarget,
  backupTargetLabel: settings.backupTargetLabel,
  recordRemoteResult: settings.recordRemoteResult,
  franchisePreview: (revenue, cogs, compensation) => tax.franchiseCalculator(revenue, cogs, compensation),
  listAccounts: accounts.listAccounts,
  createAccount: accounts.createAccount,
  updateAccount: accounts.updateAccount,
  listJournalEntries: journal.listJournalEntries,
  createJournalEntry: journal.createJournalEntry,
  getJournalEntry: journal.getJournalEntry,
  profitAndLoss: reports.profitAndLoss,
  balanceSheet: reports.balanceSheet,
  trialBalance: reports.trialBalance,
  cashFlowSimple: reports.cashFlowSimple,
  listCustomers: customers.listCustomers,
  getCustomer: customers.getCustomer,
  getCustomerByAccountNumber: customers.getCustomerByAccountNumber,
  nextCustomerAccountNumber: customers.nextCustomerAccountNumber,
  listWorkLogs: customers.listWorkLogs,
  createWorkLog: customers.createWorkLog,
  deleteWorkLog: customers.deleteWorkLog,
  createCustomer: customers.createCustomer,
  updateCustomer: customers.updateCustomer,
  deleteCustomer: customers.deleteCustomer,
  listVendors: vendors.listVendors,
  getVendor: vendors.getVendor,
  createVendor: vendors.createVendor,
  updateVendor: vendors.updateVendor,
  deleteVendor: vendors.deleteVendor,
  vendorPayTotals: vendors.vendorPayTotals,
  listInvoices: invoices.listInvoices,
  getInvoice: invoices.getInvoice,
  createInvoice: invoices.createInvoice,
  updateInvoice: invoices.updateInvoice,
  deleteInvoice: invoices.deleteInvoice,
  listExpenses: expenses.listExpenses,
  getExpense: expenses.getExpense,
  createExpense: expenses.createExpense,
  updateExpense: expenses.updateExpense,
  deleteExpense: expenses.deleteExpense,
  getEntityProfile: company.getEntityProfile,
  getCompanyProfile: company.getCompanyProfile,
  updateCompanyProfile: company.updateCompanyProfile,
  setCompanyLogo: company.setCompanyLogo,
  clearCompanyLogo: company.clearCompanyLogo,
  companyProfileComplete: company.companyProfileComplete,
  updateEntityProfile: company.updateEntityProfile,
  formatInvoiceNumber: invoices.formatInvoiceNumber,
  getIssuedInvoiceModel: invoices.getIssuedInvoiceModel,
  recordInvoicePdf: invoices.recordInvoicePdf,
  getTaxAccounting: tax.getTaxAccounting,
  listComplianceItems: tax.listComplianceItems,
  updateComplianceItem: tax.updateComplianceItem,
  salesTaxSummary: tax.salesTaxSummary,
  listAuditEvents: reports.listAuditEvents,
  dashboard: reports.dashboard,
  ENTITY_TYPES,
  SALES_TAX,
};

core.setCrmApi(
  require('./crm').createCrm({
    getDb: () => core.database(),
    rowsFrom: core.rowsFrom,
    queryAll: core.queryAll,
    assertDb: core.assertDb,
    persist: core.persist,
    lastId: core.lastId,
    money: core.money,
    today: core.today,
    audit: core.audit,
    getCustomer: customers.getCustomer,
    createCustomer: customers.createCustomer,
    updateCustomer: customers.updateCustomer,
    listCustomers: customers.listCustomers,
    getEntityProfile: company.getEntityProfile,
    createInvoice: invoices.createInvoice,
    getInvoice: invoices.getInvoice,
  })
);

core.setWorkApi(
  require('./client-work').createClientWork({
    getDb: () => core.database(),
    rowsFrom: core.rowsFrom,
    queryAll: core.queryAll,
    assertDb: core.assertDb,
    persist: core.persist,
    lastId: core.lastId,
    money: core.money,
    today: core.today,
    audit: core.audit,
    getCustomer: customers.getCustomer,
    createInvoice: invoices.createInvoice,
    getInvoice: invoices.getInvoice,
    createExpense: expenses.createExpense,
    createJournalEntry: journal.createJournalEntry,
    accountByCode: accounts.accountByCode,
  })
);

core.crmApi().setDealWonHook((source) => core.workApi().ensureFromWonSource(source));

core.setContractsApi(
  require('./contracts').createContracts({
    getDb: () => core.database(),
    queryAll: core.queryAll,
    assertDb: core.assertDb,
    persist: core.persist,
    lastId: core.lastId,
    money: core.money,
    today: core.today,
    audit: core.audit,
    getCustomer: customers.getCustomer,
  })
);

api.listContracts = (...args) => core.contractsApi().listContracts(...args);
api.getContract = (...args) => core.contractsApi().getContract(...args);
api.createContract = (...args) => core.contractsApi().createContract(...args);
api.updateContract = (...args) => core.contractsApi().updateContract(...args);
api.setContractStatus = (...args) => core.contractsApi().setContractStatus(...args);
api.deleteContract = (...args) => core.contractsApi().deleteContract(...args);
api.listContractReminders = (...args) => core.contractsApi().listReminders(...args);
api.dismissContractReminder = (...args) => core.contractsApi().dismissReminder(...args);
api.contractSummaryPdf = (...args) => core.contractsApi().summaryPdfBuffer(...args);

api.crmStages = () => core.crmApi().DEAL_STAGES;
api.listProducts = (...args) => core.crmApi().listProducts(...args);
api.getProduct = (...args) => core.crmApi().getProduct(...args);
api.createProduct = (...args) => core.crmApi().createProduct(...args);
api.updateProduct = (...args) => core.crmApi().updateProduct(...args);
api.deleteProduct = (...args) => core.crmApi().deleteProduct(...args);
api.listDeals = (...args) => core.crmApi().listDeals(...args);
api.getDeal = (...args) => core.crmApi().getDeal(...args);
api.createDeal = (...args) => core.crmApi().createDeal(...args);
api.updateDeal = (...args) => core.crmApi().updateDeal(...args);
api.deleteDeal = (...args) => core.crmApi().deleteDeal(...args);
api.convertDealToInvoice = (...args) => core.crmApi().convertDealToInvoice(...args);
api.listActivities = (...args) => core.crmApi().listActivities(...args);
api.createActivity = (...args) => core.crmApi().createActivity(...args);
api.updateActivity = (...args) => core.crmApi().updateActivity(...args);
api.completeActivity = (...args) => core.crmApi().completeActivity(...args);
api.deleteActivity = (...args) => core.crmApi().deleteActivity(...args);
api.listQuotes = (...args) => core.crmApi().listQuotes(...args);
api.getQuote = (...args) => core.crmApi().getQuote(...args);
api.createQuote = (...args) => core.crmApi().createQuote(...args);
api.updateQuote = (...args) => core.crmApi().updateQuote(...args);
api.acceptQuote = (...args) => core.crmApi().acceptQuote(...args);
api.declineQuote = (...args) => core.crmApi().declineQuote(...args);
api.crmSummary = (...args) => core.crmApi().crmSummary(...args);
api.matchCustomer = (...args) => core.crmApi().matchCustomer(...args);
api.findDuplicateCustomers = (...args) => core.crmApi().findDuplicateCustomers(...args);
api.importCustomers = (...args) => core.crmApi().importCustomers(...args);
api.listMembers = (...args) => core.workApi().listMembers(...args);
api.getMember = (...args) => core.workApi().getMember(...args);
api.createMember = (...args) => core.workApi().createMember(...args);
api.updateMember = (...args) => core.workApi().updateMember(...args);
api.deleteMember = (...args) => core.workApi().deleteMember(...args);
api.listEngagements = (...args) => core.workApi().listEngagements(...args);
api.getEngagement = (...args) => core.workApi().getEngagement(...args);
api.createEngagement = (...args) => core.workApi().createEngagement(...args);
api.updateEngagement = (...args) => core.workApi().updateEngagement(...args);
api.deleteEngagement = (...args) => core.workApi().deleteEngagement(...args);
api.listTasks = (...args) => core.workApi().listTasks(...args);
api.createTask = (...args) => core.workApi().createTask(...args);
api.updateTask = (...args) => core.workApi().updateTask(...args);
api.deleteTask = (...args) => core.workApi().deleteTask(...args);
api.listTime = (...args) => core.workApi().listTime(...args);
api.getTime = (...args) => core.workApi().getTime(...args);
api.createTime = (...args) => core.workApi().createTime(...args);
api.updateTime = (...args) => core.workApi().updateTime(...args);
api.approveTime = (...args) => core.workApi().approveTime(...args);
api.deleteTime = (...args) => core.workApi().deleteTime(...args);
api.startTimer = (...args) => core.workApi().startTimer(...args);
api.stopTimer = (...args) => core.workApi().stopTimer(...args);
api.runningTimer = (...args) => core.workApi().runningTimer(...args);
api.recordRetainerReceipt = (...args) => core.workApi().recordRetainerReceipt(...args);
api.recognizeRetainer = (...args) => core.workApi().recognizeRetainer(...args);
api.recordPassThrough = (...args) => core.workApi().recordPassThrough(...args);
api.draftWorkInvoice = (...args) => core.workApi().draftWorkInvoice(...args);
api.customerWork = (...args) => core.workApi().customerWork(...args);
api.workProfitability = (...args) => core.workApi().profitability(...args);

api.listClients = (...args) => api.listCustomers(...args);
api.getClient = (...args) => api.getCustomer(...args);
api.createClient = (payload = {}) =>
  api.createCustomer({
    ...payload,
    email: payload.email || (String(payload.contact || '').includes('@') ? payload.contact : ''),
  });
api.updateClient = (...args) => api.updateCustomer(...args);
api.deleteClient = (...args) => api.deleteCustomer(...args);
api.getClientCrm = () => ({ notes: [], followups: [] });
api.listOpenFollowups = () => [];
api.addClientNote = () => ({ ok: true });
api.addClientFollowup = () => ({ ok: true });
api.completeClientFollowup = () => ({ ok: true });
api.getExpenseCategories = () => [];
api.getTaxPrep = (year) => {
  const tax = api.getTaxAccounting(year);
  return {
    ...tax,
    filings: (tax.calendar || []).map((item) => ({ ...item, filing_key: item.item_key })),
  };
};
api.updateTaxProfile = (...args) => api.updateEntityProfile(...args);
api.updateTaxFilingStatus = (...args) => api.updateComplianceItem(...args);

module.exports = api;
