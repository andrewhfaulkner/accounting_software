const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  expenses: {
    list: (filters) => ipcRenderer.invoke('expenses:list', filters),
    categories: () => ipcRenderer.invoke('expenses:categories'),
    create: (payload) => ipcRenderer.invoke('expenses:create', payload),
    update: (id, payload) => ipcRenderer.invoke('expenses:update', id, payload),
    delete: (id) => ipcRenderer.invoke('expenses:delete', id),
  },
  clients: {
    list: (filters) => ipcRenderer.invoke('clients:list', filters),
    get: (id) => ipcRenderer.invoke('clients:get', id),
    crm: (id) => ipcRenderer.invoke('clients:crm', id),
    create: (payload) => ipcRenderer.invoke('clients:create', payload),
    update: (id, payload) => ipcRenderer.invoke('clients:update', id, payload),
    delete: (id) => ipcRenderer.invoke('clients:delete', id),
    addNote: (id, body) => ipcRenderer.invoke('clients:addNote', id, body),
    addFollowup: (id, payload) => ipcRenderer.invoke('clients:addFollowup', id, payload),
    completeFollowup: (followupId) =>
      ipcRenderer.invoke('clients:completeFollowup', followupId),
    addActivity: (id, payload) => ipcRenderer.invoke('clients:addActivity', id, payload),
    openFollowups: () => ipcRenderer.invoke('clients:openFollowups'),
  },
  invoices: {
    list: (filters) => ipcRenderer.invoke('invoices:list', filters),
    get: (id) => ipcRenderer.invoke('invoices:get', id),
    create: (payload) => ipcRenderer.invoke('invoices:create', payload),
    update: (id, payload) => ipcRenderer.invoke('invoices:update', id, payload),
    delete: (id) => ipcRenderer.invoke('invoices:delete', id),
    pdfPreview: (id) => ipcRenderer.invoke('invoices:pdfPreview', id),
    pdfSave: (id) => ipcRenderer.invoke('invoices:pdfSave', id),
    pdfOpen: (id) => ipcRenderer.invoke('invoices:pdfOpen', id),
    pdf: (id) => ipcRenderer.invoke('invoices:pdfSave', id),
  },
  tax: {
    get: (year) => ipcRenderer.invoke('tax:get', year),
    updateProfile: (payload) => ipcRenderer.invoke('tax:updateProfile', payload),
    updateFiling: (id, status) => ipcRenderer.invoke('tax:updateFiling', id, status),
  },
  exportExcel: () => ipcRenderer.invoke('export:excel'),
  dbPath: () => ipcRenderer.invoke('db:path'),
});
