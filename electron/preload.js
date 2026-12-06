const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  dashboard: () => ipcRenderer.invoke('dashboard:get'),
  accounts: {
    list: (opts) => ipcRenderer.invoke('accounts:list', opts),
    create: (p) => ipcRenderer.invoke('accounts:create', p),
    update: (id, p) => ipcRenderer.invoke('accounts:update', id, p),
  },
  journal: {
    list: (f) => ipcRenderer.invoke('journal:list', f),
    create: (p) => ipcRenderer.invoke('journal:create', p),
    get: (id) => ipcRenderer.invoke('journal:get', id),
  },
  reports: {
    pl: (year) => ipcRenderer.invoke('reports:pl', year),
    bs: (asOf) => ipcRenderer.invoke('reports:bs', asOf),
    tb: (year) => ipcRenderer.invoke('reports:tb', year),
    cf: (year) => ipcRenderer.invoke('reports:cf', year),
  },
  customers: {
    list: (f) => ipcRenderer.invoke('customers:list', f),
    get: (id) => ipcRenderer.invoke('customers:get', id),
    create: (p) => ipcRenderer.invoke('customers:create', p),
    update: (id, p) => ipcRenderer.invoke('customers:update', id, p),
    delete: (id) => ipcRenderer.invoke('customers:delete', id),
  },
  vendors: {
    list: (f) => ipcRenderer.invoke('vendors:list', f),
    get: (id) => ipcRenderer.invoke('vendors:get', id),
    create: (p) => ipcRenderer.invoke('vendors:create', p),
    update: (id, p) => ipcRenderer.invoke('vendors:update', id, p),
    delete: (id) => ipcRenderer.invoke('vendors:delete', id),
    form1099: (year) => ipcRenderer.invoke('vendors:1099', year),
  },
  invoices: {
    list: (f) => ipcRenderer.invoke('invoices:list', f),
    get: (id) => ipcRenderer.invoke('invoices:get', id),
    create: (p) => ipcRenderer.invoke('invoices:create', p),
    update: (id, p) => ipcRenderer.invoke('invoices:update', id, p),
    delete: (id) => ipcRenderer.invoke('invoices:delete', id),
    pdfPreview: (id) => ipcRenderer.invoke('invoices:pdfPreview', id),
    pdfSave: (id) => ipcRenderer.invoke('invoices:pdfSave', id),
    pdfOpen: (id) => ipcRenderer.invoke('invoices:pdfOpen', id),
  },
  expenses: {
    list: (f) => ipcRenderer.invoke('expenses:list', f),
    get: (id) => ipcRenderer.invoke('expenses:get', id),
    create: (p) => ipcRenderer.invoke('expenses:create', p),
    update: (id, p) => ipcRenderer.invoke('expenses:update', id, p),
    delete: (id) => ipcRenderer.invoke('expenses:delete', id),
  },
  tax: {
    get: (year) => ipcRenderer.invoke('tax:get', year),
    updateProfile: (p) => ipcRenderer.invoke('tax:updateProfile', p),
    updateCompliance: (id, status) => ipcRenderer.invoke('tax:updateCompliance', id, status),
    salesSummary: (year) => ipcRenderer.invoke('tax:salesSummary', year),
  },
  company: {
    get: () => ipcRenderer.invoke('company:get'),
    update: (p) => ipcRenderer.invoke('company:update', p),
    setLogo: (p) => ipcRenderer.invoke('company:setLogo', p),
    clearLogo: () => ipcRenderer.invoke('company:clearLogo'),
  },
  audit: { list: (limit) => ipcRenderer.invoke('audit:list', limit) },
  exportExcel: () => ipcRenderer.invoke('export:excel'),
  dbPath: () => ipcRenderer.invoke('db:path'),
});
