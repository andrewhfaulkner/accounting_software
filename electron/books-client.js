const https = require('https');

let connection = null;

function connect(next) {
  connection = next;
}

function current() {
  if (!connection) throw new Error('The local books service is not running.');
  return connection;
}

function query(params = {}) {
  const search = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    if (typeof value === 'boolean') search.set(key, value ? '1' : '0');
    else search.set(key, String(value));
  });
  const text = search.toString();
  return text ? `?${text}` : '';
}

function request(method, path, body) {
  const { port } = current();
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body ?? {}), 'utf8');
    const req = https.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method,
        rejectUnauthorized: false,
        headers: payload
          ? { 'Content-Type': 'application/json', 'Content-Length': payload.length, Accept: 'application/json' }
          : { Accept: 'application/json' },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed = null;
          try {
            parsed = text ? JSON.parse(text) : null;
          } catch (error) {
            reject(new Error('The local books service returned an unreadable response.'));
            return;
          }
          if (res.statusCode >= 400) {
            reject(new Error((parsed && parsed.error) || `Local books service error (${res.statusCode}).`));
            return;
          }
          resolve(parsed);
        });
      }
    );
    req.on('error', (error) => {
      reject(new Error(error.message || 'The local books service is not reachable.'));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function getDatabasePath() {
  return current().booksPath;
}

function backupTargetLabel(state) {
  const target = String((state && state.last_backup_target) || '');
  if (target === 'both') return 'Azure and personal';
  if (target === 'azure') return 'Azure';
  if (target === 'personal') return 'personal';
  if (state && state.last_local_backup_at) return 'local';
  return '';
}

const api = {
  connect,
  getDatabasePath,
  backupTargetLabel,
  flushPersist: async () => {},
  persist: async () => {},
  dashboard: (year) => request('GET', `/dashboard${query({ year })}`),
  listAccounts: (opts = {}) =>
    request('GET', `/accounts${query({ active_only: opts.activeOnly === false ? '0' : '1' })}`),
  createAccount: (payload) => request('POST', '/accounts', payload || {}),
  updateAccount: (id, payload) => request('PUT', `/accounts/${id}`, payload || {}),
  listJournalEntries: (filters = {}) => request('GET', `/journals${query({ from: filters.from, to: filters.to })}`),
  createJournalEntry: (payload) => request('POST', '/journals', payload || {}),
  getJournalEntry: (id) => request('GET', `/journals/${id}`),
  profitAndLoss: ({ year } = {}) => request('GET', `/reports/pl${query({ year })}`),
  balanceSheet: ({ asOf } = {}) => request('GET', `/reports/bs${query({ as_of: asOf })}`),
  trialBalance: ({ year } = {}) => request('GET', `/reports/trial-balance${query({ year })}`),
  cashFlowSimple: ({ year } = {}) => request('GET', `/reports/cf${query({ year })}`),
  listCustomers: (filters = {}) => request('GET', `/customers${query({ search: filters.search })}`),
  getCustomer: (id) => request('GET', `/customers/${id}`),
  getCustomerByAccountNumber: (accountNumber) =>
    request('GET', `/customers/account/${encodeURIComponent(accountNumber)}`),
  nextCustomerAccountNumber: async () => (await request('GET', '/customers/next-account')).account_number,
  createCustomer: (payload) => request('POST', '/customers', payload || {}),
  updateCustomer: (id, payload) => request('PUT', `/customers/${id}`, payload || {}),
  deleteCustomer: (id) => request('DELETE', `/customers/${id}`),
  listWorkLogs: (filters = {}) => request('GET', `/work-logs${query({ customer_id: filters.customer_id })}`),
  createWorkLog: (payload) => request('POST', '/work-logs', payload || {}),
  deleteWorkLog: (id) => request('DELETE', `/work-logs/${id}`),
  listMembers: (filters = {}) => request('GET', `/work/members${query({ active_only: filters.activeOnly })}`),
  getMember: (id) => request('GET', `/work/members/${id}`),
  createMember: (payload) => request('POST', '/work/members', payload || {}),
  updateMember: (id, payload) => request('PUT', `/work/members/${id}`, payload || {}),
  deleteMember: (id) => request('DELETE', `/work/members/${id}`),
  listEngagements: (filters = {}) =>
    request(
      'GET',
      `/work/engagements${query({
        search: filters.search,
        customer_id: filters.customer_id,
        status: filters.status,
        engagement_type: filters.engagement_type,
      })}`
    ),
  getEngagement: (id) => request('GET', `/work/engagements/${id}`),
  createEngagement: (payload) => request('POST', '/work/engagements', payload || {}),
  updateEngagement: (id, payload) => request('PUT', `/work/engagements/${id}`, payload || {}),
  deleteEngagement: (id) => request('DELETE', `/work/engagements/${id}`),
  listTasks: (filters = {}) =>
    request('GET', `/work/tasks${query({ engagement_id: filters.engagement_id, customer_id: filters.customer_id })}`),
  createTask: (payload) => request('POST', '/work/tasks', payload || {}),
  updateTask: (id, payload) => request('PUT', `/work/tasks/${id}`, payload || {}),
  deleteTask: (id) => request('DELETE', `/work/tasks/${id}`),
  listTime: (filters = {}) =>
    request(
      'GET',
      `/work/time${query({
        customer_id: filters.customer_id,
        engagement_id: filters.engagement_id,
        status: filters.status,
        search: filters.search,
        unbilled: filters.unbilled,
      })}`
    ),
  createTime: (payload) => request('POST', '/work/time', payload || {}),
  updateTime: (id, payload) => request('PUT', `/work/time/${id}`, payload || {}),
  approveTime: (payload) => request('POST', '/work/time/approve', payload || {}),
  deleteTime: (id) => request('DELETE', `/work/time/${id}`),
  startTimer: (payload) => request('POST', '/work/time/start', payload || {}),
  stopTimer: (id) => request('POST', `/work/time/${id}/stop`, {}),
  runningTimer: () => request('GET', '/work/time/running'),
  recordRetainerReceipt: (payload) => request('POST', '/work/retainers/receipts', payload || {}),
  recognizeRetainer: (payload) => request('POST', '/work/retainers/recognitions', payload || {}),
  recordPassThrough: (payload) => request('POST', '/work/passthrough', payload || {}),
  draftWorkInvoice: (payload) => request('POST', '/work/invoices', payload || {}),
  customerWork: (id, year) => request('GET', `/work/customers/${id}${query({ year })}`),
  workProfitability: (year) => request('GET', `/work/profitability${query({ year })}`),
  listVendors: (filters = {}) => request('GET', `/vendors${query({ search: filters.search })}`),
  getVendor: (id) => request('GET', `/vendors/${id}`),
  createVendor: (payload) => request('POST', '/vendors', payload || {}),
  updateVendor: (id, payload) => request('PUT', `/vendors/${id}`, payload || {}),
  deleteVendor: (id) => request('DELETE', `/vendors/${id}`),
  vendorPayTotals: (year) => request('GET', `/vendors/1099${query({ year })}`),
  listInvoices: (filters = {}) =>
    request('GET', `/invoices${query({ status: filters.status, search: filters.search })}`),
  getInvoice: (id) => request('GET', `/invoices/${id}`),
  createInvoice: (payload) => request('POST', '/invoices', payload || {}),
  updateInvoice: (id, payload) => request('PUT', `/invoices/${id}`, payload || {}),
  deleteInvoice: (id) => request('DELETE', `/invoices/${id}`),
  invoicePdf: (id) => request('GET', `/invoices/${id}/pdf`),
  listExpenses: (filters = {}) =>
    request('GET', `/expenses${query({ search: filters.search, account_id: filters.account_id })}`),
  getExpense: (id) => request('GET', `/expenses/${id}`),
  createExpense: (payload) => request('POST', '/expenses', payload || {}),
  updateExpense: (id, payload) => request('PUT', `/expenses/${id}`, payload || {}),
  deleteExpense: (id) => request('DELETE', `/expenses/${id}`),
  crmStages: () => request('GET', '/crm/stages'),
  crmSummary: (year) => request('GET', `/crm/summary${query({ year })}`),
  matchCustomer: (payload) => request('POST', '/crm/match', payload || {}),
  findDuplicateCustomers: () => request('GET', '/crm/duplicates'),
  importCustomers: (rows) => request('POST', '/crm/import', { rows: rows || [] }),
  listProducts: (filters = {}) =>
    request('GET', `/products${query({ search: filters.search, active_only: filters.activeOnly })}`),
  getProduct: (id) => request('GET', `/products/${id}`),
  createProduct: (payload) => request('POST', '/products', payload || {}),
  updateProduct: (id, payload) => request('PUT', `/products/${id}`, payload || {}),
  deleteProduct: (id) => request('DELETE', `/products/${id}`),
  listDeals: (filters = {}) =>
    request(
      'GET',
      `/deals${query({ search: filters.search, stage: filters.stage, customer_id: filters.customer_id })}`
    ),
  getDeal: (id) => request('GET', `/deals/${id}`),
  createDeal: (payload) => request('POST', '/deals', payload || {}),
  updateDeal: (id, payload) => request('PUT', `/deals/${id}`, payload || {}),
  deleteDeal: (id) => request('DELETE', `/deals/${id}`),
  convertDealToInvoice: (id) => request('POST', `/deals/${id}/convert`, {}),
  listActivities: (filters = {}) =>
    request(
      'GET',
      `/notes${query({
        customer_id: filters.customer_id,
        deal_id: filters.deal_id,
        open_only: filters.openOnly,
        task_only: filters.taskOnly,
      })}`
    ),
  createActivity: (payload) => request('POST', '/notes', payload || {}),
  updateActivity: (id, payload) => request('PUT', `/notes/${id}`, payload || {}),
  completeActivity: (id) => request('POST', `/notes/${id}/complete`, {}),
  deleteActivity: (id) => request('DELETE', `/notes/${id}`),
  listQuotes: (filters = {}) =>
    request('GET', `/quotes${query({ deal_id: filters.deal_id, customer_id: filters.customer_id })}`),
  getQuote: (id) => request('GET', `/quotes/${id}`),
  createQuote: (payload) => request('POST', '/quotes', payload || {}),
  updateQuote: (id, payload) => request('PUT', `/quotes/${id}`, payload || {}),
  acceptQuote: (id) => request('POST', `/quotes/${id}/accept`, {}),
  declineQuote: (id) => request('POST', `/quotes/${id}/decline`, {}),
  getTaxAccounting: (year) => request('GET', `/tax${query({ year })}`),
  updateEntityProfile: (payload) => request('PUT', '/tax/profile', payload || {}),
  updateComplianceItem: (id, status) => request('PUT', `/tax/compliance/${id}`, { status }),
  salesTaxSummary: (year) => request('GET', `/tax/sales${query({ year })}`),
  franchisePreview: (revenue, cogs, compensation) =>
    request('POST', '/tax/preview', { revenue, cogs, compensation }),
  getCompanyProfile: () => request('GET', '/company'),
  updateCompanyProfile: (payload) => request('PUT', '/company', payload || {}),
  setCompanyLogo: (payload) => request('PUT', '/company/logo', payload || {}),
  clearCompanyLogo: () => request('DELETE', '/company/logo'),
  listAuditEvents: ({ limit } = {}) => request('GET', `/audit${query({ limit })}`),
  exportExcel: () => request('GET', '/export/excel'),
  listContracts: (filters = {}) =>
    request('GET', `/contracts${query({ customer_id: filters.customer_id, deal_id: filters.deal_id })}`),
  getContract: (id) => request('GET', `/contracts/${id}`),
  createContract: (payload) => request('POST', '/contracts', payload || {}),
  updateContract: (id, payload) => request('PUT', `/contracts/${id}`, payload || {}),
  setContractStatus: (id, status) => request('POST', `/contracts/${id}/status`, { status }),
  deleteContract: (id) => request('DELETE', `/contracts/${id}`),
  listContractReminders: () => request('GET', '/contracts/reminders'),
  dismissContractReminder: (id) => request('POST', `/contracts/reminders/${id}/dismiss`, {}),
  contractSummaryPdf: (id) => request('GET', `/contracts/${id}/pdf`),
  listLinkedDatabases: () => request('GET', '/settings/links'),
  linkedDatabaseRow: (id) => request('GET', `/settings/links/${id}`),
  linkDatabase: (payload) => request('POST', '/settings/links', payload || {}),
  markLinkedConnection: (id, payload) => request('POST', `/settings/links/${id}/connection`, payload || {}),
  unlinkDatabase: (id) => request('DELETE', `/settings/links/${id}`),
  backupLinkedDatabase: (id) => request('POST', `/settings/links/${id}/backup`, {}),
  backupAllLinkedDatabases: () => request('POST', '/settings/links/backup-all', {}),
  backupState: () => request('GET', '/backup'),
  backupCompanyFile: (destDir) => request('POST', '/backup', { dest_dir: destDir || '' }),
  restoreCompanyFile: (filePath) => request('POST', '/restore', { path: filePath }),
  setRemoteMeta: (payload) => request('PUT', '/settings/backup/remote', payload || {}),
  setAzureSettings: (payload) => request('PUT', '/settings/backup/azure', payload || {}),
  setPersonalBackup: (payload) => request('PUT', '/settings/backup/personal', payload || {}),
  recordAzureBackup: (payload) => request('POST', '/settings/backup/record', { kind: 'azure', ...(payload || {}) }),
  recordPersonalBackup: (payload) =>
    request('POST', '/settings/backup/record', { kind: 'personal', ...(payload || {}) }),
  recordRemoteResult: (payload) => request('POST', '/settings/backup/record', { kind: 'remote', ...(payload || {}) }),
  recordBackupTarget: (target) => request('POST', '/settings/backup/record', { kind: 'target', target }),
};

module.exports = api;
