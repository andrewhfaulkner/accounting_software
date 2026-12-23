const APP_PREFS_KEY = 'versa.appPrefs.v1';
const PRIMARY_COLORS = [
  { id: 'forest', label: 'Forest', accent: '#1f6b4a', soft: '#e4f1ea' },
  { id: 'navy', label: 'Navy', accent: '#1e4d7b', soft: '#e3eef8' },
  { id: 'slate', label: 'Slate', accent: '#2f5f8a', soft: '#e6eef6' },
  { id: 'wine', label: 'Wine', accent: '#7a3048', soft: '#f6e8ed' },
  { id: 'copper', label: 'Copper', accent: '#8a5a2b', soft: '#f6eee4' },
  { id: 'ink', label: 'Ink', accent: '#243038', soft: '#e7ebed' },
];
const DEFAULT_APP_PREFS = {
  theme: 'light',
  accent: 'forest',
  dateFormat: 'iso',
  negativeStyle: 'minus',
  confirmDelete: true,
  backupReminderDays: 0,
  startup: 'dashboard',
  lastTab: 'dashboard',
};
const START_TABS = new Set([
  'dashboard',
  'customers',
  'pipeline',
  'quotes',
  'invoices',
  'expenses',
  'vendors',
  'ledger',
  'company',
  'accounts',
  'products',
  'settings',
  'reports',
  'salestax',
  'compliance',
  'work',
  'work-time',
  'work-team',
  'work-profit',
]);

function prefsStore() {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage;
  } catch (_) {
    return null;
  }
}

function accentChoice(id) {
  return PRIMARY_COLORS.find((color) => color.id === id) || PRIMARY_COLORS[0];
}

function sanitizePrefs(prefs) {
  const reminder = Number(prefs.backupReminderDays);
  return {
    theme: prefs.theme === 'dark' ? 'dark' : 'light',
    accent: accentChoice(prefs.accent).id,
    dateFormat: ['iso', 'mdy', 'dmy'].includes(prefs.dateFormat) ? prefs.dateFormat : 'iso',
    negativeStyle: prefs.negativeStyle === 'accounting' ? 'accounting' : 'minus',
    confirmDelete: prefs.confirmDelete !== false,
    backupReminderDays: [0, 1, 7, 14, 30].includes(reminder) ? reminder : 0,
    startup: prefs.startup === 'last' ? 'last' : 'dashboard',
    lastTab: String(prefs.lastTab || 'dashboard'),
  };
}

let memoryPrefs = null;
function loadAppPrefs() {
  const store = prefsStore();
  if (!store) return sanitizePrefs({ ...DEFAULT_APP_PREFS, ...(memoryPrefs || {}) });
  try {
    const saved = JSON.parse(store.getItem(APP_PREFS_KEY) || '{}');
    if (!saved || typeof saved !== 'object') return { ...DEFAULT_APP_PREFS };
    return sanitizePrefs({ ...DEFAULT_APP_PREFS, ...saved });
  } catch (_) {
    return { ...DEFAULT_APP_PREFS };
  }
}

function hexToRgba(hex, alpha) {
  const h = String(hex || '').replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return `rgba(31, 107, 74, ${alpha})`;
  const n = Number.parseInt(h, 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

function applyAppPrefs() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const prefs = loadAppPrefs();
  const color = accentChoice(prefs.accent);
  const root = document.documentElement;
  root.dataset.theme = prefs.theme;
  root.dataset.accent = color.id;
  root.style.setProperty('--accent', color.accent);
  root.style.setProperty('--accent-soft', prefs.theme === 'dark' ? hexToRgba(color.accent, 0.22) : color.soft);
  root.style.setProperty('--accent-ring', hexToRgba(color.accent, prefs.theme === 'dark' ? 0.45 : 0.28));
}

function saveAppPrefs(patch) {
  const next = sanitizePrefs({ ...loadAppPrefs(), ...patch });
  const store = prefsStore();
  if (store) store.setItem(APP_PREFS_KEY, JSON.stringify(next));
  else memoryPrefs = next;
  applyAppPrefs();
  return next;
}

function formatAppDate(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})(.*)$/.exec(raw);
  if (!match) return raw;
  const [, y, m, d, rest] = match;
  const format = loadAppPrefs().dateFormat;
  let date = `${y}-${m}-${d}`;
  if (format === 'mdy') date = `${m}/${d}/${y}`;
  else if (format === 'dmy') date = `${d}/${m}/${y}`;
  return `${date}${rest}`;
}

const money = {
  format(amount) {
    const n = Number(amount);
    const value = Number.isFinite(n) ? n : 0;
    const plain = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
    if (value < 0 && loadAppPrefs().negativeStyle === 'accounting') return `(${plain.format(Math.abs(value))})`;
    return plain.format(value);
  },
};

applyAppPrefs();
window.versaFormatDate = formatAppDate;

const $ = window.versaUi.$;
const escapeHtml = window.versaUi.escapeHtml;
const today = window.versaUi.today;

function shownDate(value) {
  return escapeHtml(formatAppDate(value));
}

const state = {
  tab: 'dashboard',
  selectedId: null,
  creating: false,
  year: new Date().getFullYear(),
  search: '',
  accounts: [],
  customers: [],
  vendors: [],
  invoices: [],
  expenses: [],
  journal: [],
  compliance: [],
  tax: null,
  company: null,
  dashboard: null,
  reports: null,
  selectedRecord: null,
  products: [],
  deals: [],
  stages: [],
  pendingStage: '',
  subs: { sales: 'customers', books: 'invoices', company: 'company', tax: 'reports', work: 'work' },
  settingsPane: 'visuals',
  quotes: [],
  workCustomerId: null,
};

const uiHooks = {
  showDetail: null,
  renderList: null,
  renderCrmReport: null,
  fillCustomerExtra: null,
};

const ENTITY_OPTIONS = [
  ['smllc_disregarded', 'Single-member LLC (disregarded)'],
  ['multi_partnership', 'Multi-member LLC (partnership)'],
  ['s_corp', 'LLC taxed as S-corporation'],
  ['c_corp', 'LLC taxed as C-corporation'],
];

function companyFormHtml(p = {}, options = {}) {
  return window.versaForms.companyFormHtml(p, options, {
    escapeHtml,
    entityOptions: ENTITY_OPTIONS,
    year: state.year,
  });
}

function readCompanyForm(idPrefix = 'co') {
  return window.versaForms.readCompanyForm(idPrefix, { $, year: state.year });
}

function logoDataUrl(company) {
  if (!company?.has_logo || !company.logo_base64) return '';
  return `data:${company.logo_mime || 'image/png'};base64,${company.logo_base64}`;
}

function companyLogoHtml(company) {
  const src = logoDataUrl(company);
  return `<div class="logo-panel">
    <div class="company-section-title">Company logo</div>
    <div class="logo-row">
      <div class="logo-preview">${src ? `<img src="${src}" alt="Company logo" />` : '<span class="muted">No logo uploaded</span>'}</div>
      <div class="logo-actions">
        <input type="file" id="co-logo-file" accept="image/png,image/jpeg" class="hidden" />
        <button type="button" class="btn ghost" id="co-logo-pick">Upload logo</button>
        ${company?.has_logo ? '<button type="button" class="btn ghost" id="co-logo-clear">Remove</button>' : ''}
        <p class="muted">PNG or JPEG, under 750 KB. Shown beside the business name, on the Company profile, and on invoice PDFs.</p>
      </div>
    </div>
  </div>`;
}

function wireCompanyLogoControls() {
  const pick = $('co-logo-pick');
  const file = $('co-logo-file');
  if (!pick || !file) return;
  pick.addEventListener('click', () => file.click());
  file.addEventListener('change', async () => {
    const chosen = file.files?.[0];
    if (!chosen) return;
    try {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read logo file'));
        reader.readAsDataURL(chosen);
      });
      state.company = await window.api.company.setLogo({ mimeType: chosen.type, base64 });
      applyBrand(state.company);
      await notify('Company logo saved.');
      await renderCompanyProfile();
    } catch (error) {
      await notify(error.message);
    } finally {
      file.value = '';
    }
  });
  const clearBtn = $('co-logo-clear');
  if (clearBtn) {
    clearBtn.addEventListener('click', async () => {
      if (!(await askConfirm('Remove the company logo?'))) return;
      try {
        state.company = await window.api.company.clearLogo();
        applyBrand(state.company);
        await renderCompanyProfile();
      } catch (error) {
        await notify(error.message);
      }
    });
  }
}

function renderBrandMark(company) {
  const mark = $('brand-mark');
  if (!mark) return;
  const src = logoDataUrl(company);
  mark.replaceChildren();
  mark.classList.toggle('has-logo', !!src);
  if (!src) {
    mark.textContent = 'V';
    return;
  }
  const img = document.createElement('img');
  img.alt = '';
  img.src = src;
  mark.appendChild(img);
}

function applyBrand(company) {
  const title = $('brand-title');
  const subtitle = $('brand-subtitle');
  renderBrandMark(company);
  if (!title || !subtitle) return;
  if (company && !company.needs_setup && company.display_name) {
    title.textContent = company.display_name;
    subtitle.textContent = company.legal_name && company.legal_name !== company.display_name
      ? company.legal_name
      : 'Versa';
  } else {
    title.textContent = 'Versa';
    subtitle.textContent = 'Company profile not set';
  }
}

async function loadCompanyProfile() {
  state.company = await window.api.company.get();
  applyBrand(state.company);
  return state.company;
}

let modalResolver = null;
function closeAppModal(result) {
  const input = $('app-modal-input');
  const asking = input && !input.classList.contains('hidden');
  let value = result;
  if (asking) {
    value = result ? input.value.trim() : null;
    input.value = '';
    input.classList.add('hidden');
  }
  const choices = $('app-modal-choices');
  if (choices) {
    choices.innerHTML = '';
    choices.classList.add('hidden');
  }
  $('app-modal-ok').classList.remove('hidden');
  $('app-modal').classList.add('hidden');
  $('app-modal-cancel').classList.add('hidden');
  const resolve = modalResolver;
  modalResolver = null;
  if (resolve) resolve(value);
}
function cleanModalMessage(message) {
  return String(message || '')
    .replace(/^Error invoking remote method '[^']+':\s*/i, '')
    .replace(/^(Error|TypeError):\s*/i, '');
}
function showAppModal(message, { confirm = false, prompt = false, okLabel, cancelLabel, defaultValue = '' } = {}) {
  return new Promise((resolve) => {
    if (modalResolver) closeAppModal(false);
    modalResolver = resolve;
    $('app-modal-title').textContent = cleanModalMessage(message);
    const input = $('app-modal-input');
    if (input) {
      input.value = defaultValue;
      input.classList.toggle('hidden', !prompt);
    }
    $('app-modal-cancel').textContent = cancelLabel || 'Cancel';
    $('app-modal-cancel').classList.toggle('hidden', !(confirm || prompt));
    $('app-modal-ok').textContent = okLabel || (prompt ? 'Save' : confirm ? 'Confirm' : 'OK');
    $('app-modal').classList.remove('hidden');
    if (prompt && input) input.focus();
    else $('app-modal-ok').focus();
  });
}
function notify(message) {
  return showAppModal(message, { confirm: false });
}
async function showUpdateResult(result) {
  if (!result || !result.message) return;
  if (result.update && result.ready) {
    const restart = await showAppModal(result.message, {
      confirm: true,
      okLabel: 'Restart now',
      cancelLabel: 'Later',
    });
    if (restart && window.api.updates && window.api.updates.apply) await window.api.updates.apply();
    return;
  }
  await notify(result.message);
}
function askConfirm(message) {
  const text = String(message || '');
  if (loadAppPrefs().confirmDelete === false && /^(Delete|Remove) this /.test(text)) {
    return Promise.resolve(true);
  }
  return showAppModal(message, { confirm: true });
}
function askText(message, defaultValue = '') {
  return showAppModal(message, { prompt: true, defaultValue });
}
function askSaveOrExit(message) {
  return showAppModal(message, { confirm: true, okLabel: 'Save', cancelLabel: 'Exit' });
}
function askChoice(message, choices) {
  return new Promise((resolve) => {
    if (modalResolver) closeAppModal(false);
    modalResolver = resolve;
    $('app-modal-title').textContent = cleanModalMessage(message);
    const input = $('app-modal-input');
    if (input) {
      input.value = '';
      input.classList.add('hidden');
    }
    const box = $('app-modal-choices');
    box.innerHTML = (choices || []).map(
      (choice) => `<button type="button" class="btn ghost" data-modal-choice="${escapeHtml(choice.id)}">${escapeHtml(choice.label)}</button>`
    ).join('');
    box.classList.remove('hidden');
    box.querySelectorAll('[data-modal-choice]').forEach((button) => {
      button.addEventListener('click', () => closeAppModal(button.dataset.modalChoice));
    });
    $('app-modal-ok').classList.add('hidden');
    $('app-modal-cancel').textContent = 'Cancel';
    $('app-modal-cancel').classList.remove('hidden');
    $('app-modal').classList.remove('hidden');
    const first = box.querySelector('button');
    if (first) first.focus();
    else $('app-modal-cancel').focus();
  });
}

let pendingNewCustomer = null;
let pendingDatabaseLink = null;
let azurePoll = null;

function isAzureSqlUrl(url) {
  const host = String(url || '').trim().replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').split('/')[0].split('?')[0].replace(/:\d+$/, '');
  return /^[a-z0-9][a-z0-9.-]*\.database\.windows\.net$/i.test(host);
}

function stashLinkDraft() {
  if (!pendingDatabaseLink || !$('link-name')) return;
  pendingDatabaseLink.name = $('link-name').value;
  pendingDatabaseLink.url = $('link-url').value;
  pendingDatabaseLink.port = $('link-port').value;
  pendingDatabaseLink.connector = $('link-connector').value;
}

function linkedConnectionLine(link) {
  const url = String(link.db_url || '').trim();
  const connector = String(link.connector || '').trim();
  const hasPort = link.port !== null && link.port !== undefined && link.port !== '';
  if (!url && !connector && !hasPort) return '';
  const endpoint = hasPort ? `${url}:${link.port}` : url;
  const bits = [];
  if (endpoint) bits.push(escapeHtml(endpoint));
  if (connector) bits.push(`Connector ${escapeHtml(connector)}`);
  return `<div class="meta">${bits.join(' · ')}</div>`;
}

function azureLinkStatus(link) {
  if (!isAzureSqlUrl(link.db_url)) return '';
  if (link.azure_connected_at && !link.azure_last_error) {
    const database = link.azure_database ? ` · ${escapeHtml(link.azure_database)}` : '';
    return `<div class="meta">Azure SQL connected${database}. The open books stay in the local file.</div>`;
  }
  if (link.azure_last_error) return `<div class="meta">Azure SQL: ${escapeHtml(link.azure_last_error)}</div>`;
  return '<div class="meta">Azure SQL not connected yet. The open books stay in the local file.</div>';
}

function linkDatabaseForm(pending) {
  return `<form id="link-db-form" class="record-card link-db-form">
    <strong>External database</strong>
    <p class="muted">For Azure SQL, the URL is the server host, the port is usually 1433, and the connector is the ODBC driver plus the database name. Versa connects with your Azure sign-in. The books you are working in stay in the local SQLite file.</p>
    <div class="field-grid">
      <label class="field">Name<input id="link-name" value="${escapeHtml(pending.name || '')}" autocomplete="off" /></label>
      <label class="field">Database URL<input id="link-url" value="${escapeHtml(pending.url || '')}" placeholder="yourserver.database.windows.net" autocomplete="off" /></label>
      <label class="field">Port<input id="link-port" type="number" min="1" max="65535" step="1" value="${escapeHtml(pending.port || '')}" placeholder="1433" inputmode="numeric" /></label>
      <label class="field">Connector<input id="link-connector" value="${escapeHtml(pending.connector || '')}" placeholder="ODBC Driver 18 for SQL Server;Database=books" autocomplete="off" /></label>
    </div>
    <div class="muted">File</div>
    <strong class="settings-path">${escapeHtml(pending.path || '')}</strong>
    <div class="link-db-actions">
      <button type="button" class="btn ghost" id="link-cancel">Cancel</button>
      <button type="submit" class="btn primary">Save link</button>
    </div>
  </form>`;
}
let leavingNewCustomer = false;
async function confirmLeaveNewCustomer() {
  if (!pendingNewCustomer) return true;
  if (leavingNewCustomer) return false;
  leavingNewCustomer = true;
  try {
    const save = await askSaveOrExit('This new customer has not been saved. Save it, or exit without saving?');
    if (!save) {
      pendingNewCustomer = null;
      return true;
    }
    const result = await pendingNewCustomer.save({ showRecord: false });
    if (result === 'saved') {
      await refreshList();
      return true;
    }
    return false;
  } finally {
    leavingNewCustomer = false;
  }
}
function wireAppModal() {
  $('app-modal-ok').addEventListener('click', () => {
    const input = $('app-modal-input');
    if (input && !input.classList.contains('hidden') && !input.value.trim()) {
      input.focus();
      return;
    }
    closeAppModal(true);
  });
  $('app-modal-cancel').addEventListener('click', () => closeAppModal(false));
  $('app-modal-input').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      $('app-modal-ok').click();
    }
  });
}

const pdfPreviewState = { invoiceId: null, fileName: '', blobUrl: null };
function closePdfPreview() {
  $('pdf-preview-frame').src = 'about:blank';
  if (pdfPreviewState.blobUrl) URL.revokeObjectURL(pdfPreviewState.blobUrl);
  pdfPreviewState.blobUrl = null;
  pdfPreviewState.invoiceId = null;
  $('pdf-preview').classList.add('hidden');
}
function base64ToBlobUrl(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
}
async function openInvoicePdfPreview(invoiceId) {
  const preview = await window.api.invoices.pdfPreview(invoiceId);
  if (pdfPreviewState.blobUrl) URL.revokeObjectURL(pdfPreviewState.blobUrl);
  pdfPreviewState.invoiceId = preview.invoiceId;
  pdfPreviewState.fileName = preview.fileName;
  pdfPreviewState.blobUrl = base64ToBlobUrl(preview.base64);
  $('pdf-preview-title').textContent = `${preview.invoiceNumber || `Invoice #${preview.invoiceId}`} PDF`;
  const meta = $('invoice-pdf-meta');
  if (meta) {
    try {
      const row = await window.api.invoices.get(preview.invoiceId);
      meta.textContent = invoicePdfMeta(row);
    } catch (_) {
      /* preview still usable if the archive line cannot refresh */
    }
  }
  $('pdf-preview-subtitle').textContent = preview.fileName;
  $('pdf-preview-frame').src = pdfPreviewState.blobUrl;
  $('pdf-preview').classList.remove('hidden');
}
function wirePdfPreview() {
  $('pdf-preview-close').addEventListener('click', closePdfPreview);
  $('pdf-preview-save').addEventListener('click', async () => {
    if (!pdfPreviewState.invoiceId) return;
    try {
      const result = await window.api.invoices.pdfSave(pdfPreviewState.invoiceId);
      if (!result.canceled) await notify(`Invoice PDF saved to:\n${result.path}`);
    } catch (error) {
      await notify(`Could not save PDF: ${error.message}`);
    }
  });
  $('pdf-preview-open').addEventListener('click', async () => {
    if (!pdfPreviewState.invoiceId) return;
    try {
      const result = await window.api.invoices.pdfOpen(pdfPreviewState.invoiceId);
      await notify(`Opened in your default PDF app:\n${result.path}`);
    } catch (error) {
      await notify(`Could not open PDF: ${error.message}`);
    }
  });
}

function detailShell(title, actionsHtml, bodyHtml, cardClass = '') {
  const extra = cardClass ? ` ${cardClass}` : '';
  return `<div class="detail-card${extra}"><div class="detail-header"><div><h2>${title}</h2></div><div class="detail-actions">${actionsHtml}</div></div>${bodyHtml}</div>`;
}

function newLabel() {
  return (
    {
      accounts: 'New account',
      customers: 'New customer',
      pipeline: 'New deal',
      kanban: 'New deal',
      products: 'New product',
      work: 'New engagement',
      'work-time': 'Log time',
      'work-team': 'New teammate',
      vendors: 'New vendor',
      invoices: 'New invoice',
      expenses: 'New expense',
      ledger: 'New journal entry',
    }[state.tab] || 'New'
  );
}

function canCreate() {
  return ['accounts', 'customers', 'pipeline', 'kanban', 'products', 'vendors', 'invoices', 'expenses', 'ledger', 'work', 'work-time', 'work-team'].includes(state.tab);
}

async function exportExcelWorkbook() {
  try {
    const result = await window.api.exportExcel();
    if (result.canceled) return;
    await notify(
      `Excel export saved to:\n${result.path}\n\nAccounts: ${result.accounts}\nInvoices: ${result.invoices}\nExpenses: ${result.expenses}`
    );
  } catch (error) {
    await notify(`Could not export Excel: ${error.message}`);
  }
}

function companySectionLinksHtml() {
  return [
    ['company', 'Profile'],
    ['accounts', 'Accounts'],
    ['products', 'Products'],
  ]
    .map(
      ([id, label]) =>
        `<button type="button" class="list-item section-link ${state.tab === id ? 'active' : ''}" data-section-tab="${id}"><div class="title">${label}</div></button>`
    )
    .join('');
}

const SETTINGS_PANES = [
  ['visuals', 'Visuals'],
  ['database', 'Database Backup'],
  ['updates', 'Automatic Updates'],
  ['dates', 'Dates'],
  ['safety', 'Safety'],
  ['version', 'Version'],
];

function settingsPaneId() {
  return SETTINGS_PANES.some(([id]) => id === state.settingsPane) ? state.settingsPane : 'visuals';
}

function mountSettingsSectionLinks(root) {
  if (!root || state.tab !== 'settings' || root.querySelector('[data-settings-pane]')) return;
  const pane = settingsPaneId();
  const block = document.createElement('div');
  block.className = 'section-links';
  block.innerHTML = SETTINGS_PANES.map(
    ([id, label]) =>
      `<button type="button" class="list-item section-link ${pane === id ? 'active' : ''}" data-settings-pane="${id}"><div class="title">${label}</div></button>`
  ).join('');
  root.prepend(block);
  block.querySelectorAll('[data-settings-pane]').forEach((button) => {
    button.addEventListener('click', async () => {
      state.settingsPane = button.dataset.settingsPane;
      renderList();
      await renderSettings();
    });
  });
}

function mountCompanySectionLinks(root) {
  if (!root || activeSection() !== 'company' || root.querySelector('[data-section-tab]')) return;
  const block = document.createElement('div');
  block.className = 'section-links';
  block.innerHTML = companySectionLinksHtml();
  root.prepend(block);
  if (block.nextElementSibling) block.classList.add('has-records');
  block.querySelectorAll('[data-section-tab]').forEach((button) => {
    button.addEventListener('click', () => switchTab(button.dataset.sectionTab));
  });
}

function renderToolbar() {
  const root = $('list-toolbar');
  root.classList.remove('hidden');
  if (state.tab === 'company' || state.tab === 'settings') {
    root.innerHTML = '';
    root.classList.add('hidden');
    return;
  }
  if (state.tab === 'work-profit') {
    root.innerHTML = `
      <label class="muted">Year <input id="filter-year" type="number" min="2020" max="2100" value="${state.year}" style="width:110px" /></label>
      <button type="button" class="btn ghost" id="btn-refresh-panel">Refresh</button>`;
    $('filter-year').addEventListener('change', async (e) => {
      state.year = Number(e.target.value) || state.year;
      state.workProfit = null;
      await refreshList();
      await showSelectedDetail();
    });
    $('btn-refresh-panel').addEventListener('click', async () => {
      state.workProfit = null;
      await refreshList();
      await showSelectedDetail();
    });
    return;
  }
  if (state.tab === 'dashboard' || state.tab === 'reports' || state.tab === 'salestax' || state.tab === 'compliance') {
    root.innerHTML = `
      <label class="muted">Year <input id="filter-year" type="number" min="2020" max="2100" value="${state.year}" style="width:110px" /></label>
      <button type="button" class="btn ghost" id="btn-refresh-panel">Refresh</button>`;
    $('filter-year').addEventListener('change', async (e) => {
      state.year = Number(e.target.value) || state.year;
      state.selectedId = null;
      await refreshList();
      await showSelectedDetail();
    });
    $('btn-refresh-panel').addEventListener('click', async () => {
      await refreshList();
      await showSelectedDetail();
    });
    return;
  }
  const customerTools =
    state.tab === 'customers'
      ? `<button type="button" class="btn ghost" id="btn-import-customers">Import</button>
         <button type="button" class="btn ghost" id="btn-duplicates">Duplicates</button>`
      : '';
  root.innerHTML = `<input id="filter-search" type="search" placeholder="Search" value="${escapeHtml(state.search)}" />${customerTools}`;
  $('filter-search').addEventListener('input', async (e) => {
    state.search = e.target.value.trim();
    await refreshList({ keepSelection: true });
  });
  if (state.tab === 'customers' && window.crmActions) {
    $('btn-import-customers').addEventListener('click', () => window.crmActions.importCustomers());
    $('btn-duplicates').addEventListener('click', () => window.crmActions.showDuplicates());
  }
}

function renderList() {
  if (uiHooks.renderList && uiHooks.renderList()) {
    mountCompanySectionLinks($('list-root'));
    mountSettingsSectionLinks($('list-root'));
    return;
  }
  const root = $('list-root');
  let rows = [];

  if (state.tab === 'dashboard') {
    rows = [
      `<button type="button" class="list-item active" data-id="overview"><div class="title">Overview</div><div class="meta">P&amp;L, AR, alerts</div></button>`,
    ];
  } else if (state.tab === 'accounts') {
    rows = state.accounts.map(
      (a) => `<button type="button" class="list-item ${String(state.selectedId) === String(a.id) ? 'active' : ''}" data-id="${a.id}">
        <div class="title">${escapeHtml(a.code)} · ${escapeHtml(a.name)}</div>
        <div class="meta">${escapeHtml(a.account_type)} · ${escapeHtml(a.tax_mapping || 'unmapped')}</div></button>`
    );
  } else if (state.tab === 'quotes') {
    rows = (state.quotes || []).map(
      (quote) => `<button type="button" class="list-item ${String(state.selectedId) === String(quote.id) ? 'active' : ''}" data-id="${quote.id}">
        <div class="title">${escapeHtml(quote.quote_number || `Quote #${quote.id}`)} · ${money.format(quote.total || 0)}</div>
        <div class="meta"><span class="pill ${escapeHtml(quote.status || 'draft')}">${escapeHtml(quote.status || 'draft')}</span></div></button>`
    );
  } else if (state.tab === 'customers') {
    rows = state.customers.map(
      (c) => `<button type="button" class="list-item ${String(state.selectedId) === String(c.id) ? 'active' : ''}" data-id="${c.id}">
        <div class="title">${escapeHtml(c.name)}</div><div class="meta">${escapeHtml(c.account_number ? `#${c.account_number} · ` : '')}${escapeHtml(c.billing_email || c.email || c.contact || 'No contact')}</div></button>`
    );
  } else if (state.tab === 'vendors') {
    rows = state.vendors.map(
      (v) => `<button type="button" class="list-item ${String(state.selectedId) === String(v.id) ? 'active' : ''}" data-id="${v.id}">
        <div class="title">${escapeHtml(v.name)}</div>
        <div class="meta">${v.is_1099 ? '1099 vendor' : 'Not 1099'} · ${v.tin_on_file ? 'TIN on file' : 'No TIN'}</div></button>`
    );
  } else if (state.tab === 'invoices') {
    rows = state.invoices.map(
      (i) => `<button type="button" class="list-item ${String(state.selectedId) === String(i.id) ? 'active' : ''}" data-id="${i.id}">
        <div class="title">${escapeHtml(i.invoice_number || `#${i.id}`)} · ${escapeHtml(i.customer_name)} · ${money.format(i.total || 0)}</div>
        <div class="meta">${shownDate(i.issue_date)} · <span class="pill ${escapeHtml(i.status)}">${escapeHtml(i.status)}</span></div></button>`
    );
  } else if (state.tab === 'expenses') {
    rows = state.expenses.map(
      (e) => `<button type="button" class="list-item ${String(state.selectedId) === String(e.id) ? 'active' : ''}" data-id="${e.id}">
        <div class="title">${money.format(e.amount)} · ${escapeHtml(e.account_name || e.category)}</div>
        <div class="meta">${shownDate(e.date)} · ${escapeHtml(e.vendor_name || 'No vendor')}${e.customer_name ? ` · ${escapeHtml(e.customer_name)}` : ''}</div></button>`
    );
  } else if (state.tab === 'ledger') {
    rows = state.journal.map(
      (j) => `<button type="button" class="list-item ${String(state.selectedId) === String(j.id) ? 'active' : ''}" data-id="${j.id}">
        <div class="title">${shownDate(j.entry_date)} · ${money.format(j.total || 0)}</div>
        <div class="meta">${escapeHtml(j.memo || j.source_type)}</div></button>`
    );
  } else if (state.tab === 'reports') {
    rows = ['pl', 'bs', 'tb', 'cf', 'crm'].map(
      (id) => `<button type="button" class="list-item ${state.selectedId === id ? 'active' : ''}" data-id="${id}">
        <div class="title">${{ pl: 'Profit & Loss', bs: 'Balance Sheet', tb: 'Trial Balance', cf: 'Cash summary', crm: 'CRM pipeline' }[id]}</div></button>`
    );
  } else if (state.tab === 'salestax') {
    rows = [`<button type="button" class="list-item active" data-id="summary"><div class="title">Sales tax summary</div><div class="meta">Collections & nexus</div></button>`];
  } else if (state.tab === 'compliance') {
    rows = [
      `<button type="button" class="list-item ${!state.selectedId || state.selectedId === 'overview' ? 'active' : ''}" data-id="overview"><div class="title">Entity & calculators</div><div class="meta">Franchise, SE, QBI</div></button>`,
      ...state.compliance.map(
        (c) => `<button type="button" class="list-item ${String(state.selectedId) === String(c.id) ? 'active' : ''}" data-id="${c.id}">
          <div class="title">${escapeHtml(c.title)}</div>
          <div class="meta">Due ${shownDate(c.due_date)} · <span class="pill ${escapeHtml(c.status)}">${escapeHtml(c.status)}</span></div></button>`
      ),
    ];
  }

  const companyNavOnly = state.tab === 'company' || state.tab === 'settings';
  root.innerHTML = rows.length ? rows.join('') : companyNavOnly ? '' : `<div class="list-empty">Nothing here yet.</div>`;
  root.querySelectorAll('.list-item:not([data-section-tab])').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!(await confirmLeaveNewCustomer())) return;
      state.creating = false;
      const raw = btn.dataset.id;
      state.selectedId = /^\d+$/.test(raw) ? Number(raw) : raw;
      await showSelectedDetail();
      renderList();
    });
  });
  mountCompanySectionLinks(root);
  mountSettingsSectionLinks(root);
}

async function renderCompanyProfile() {
  const company = state.company || (await loadCompanyProfile());
  $('detail-root').innerHTML = detailShell(
    'Company profile',
    `<button type="button" class="btn primary" id="company-save">Save company</button>`,
    `<p class="muted">These details print on invoice PDFs and Excel exports. Required for first-time setup: legal name and mailing address.</p>
     ${companyLogoHtml(company)}
     ${companyFormHtml(company, { idPrefix: 'co' })}`
  );
  wireCompanyLogoControls();
  $('company-save').addEventListener('click', async () => {
    try {
      state.company = await window.api.company.update({
        ...readCompanyForm('co'),
        require_complete: true,
        setup_complete: true,
      });
      applyBrand(state.company);
      state.year = Number(state.company.tax_year) || state.year;
      await notify('Company profile saved.');
      await renderCompanyProfile();
    } catch (error) {
      await notify(error.message);
    }
  });
}

function showCompanySetup(company) {
  $('company-setup-form').innerHTML = companyFormHtml(company, { idPrefix: 'setup' });
  $('company-setup').classList.remove('hidden');
  const saveBtn = $('company-setup-save');
  const onSave = async () => {
    try {
      state.company = await window.api.company.update({
        ...readCompanyForm('setup'),
        require_complete: true,
        setup_complete: true,
      });
      applyBrand(state.company);
      state.year = Number(state.company.tax_year) || state.year;
      $('company-setup').classList.add('hidden');
      saveBtn.removeEventListener('click', onSave);
      await switchTab('dashboard');
    } catch (error) {
      await notify(error.message);
    }
  };
  saveBtn.onclick = null;
  saveBtn.addEventListener('click', onSave);
}

function invoiceStatusBar(status) {
  const current = status || 'draft';
  const steps = [
    ['draft', 'Draft'],
    ['sent', 'Sent'],
    ['paid', 'Paid'],
  ];
  return `<div class="status-bar" role="group" aria-label="Invoice status">
    ${steps
      .map(
        ([id, label]) =>
          `<button type="button" class="status-step ${id}${id === current ? ' current' : ''}" data-status="${id}" aria-pressed="${id === current ? 'true' : 'false'}">${label}</button>`
      )
      .join('')}
  </div>
  <input type="hidden" id="d-status" value="${escapeHtml(current)}" />`;
}

function invoiceKanbanHtml() {
  const columns = [
    ['draft', 'Draft'],
    ['sent', 'Sent'],
    ['paid', 'Paid'],
  ];
  const invoices = state.invoices || [];
  const cols = columns
    .map(([id, label]) => {
      const cards = invoices.filter((invoice) => invoice.status === id);
      const total = cards.reduce((sum, invoice) => sum + Number(invoice.total || 0), 0);
      const body =
        cards
          .map(
            (invoice) => `<button type="button" class="invoice-card" data-invoice="${invoice.id}">
              <strong>${escapeHtml(invoice.invoice_number || `#${invoice.id}`)}</strong>
              <div class="meta">${escapeHtml(invoice.customer_name || 'No customer')}</div>
              <div class="meta">${shownDate(invoice.issue_date || '')} · ${money.format(invoice.total || 0)}</div>
            </button>`
          )
          .join('') || '<p class="muted">No invoices</p>';
      return `<div class="invoice-board-col ${id}">
        <h3>${label} <span class="muted">${cards.length} · ${money.format(total)}</span></h3>
        ${body}
      </div>`;
    })
    .join('');
  const voided = invoices.filter((invoice) => invoice.status === 'void').length;
  const voidNote = voided
    ? `<p class="muted">${voided} void invoice${voided === 1 ? '' : 's'} stay off this board.</p>`
    : '';
  return `<h3 class="section-title">Invoices</h3>
    <div class="invoice-board">${cols}</div>
    ${voidNote}`;
}

function chartLegend(items) {
  return `<div class="chart-legend">${items
    .map((item) => `<span><i style="background:${item.color}"></i>${escapeHtml(item.label)}</span>`)
    .join('')}</div>`;
}

function cashFlowChart(months) {
  const rows = months || [];
  const nets = rows.map((month) => Number(month.cash) || 0);
  const max = Math.max(1, ...nets.map((value) => Math.abs(value)));
  const cols = rows
    .map((month) => {
      const cashIn = Number(month.cashIn) || 0;
      const cashOut = Number(month.cashOut) || 0;
      const net = Number(month.cash) || 0;
      const height = net ? Math.max(2, Math.round((Math.abs(net) / max) * 100)) : 0;
      const direction = net > 0 ? 'positive' : net < 0 ? 'negative' : '';
      const bar = height ? `<div class="cash-net ${direction}" style="height:${height}%"></div>` : '';
      return `<div class="cash-col" title="${escapeHtml(`${month.label} net ${money.format(net)} · in ${money.format(cashIn)} · out ${money.format(cashOut)}`)}">
        <div class="cash-net-plot">
          <div class="cash-net-half up">${net > 0 ? bar : ''}</div>
          <div class="cash-net-half down">${net < 0 ? bar : ''}</div>
        </div>
        <span>${escapeHtml(month.label)}</span>
        <span class="cash-net-figure ${direction}">${escapeHtml(compactMoney(net))}</span>
      </div>`;
    })
    .join('');
  return `<div class="chart chart-card">
    <h3>Net cash flow</h3>
    ${chartLegend([
      { label: 'Net inflow', color: '#1f6b4a' },
      { label: 'Net outflow', color: '#c47b4a' },
    ])}
    <div class="cash-bars" role="img" aria-label="Net cash flow by month">${cols}</div>
    <p class="muted">Net cash flow on the Cash account is cash in minus cash out. Bars rise above the line for a net inflow and drop below it for a net outflow.</p>
  </div>`;
}

function compactMoney(value) {
  const amount = Number(value) || 0;
  const abs = Math.abs(amount);
  const sign = amount < 0 ? '-' : '';
  if (abs >= 1000000) return `${sign}$${(abs / 1000000).toFixed(1)}m`;
  if (abs >= 10000) return `${sign}$${Math.round(abs / 1000)}k`;
  if (abs >= 1000) return `${sign}$${(abs / 1000).toFixed(1)}k`;
  return money.format(amount);
}

function smoothPath(points) {
  if (!points.length) return '';
  const n = (value) => value.toFixed(1);
  let d = `M${n(points[0].x)},${n(points[0].y)}`;
  for (let i = 0; i < points.length - 1; i += 1) {
    const p0 = points[i - 1] || points[i];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[i + 2] || p2;
    const c1x = p1.x + (p2.x - p0.x) / 6;
    const c1y = p1.y + (p2.y - p0.y) / 6;
    const c2x = p2.x - (p3.x - p1.x) / 6;
    const c2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${n(c1x)},${n(c1y)} ${n(c2x)},${n(c2y)} ${n(p2.x)},${n(p2.y)}`;
  }
  return d;
}

function breakdownDonut(revenue, expenses, net) {
  const cx = 84;
  const cy = 84;
  const radius = 58;
  const circumference = 2 * Math.PI * radius;
  let slices = [];
  let caption = 'No activity this year';
  if (revenue > 0 && net >= 0) {
    slices = [
      { label: 'Expenses', value: Math.max(expenses, 0), color: '#9b2c2c' },
      { label: 'Net', value: net, color: '#2f5f8a' },
    ].filter((slice) => slice.value > 0);
    caption = 'Where revenue went';
  } else if (revenue > 0 || expenses > 0) {
    slices = [
      { label: 'Revenue', value: Math.max(revenue, 0), color: '#1f6b4a' },
      { label: 'Expenses', value: Math.max(expenses, 0), color: '#9b2c2c' },
    ].filter((slice) => slice.value > 0);
    caption = 'Expenses ran ahead of revenue';
  }
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const gap = slices.length > 1 ? 4 : 0;
  let offset = 0;
  const rings = total
    ? slices
        .map((slice) => {
          const length = Math.max(0, (slice.value / total) * circumference - gap);
          const ring = `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="${slice.color}" stroke-width="18" stroke-linecap="butt" stroke-dasharray="${length.toFixed(2)} ${(circumference - length).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})"><title>${escapeHtml(`${slice.label} ${money.format(slice.value)}`)}</title></circle>`;
          offset += (slice.value / total) * circumference;
          return ring;
        })
        .join('')
    : `<circle cx="${cx}" cy="${cy}" r="${radius}" fill="none" stroke="#e4e8e3" stroke-width="18" />`;
  const center = money.format(net);
  return `<div class="donut-card-body">
    <svg class="donut-chart" viewBox="0 0 168 168" role="img" aria-label="Breakdown of revenue, expenses, and net">
      ${rings}
      <text x="${cx}" y="80" text-anchor="middle" fill="#1d2a24" font-size="13" font-weight="700">${escapeHtml(center.length > 12 ? compactMoney(net) : center)}</text>
      <text x="${cx}" y="98" text-anchor="middle" fill="#5f6f66" font-size="11">Net</text>
    </svg>
    <div>
      <p class="muted">${escapeHtml(caption)}</p>
      ${[
        { label: 'Revenue', value: revenue, color: '#1f6b4a' },
        { label: 'Expenses', value: expenses, color: '#9b2c2c' },
        { label: 'Net', value: net, color: '#2f5f8a' },
      ]
        .map(
          (row) => `<div class="breakdown-row"><span><i style="background:${row.color}"></i>${escapeHtml(row.label)}</span><strong>${money.format(row.value)}</strong></div>`
        )
        .join('')}
    </div>
  </div>`;
}

function analyticsPanel(months, totals) {
  const rows = months || [];
  const revenue = Number(totals?.revenue) || 0;
  const expenses = Number(totals?.expenses) || 0;
  const net = Number(totals?.net) || 0;
  const series = [
    { key: 'income', label: 'Revenue', color: '#1f6b4a' },
    { key: 'expenses', label: 'Expenses', color: '#9b2c2c' },
    { key: 'net', label: 'Net', color: '#2f5f8a' },
  ];
  const width = 760;
  const height = 286;
  const pad = { l: 58, r: 16, t: 18, b: 32 };
  const values = rows.flatMap((month) => series.map((item) => Number(month[item.key]) || 0));
  const min = Math.min(0, ...values);
  const max = Math.max(1, ...values);
  const span = max - min || 1;
  const innerW = width - pad.l - pad.r;
  const innerH = height - pad.t - pad.b;
  const xAt = (index) => pad.l + (rows.length <= 1 ? innerW / 2 : (index / (rows.length - 1)) * innerW);
  const yAt = (value) => pad.t + ((max - value) / span) * innerH;
  const zero = yAt(0);
  const ticks = 4;
  const grid = Array.from({ length: ticks + 1 }, (_, index) => {
    const value = max - (span * index) / ticks;
    const y = yAt(value);
    return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${width - pad.r}" y2="${y.toFixed(1)}" stroke="#e6ebe7" stroke-width="1" />
      <text x="${pad.l - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#5f6f66" font-size="11">${escapeHtml(compactMoney(value))}</text>`;
  }).join('');
  const pointsFor = (key) =>
    rows.map((month, index) => ({ x: xAt(index), y: yAt(Number(month[key]) || 0), label: month.label, value: Number(month[key]) || 0 }));
  const revenuePoints = pointsFor('income');
  const revenueLine = smoothPath(revenuePoints);
  const area =
    revenuePoints.length > 1
      ? `${revenueLine} L${revenuePoints[revenuePoints.length - 1].x.toFixed(1)},${zero.toFixed(1)} L${revenuePoints[0].x.toFixed(1)},${zero.toFixed(1)} Z`
      : '';
  const lines = series
    .map((item) => {
      const points = pointsFor(item.key);
      const hits = points
        .map(
          (point) =>
            `<circle cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="8" fill="transparent"><title>${escapeHtml(`${point.label} ${item.label} ${money.format(point.value)}`)}</title></circle>`
        )
        .join('');
      return `<path d="${smoothPath(points)}" fill="none" stroke="${item.color}" stroke-width="2.75" stroke-linejoin="round" stroke-linecap="round" />${hits}`;
    })
    .join('');
  const labels = rows
    .map(
      (month, index) =>
        `<text x="${xAt(index).toFixed(1)}" y="${height - 10}" text-anchor="middle" fill="#5f6f66" font-size="11">${escapeHtml(month.label)}</text>`
    )
    .join('');
  const marginHint = revenue > 0 ? `${Math.round((net / revenue) * 100)}% of revenue` : 'No revenue yet';
  return `<div class="analytics">
    <div class="metric-row">
      <article class="metric-card revenue"><div class="metric-label">Revenue</div><div class="metric-value">${money.format(revenue)}</div><div class="metric-hint">Year total</div></article>
      <article class="metric-card expenses"><div class="metric-label">Expenses</div><div class="metric-value">${money.format(expenses)}</div><div class="metric-hint">Includes cost of goods</div></article>
      <article class="metric-card net"><div class="metric-label">Net</div><div class="metric-value">${money.format(net)}</div><div class="metric-hint">${escapeHtml(marginHint)}</div></article>
    </div>
    <div class="analytics-split">
      <article class="chart-card">
        <h3>Revenue, expenses, and net</h3>
        ${chartLegend(series)}
        <svg class="line-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Revenue, expenses, and net by month">
          <defs>
            <linearGradient id="revenue-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="#1f6b4a" stop-opacity="0.28" />
              <stop offset="100%" stop-color="#1f6b4a" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          ${grid}
          <line x1="${pad.l}" y1="${zero.toFixed(1)}" x2="${width - pad.r}" y2="${zero.toFixed(1)}" stroke="#c5cdc6" stroke-width="1.25" />
          ${area ? `<path d="${area}" fill="url(#revenue-fill)" stroke="none" />` : ''}
          ${lines}
          ${labels}
        </svg>
      </article>
      <article class="chart-card">
        <h3>Breakdown</h3>
        ${breakdownDonut(revenue, expenses, net)}
      </article>
    </div>
  </div>`;
}

async function openInvoiceFromBoard(id) {
  await switchTab('invoices');
  state.creating = false;
  state.selectedId = Number(id);
  await showSelectedDetail();
  renderList();
}

async function backupReminderBanner() {
  const days = Number(loadAppPrefs().backupReminderDays) || 0;
  if (!days || !window.api?.settings?.backupState) return '';
  try {
    const backup = await window.api.settings.backupState();
    const last = backup && backup.last_local_backup_at;
    if (last) {
      const then = new Date(`${String(last).replace(' ', 'T')}Z`);
      if (!Number.isNaN(then.getTime()) && (Date.now() - then.getTime()) / 86400000 < days) return '';
    }
    const when = last
      ? ` Last backup ${escapeHtml(formatBackupTime(last))}.`
      : ' There is no local backup yet.';
    return `<div class="alert-banner warn">Back up the books.${when} <button type="button" class="btn ghost" id="dash-backup">Open backup</button></div>`;
  } catch (_) {
    return '';
  }
}

async function renderDashboard() {
  const d = state.dashboard || (await window.api.dashboard(state.year));
  state.dashboard = d;
  const company = state.company || (await loadCompanyProfile());
  const reminder = await backupReminderBanner();
  const companyBanner = company.needs_setup
    ? `<div class="alert-banner warn">Company profile is incomplete. Open the Company tab to finish setup.</div>`
    : `<div class="alert-banner">${escapeHtml(company.display_name)} · ${escapeHtml([company.city, company.state].filter(Boolean).join(', ') || 'Address not set')}</div>`;
  const months = d.months || [];
  $('detail-root').innerHTML = detailShell(
    `Income & revenue · ${d.year}`,
    `<label class="muted">Year <input id="graph-year" type="number" min="2020" max="2100" value="${state.year}" style="width:90px" /></label>`,
    `    ${companyBanner}
    ${reminder}
    ${analyticsPanel(months, {
      revenue: d.profitAndLoss.totalIncome,
      expenses: d.profitAndLoss.totalExpenses + d.profitAndLoss.totalCogs,
      net: d.profitAndLoss.netIncome,
    })}
    ${cashFlowChart(months)}
    ${d.salesTax.nexusAlert ? `<div class="alert-banner warn">Texas remote-seller nexus alert: books revenue at/above $${(d.salesTax.nexusThreshold).toLocaleString()}.</div>` : ''}
    ${!d.franchiseUnder ? `<div class="alert-banner warn">Franchise no-tax-due threshold may be exceeded — review Tax → Compliance.</div>` : ''}
    <div class="stat-row">
      <div><div class="muted">Open invoices (AR)</div><strong>${money.format(d.accountsReceivable)}</strong><div class="meta">${d.openInvoiceCount} sent</div></div>
      <div><div class="muted">Sales tax collected</div><strong>${money.format(d.salesTax.taxCollected)}</strong></div>
      <div><div class="muted">Franchise threshold</div><strong>${d.franchiseUnder ? 'Under' : 'Review'}</strong></div>
    </div>
    ${
      d.crm
        ? `<div class="stat-row">
            <div><div class="muted">Weighted pipeline</div><strong>${money.format(d.crm.weightedPipeline || 0)}</strong><div class="meta">${d.crm.openDealCount || 0} open deals</div></div>
            <div><div class="muted">Collected from deals</div><strong>${money.format(d.crm.collectedFromDeals || 0)}</strong></div>
            <div><div class="muted">Open follow-ups</div><strong>${d.crm.openTaskCount || 0}</strong><div class="meta">${d.crm.overdueTaskCount || 0} overdue</div></div>
          </div>
          ${d.crm.overdueTaskCount ? `<div class="alert-banner warn">${d.crm.overdueTaskCount} overdue CRM follow-up${d.crm.overdueTaskCount === 1 ? '' : 's'}.</div>` : ''}`
        : ''
    }
    ${invoiceKanbanHtml()}
    <h3 class="section-title">Upcoming compliance</h3>
    <div class="line-items">
      ${(d.upcomingCompliance || [])
        .map(
          (c) => `<div class="record-card"><strong>${escapeHtml(c.title)}</strong><div class="meta">Due ${shownDate(c.due_date)} · ${escapeHtml(c.authority)}</div></div>`
        )
        .join('') || '<p class="muted">No open items.</p>'}
    </div>
    <p class="muted" style="margin-top:16px">Double-entry foundation with Texas tax-accounting helpers. Bank feeds / OCR / full payroll are out of scope for this local build.</p>`
  );
  $('detail-root').querySelector('.detail-card')?.classList.add('dashboard-wide');
  $('dash-backup')?.addEventListener('click', () => switchTab('settings'));
  $('detail-root').querySelectorAll('.invoice-card').forEach((card) => {
    card.addEventListener('click', () => openInvoiceFromBoard(card.dataset.invoice));
  });
  $('graph-year').addEventListener('change', async (event) => {
    state.year = Number(event.target.value) || state.year;
    state.dashboard = await window.api.dashboard(state.year);
    await renderDashboard();
  });
}

function renderAccountDetail(account) {
  const isNew = !account;
  $('detail-root').innerHTML = detailShell(
    isNew ? 'New account' : `${escapeHtml(account.code)} · ${escapeHtml(account.name)}`,
    `${isNew ? '' : ''}<button type="button" class="btn primary" id="detail-save">Save</button>`,
    `<div class="field-grid">
      <label class="field">Code<input id="d-code" value="${escapeHtml(account?.code || '')}" /></label>
      <label class="field">Type
        <select id="d-type">${['asset','liability','equity','income','cogs','expense'].map((t)=>`<option value="${t}" ${account?.account_type===t?'selected':''}>${t}</option>`).join('')}</select>
      </label>
      <label class="field full">Name<input id="d-name" value="${escapeHtml(account?.name || '')}" /></label>
      <label class="field full">Tax mapping<input id="d-taxmap" value="${escapeHtml(account?.tax_mapping || '')}" placeholder="e.g. schedule_c_8" /></label>
    </div>`
  );
  $('detail-save').addEventListener('click', async () => {
    try {
      const payload = {
        code: $('d-code').value.trim(),
        name: $('d-name').value.trim(),
        account_type: $('d-type').value,
        tax_mapping: $('d-taxmap').value.trim(),
      };
      const saved = isNew ? await window.api.accounts.create(payload) : await window.api.accounts.update(account.id, payload);
      state.creating = false;
      state.selectedId = saved.id;
      await refreshList();
      await showSelectedDetail();
    } catch (error) {
      await notify(error.message);
    }
  });
}

function contactRowHtml(contact = {}, index = 0) {
  return `<div class="repeat-row" data-contact-row="${index}">
    <input data-f="id" type="hidden" value="${escapeHtml(contact.id || '')}" />
    <input data-f="name" placeholder="Name" value="${escapeHtml(contact.name || '')}" />
    <input data-f="title" placeholder="Title" value="${escapeHtml(contact.title || '')}" />
    <input data-f="email" placeholder="Email" value="${escapeHtml(contact.email || '')}" />
    <input data-f="phone" placeholder="Phone" value="${escapeHtml(contact.phone || '')}" />
    <input data-f="source" placeholder="Source" value="${escapeHtml(contact.source || '')}" />
    <input data-f="owner" placeholder="Owner" value="${escapeHtml(contact.owner || '')}" />
    <input data-f="external_crm_id" placeholder="External id" value="${escapeHtml(contact.external_crm_id || '')}" />
    <label class="checkbox-inline"><input data-f="is_primary" type="checkbox" ${contact.is_primary ? 'checked' : ''}/> Primary</label>
    <label class="checkbox-inline"><input data-f="is_billing" type="checkbox" ${contact.is_billing ? 'checked' : ''}/> Billing</label>
    <button type="button" class="btn ghost" data-remove-contact="${index}">×</button>
  </div>`;
}

function accountRowHtml(account = {}, index = 0) {
  return `<div class="repeat-row" data-account-row="${index}">
    <input data-f="label" placeholder="Label" value="${escapeHtml(account.label || '')}" />
    <input data-f="account_number" placeholder="Account #" value="${escapeHtml(account.account_number || '')}" />
    <input data-f="account_type" placeholder="Type (billing/project)" value="${escapeHtml(account.account_type || 'billing')}" />
    <input data-f="payment_method" placeholder="Payment method" value="${escapeHtml(account.payment_method || '')}" />
    <input data-f="notes" placeholder="Notes" value="${escapeHtml(account.notes || '')}" />
    <label class="checkbox-inline"><input data-f="is_default" type="checkbox" ${account.is_default ? 'checked' : ''}/> Default</label>
    <button type="button" class="btn ghost" data-remove-account="${index}">×</button>
  </div>`;
}

function readRepeatRows(root, rowAttr) {
  return Array.from(root.querySelectorAll(`[${rowAttr}]`)).map((row) => {
    const get = (f) => row.querySelector(`[data-f="${f}"]`);
    const out = {};
    row.querySelectorAll('[data-f]').forEach((el) => {
      const key = el.dataset.f;
      out[key] = el.type === 'checkbox' ? el.checked : el.value;
    });
    void get;
    return out;
  });
}

const PIPELINE_STAGES = [
  ['lead', 'Lead'],
  ['qualified', 'Qualified'],
  ['proposal', 'Proposal'],
  ['negotiation', 'Negotiation'],
  ['won', 'Won'],
  ['lost', 'Lost'],
];

function customerPipelineDeal(row) {
  const deals = row?.relationship?.deals || [];
  const open = deals.filter((deal) => deal.stage !== 'won' && deal.stage !== 'lost');
  const order = { lead: 1, qualified: 2, proposal: 3, negotiation: 4 };
  if (open.length) {
    open.sort((a, b) => (order[b.stage] || 0) - (order[a.stage] || 0) || Number(b.id) - Number(a.id));
    return open[0];
  }
  if (deals.some((deal) => deal.stage === 'won')) return deals.find((deal) => deal.stage === 'won');
  if (deals.some((deal) => deal.stage === 'lost')) return deals.find((deal) => deal.stage === 'lost');
  return null;
}

function customerPipelineHtml(row) {
  const deal = customerPipelineDeal(row);
  const stage = deal?.stage || '';
  const caption = deal?.name || 'Not on the pipeline';
  const index = PIPELINE_STAGES.findIndex(([id]) => id === stage);
  const steps = PIPELINE_STAGES.map(([id, label], i) => {
    let cls = 'pipeline-step';
    if (stage === 'lost' && id === 'lost') cls += ' lost current';
    else if (stage && stage !== 'lost' && i < index) cls += ' done';
    else if (stage && stage !== 'lost' && i === index) cls += ' current';
    return `<button type="button" class="${cls}" data-stage="${id}" aria-pressed="${id === stage ? 'true' : 'false'}">
      <span class="seg"></span><span class="label">${label}</span>
    </button>`;
  }).join('');
  const stageLabel = stage ? PIPELINE_STAGES.find(([id]) => id === stage)[1] : 'No deal';
  return `<div class="pipeline-progress" title="${escapeHtml(caption)}">
    <div class="pipeline-steps" role="group" aria-label="Pipeline stage">${steps}</div>
    <div class="meta">${escapeHtml(stageLabel)} · ${escapeHtml(caption)}</div>
  </div>`;
}

function renderCustomerDetail(row, previewAccountNumber = '') {
  const isNew = !row;
  let contacts = (row?.contacts?.length ? row.contacts : [{ name: row?.contact || '', email: row?.email || '', phone: row?.phone || '', is_primary: true, is_billing: true }]).map((c) => ({ ...c }));
  let accounts = (row?.accounts || []).map((a) => ({ ...a }));
  if (!accounts.length) accounts = [{ label: '', account_number: row?.account_number || '', account_type: 'billing', payment_method: '', is_default: true }];

  let customerEditing = isNew;
  const accountOptions = (state.accounts || [])
    .filter((account) => Number(account.is_active) !== 0)
    .map((account) => `<option value="${account.id}">${escapeHtml(`${account.code} ${account.name}`)}</option>`)
    .join('');
  const workForm = isNew
    ? ''
    : `<div class="field-grid">
        <label class="field">Date<input id="w-date" type="date" value="${today()}" /></label>
        <label class="field">Account<select id="w-account"><option value="">None</option>${accountOptions}</select></label>
        <label class="field">Hours<input id="w-hours" type="number" min="0" step="0.25" /></label>
        <label class="field">Amount<input id="w-amount" type="number" min="0" step="0.01" /></label>
        <label class="field full">Description<input id="w-desc" placeholder="What work was done" /></label>
      </div>
      <p class="muted">Enter hours, an amount, or both. The account is optional.</p>
      <button type="button" class="btn ghost" id="w-save">Log work</button>`;
  $('detail-root').innerHTML = `<div class="detail-card customer-profile">
    <div class="detail-header customer-header">
      <div class="customer-title-block">
        <h2>${isNew ? 'New customer' : escapeHtml(row.name)}</h2>
        <div class="customer-record-actions">
          ${isNew ? '' : '<button type="button" class="btn ghost" id="detail-edit">Edit</button>'}
          <button type="button" class="btn primary${isNew ? '' : ' hidden'}" id="detail-save">Save</button>
          ${isNew ? '' : '<button type="button" class="btn danger hidden" id="detail-delete">Delete</button>'}
        </div>
      </div>
      ${customerPipelineHtml(row)}
    </div>
    <div class="customer-subtabs" role="tablist" aria-label="Customer">
      <button type="button" class="subtab active" data-customer-pane="basic">Basic information</button>
      <button type="button" class="subtab" data-customer-pane="notes">Notes & interactions</button>
      <button type="button" class="subtab" data-customer-pane="work">Client work</button>
      <button type="button" class="subtab" data-customer-pane="contracts">Contracts</button>
    </div>
    <div id="customer-pane-basic">
    <div class="field-grid">
      <div class="company-section-title">Customer</div>
      <label class="field">Name<input id="d-name" value="${escapeHtml(row?.name || '')}" /></label>
      <label class="field">Account #<input id="d-acct" value="${escapeHtml(row?.account_number || previewAccountNumber || '')}" /></label>
      <label class="field">Primary contact<input id="d-contact" value="${escapeHtml(row?.contact || '')}" /></label>
      <label class="field">Phone<input id="d-phone" value="${escapeHtml(row?.phone || '')}" /></label>
      <label class="field">Email<input id="d-email" value="${escapeHtml(row?.email || '')}" /></label>
      <label class="field">Billing email<input id="d-bill-email" value="${escapeHtml(row?.billing_email || '')}" /></label>
      <label class="field">Payment terms<input id="d-terms" value="${escapeHtml(row?.payment_terms || '')}" placeholder="Net 30" /></label>
      <label class="field checkbox-field"><input id="d-exempt" type="checkbox" ${row?.tax_exempt ? 'checked' : ''}/> Tax exempt</label>
      <div class="company-section-title">Billing address</div>
      <label class="field full">Street<input id="d-bill1" value="${escapeHtml(row?.billing_address_line1 || row?.address || '')}" /></label>
      <label class="field full">Line 2<input id="d-bill2" value="${escapeHtml(row?.billing_address_line2 || '')}" /></label>
      <label class="field">City<input id="d-bill-city" value="${escapeHtml(row?.billing_city || '')}" /></label>
      <label class="field">State<input id="d-bill-state" maxlength="2" value="${escapeHtml(row?.billing_state || '')}" /></label>
      <label class="field">ZIP<input id="d-bill-zip" value="${escapeHtml(row?.billing_postal_code || '')}" /></label>
    </div>
    <details class="more-details">
      <summary>More details</summary>
      <div class="field-grid">
        <label class="field">Website<input id="d-website" value="${escapeHtml(row?.website || '')}" /></label>
        <label class="field">Industry<input id="d-industry" value="${escapeHtml(row?.industry || '')}" /></label>
        <label class="field">Source<input id="d-source" value="${escapeHtml(row?.source || '')}" /></label>
        <label class="field">Owner<input id="d-owner" value="${escapeHtml(row?.owner || '')}" /></label>
        <label class="field">External CRM id<input id="d-external" value="${escapeHtml(row?.external_crm_id || '')}" /></label>
        <label class="field">Tags<input id="d-tags" value="${escapeHtml(row?.tags || '')}" placeholder="vip, texas" /></label>
        <label class="field">Credit limit<input id="d-credit" type="number" step="0.01" value="${row?.credit_limit || 0}" /></label>
        <label class="field">Tax ID<input id="d-taxid" value="${escapeHtml(row?.tax_id || '')}" /></label>
        <div class="company-section-title">Shipping address</div>
        <label class="field full">Street<input id="d-ship1" value="${escapeHtml(row?.shipping_address_line1 || '')}" /></label>
        <label class="field full">Line 2<input id="d-ship2" value="${escapeHtml(row?.shipping_address_line2 || '')}" /></label>
        <label class="field">City<input id="d-ship-city" value="${escapeHtml(row?.shipping_city || '')}" /></label>
        <label class="field">State<input id="d-ship-state" maxlength="2" value="${escapeHtml(row?.shipping_state || '')}" /></label>
        <label class="field">ZIP<input id="d-ship-zip" value="${escapeHtml(row?.shipping_postal_code || '')}" /></label>
      </div>
      <h3 class="section-title">Accounts</h3>
      <div id="d-accounts" class="repeat-list"></div>
      <button type="button" class="btn ghost" id="add-account">Add account</button>
    </details>
    <div id="crm-customer-extra"></div>
    <h3 class="section-title">Contacts</h3>
    <div id="d-contacts" class="repeat-list"></div>
    <button type="button" class="btn ghost" id="add-contact">Add contact</button>
    </div>
    <div id="customer-pane-notes" class="hidden">
      <label class="field full">Profile notes<textarea id="d-notes" rows="3">${escapeHtml(row?.notes || '')}</textarea></label>
      <div id="customer-activity-list" class="activity-list"></div>
      <h3 class="section-title">Add New Note</h3>
      <div class="field-grid">
        <label class="field">Type<select id="c-act-type"><option value="note">Note</option><option value="call">Call</option><option value="email">Email</option><option value="meeting">Meeting</option><option value="task">Task</option></select></label>
        <label class="field">Due<input id="c-act-due" type="date" /></label>
        <label class="field full">Subject<input id="c-act-subject" /></label>
        <label class="field full">What happened<textarea id="c-act-body" rows="3"></textarea></label>
      </div>
      <button type="button" class="btn ghost" id="c-act-save">Add New Note</button>
    </div>
    <div id="customer-pane-work" class="hidden"></div>
    <div id="customer-pane-contracts" class="hidden"></div>
    <div id="customer-work" class="customer-work">
      <h3 class="section-title">Work log</h3>
      <div id="work-log-list" class="activity-list"></div>
      ${workForm}
    </div>
  </div>`;

  if (!isNew) {
    let pipelineSaveInFlight = false;
    $('detail-root').querySelectorAll('.pipeline-step').forEach((button) => {
      button.addEventListener('click', () => saveCustomerStage(button.dataset.stage));
    });
    async function saveCustomerStage(nextStage) {
      if (!nextStage || pipelineSaveInFlight) return;
      const deal = customerPipelineDeal(row);
      if (deal && deal.stage === nextStage) return;
      pipelineSaveInFlight = true;
      try {
        let lossReason = deal?.loss_reason || '';
        if (nextStage === 'lost' && !String(lossReason).trim()) {
          lossReason = await askText('Why was this customer lost?');
          if (!lossReason) return;
        }
        let saved;
        if (deal) {
          saved = await window.api.crm.deals.update(deal.id, {
            stage: nextStage,
            customer_id: row.id,
            loss_reason: lossReason,
          });
        } else if (nextStage === 'won') {
          const opened = await window.api.crm.deals.create({
            customer_id: row.id,
            name: row.name,
            stage: 'lead',
          });
          try {
            saved = await window.api.crm.deals.update(opened.id, { stage: 'won', customer_id: row.id });
          } catch (error) {
            await window.api.crm.deals.delete(opened.id);
            throw error;
          }
        } else {
          saved = await window.api.crm.deals.create({
            customer_id: row.id,
            name: row.name,
            stage: nextStage,
            loss_reason: lossReason,
          });
        }
        if (nextStage === 'won' && saved?.invoice_id && !deal?.invoice_id) {
          await notify(`Deal marked won. Draft invoice #${saved.invoice_id} is ready to review.`);
        }
        await refreshList({ keepSelection: true });
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      } finally {
        pipelineSaveInFlight = false;
      }
    }
  }

  const contactsRoot = $('d-contacts');
  const accountsRoot = $('d-accounts');
  function applyCustomerEditing() {
    const lock = !customerEditing;
    $('customer-pane-basic').querySelectorAll('input, textarea, select').forEach((el) => {
      const textual = el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'hidden'].includes(el.type));
      if (textual) {
        el.readOnly = lock;
        el.disabled = false;
      } else if (el.type !== 'hidden') {
        el.disabled = lock;
      }
    });
    const profileNotes = $('d-notes');
    if (profileNotes) profileNotes.readOnly = lock;
    $('add-contact').classList.toggle('hidden', lock);
    $('add-account').classList.toggle('hidden', lock);
    $('customer-pane-basic').querySelectorAll('[data-remove-contact], [data-remove-account]').forEach((btn) => {
      btn.classList.toggle('hidden', lock);
    });
    $('detail-edit')?.classList.toggle('hidden', customerEditing);
    $('detail-save').classList.toggle('hidden', !customerEditing);
    $('detail-delete')?.classList.toggle('hidden', !customerEditing);
  }
  function renderContacts() {
    contactsRoot.innerHTML = contacts.map((c, i) => contactRowHtml(c, i)).join('') || '<p class="muted">No contacts yet.</p>';
    applyCustomerEditing();
  }
  function renderAccounts() {
    accountsRoot.innerHTML = accounts.map((a, i) => accountRowHtml(a, i)).join('') || '<p class="muted">No accounts yet.</p>';
    applyCustomerEditing();
  }
  function syncContactsFromDom() {
    contacts = readRepeatRows(contactsRoot, 'data-contact-row');
  }
  function syncAccountsFromDom() {
    accounts = readRepeatRows(accountsRoot, 'data-account-row');
  }
  renderContacts();
  renderAccounts();
  if (!isNew && uiHooks.fillCustomerExtra) uiHooks.fillCustomerExtra(row);
  $('add-contact').addEventListener('click', () => {
    syncContactsFromDom();
    contacts.push({ name: '', title: '', email: '', phone: '', is_primary: false, is_billing: false });
    renderContacts();
  });
  $('add-account').addEventListener('click', () => {
    syncAccountsFromDom();
    accounts.push({ label: '', account_number: '', account_type: 'billing', payment_method: '', notes: '', is_default: false });
    renderAccounts();
  });
  contactsRoot.addEventListener('click', (e) => {
    if (e.target.dataset.removeContact == null) return;
    syncContactsFromDom();
    contacts.splice(Number(e.target.dataset.removeContact), 1);
    renderContacts();
  });
  accountsRoot.addEventListener('click', (e) => {
    if (e.target.dataset.removeAccount == null) return;
    syncAccountsFromDom();
    accounts.splice(Number(e.target.dataset.removeAccount), 1);
    renderAccounts();
  });

  function showCustomerPane(name) {
    document.querySelectorAll('[data-customer-pane]').forEach((button) => {
      const on = button.dataset.customerPane === name;
      button.classList.toggle('active', on);
      button.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('customer-pane-basic').classList.toggle('hidden', name !== 'basic');
    $('customer-pane-notes').classList.toggle('hidden', name !== 'notes');
    $('customer-pane-work').classList.toggle('hidden', name !== 'work');
    $('customer-pane-contracts').classList.toggle('hidden', name !== 'contracts');
    if (name === 'notes') $('c-act-subject')?.focus();
    if (name === 'work' && window.clientWorkUi) window.clientWorkUi.mountCustomer(row);
    if (name === 'contracts' && window.contractsUi) window.contractsUi.mount(row);
  }
  document.querySelectorAll('[data-customer-pane]').forEach((button) => {
    button.addEventListener('click', () => showCustomerPane(button.dataset.customerPane));
  });
  $('detail-edit')?.addEventListener('click', () => {
    customerEditing = true;
    applyCustomerEditing();
  });

  async function renderInteractions() {
    const list = $('customer-activity-list');
    if (!list) return;
    if (isNew || !window.api.crm) {
      list.innerHTML = '<p class="muted">Save the customer before recording interactions.</p>';
      return;
    }
    const items = (await window.api.crm.activities.list({ customer_id: row.id })).slice().sort((a, b) => b.id - a.id);
    list.innerHTML = items.length
      ? items
          .map((activity) => {
            const when = shownDate(activity.created_at || activity.due_date || '');
            const done = activity.status === 'done';
            return `<div class="record-card activity-card">
              <div>
                <strong>${escapeHtml(activity.activity_type)}</strong> ${escapeHtml(activity.subject || '')}
                <div class="meta">${when}${activity.due_date ? ` · due ${shownDate(activity.due_date)}` : ''}${done ? ' · done' : ''}${activity.overdue ? ' · overdue' : ''}</div>
                ${activity.body ? `<div>${escapeHtml(activity.body)}</div>` : ''}
              </div>
              ${activity.activity_type === 'task' && !done ? `<button type="button" class="btn ghost" data-complete-activity="${activity.id}">Done</button>` : ''}
            </div>`;
          })
          .join('')
      : '<p class="muted">No notes or interactions yet.</p>';
  }
  $('customer-activity-list').addEventListener('click', async (event) => {
    const id = event.target.dataset.completeActivity;
    if (!id) return;
    try {
      await window.api.crm.activities.complete(Number(id));
      await renderInteractions();
    } catch (error) {
      await notify(error.message);
    }
  });
  $('c-act-save').addEventListener('click', async () => {
    if (isNew) {
      await notify('This note will be saved with the customer.');
      return;
    }
    if (!$('c-act-subject').value.trim() && !$('c-act-body').value.trim()) {
      await notify('Enter a note');
      return;
    }
    try {
      await window.api.crm.activities.create({
        customer_id: row.id,
        activity_type: $('c-act-type').value,
        due_date: $('c-act-due').value || null,
        subject: $('c-act-subject').value.trim(),
        body: $('c-act-body').value.trim(),
      });
      $('c-act-subject').value = '';
      $('c-act-body').value = '';
      $('c-act-due').value = '';
      await renderInteractions();
    } catch (error) {
      await notify(error.message);
    }
  });
  renderInteractions();

  function workMeasure(entry) {
    const parts = [];
    if (entry.hours != null) parts.push(`${entry.hours} h`);
    if (entry.amount != null) parts.push(money.format(entry.amount));
    return parts.join(' · ');
  }
  async function renderWorkLogs() {
    const list = $('work-log-list');
    if (!list) return;
    if (isNew) {
      list.innerHTML = '<p class="muted">Save the customer before logging work.</p>';
      return;
    }
    const items = await window.api.workLogs.list({ customer_id: row.id });
    const hours = items.reduce((sum, entry) => sum + (entry.hours || 0), 0);
    const amount = items.reduce((sum, entry) => sum + (entry.amount || 0), 0);
    const totals = [];
    if (items.some((entry) => entry.hours != null)) totals.push(`${Math.round(hours * 100) / 100} h`);
    if (items.some((entry) => entry.amount != null)) totals.push(money.format(Math.round(amount * 100) / 100));
    list.innerHTML = items.length
      ? `${totals.length ? `<p class="muted">${totals.join(' · ')}</p>` : ''}${items
          .map((entry) => {
            const account = entry.account_code ? `${entry.account_code} ${entry.account_name}` : '';
            return `<div class="record-card activity-card">
              <div>
                <strong>${escapeHtml(entry.work_date)}</strong> ${escapeHtml(entry.description)}
                <div class="meta">${escapeHtml(workMeasure(entry))}${account ? ` · ${escapeHtml(account)}` : ''}</div>
              </div>
              <button type="button" class="btn ghost" data-delete-work="${entry.id}">Remove</button>
            </div>`;
          })
          .join('')}`
      : '<p class="muted">No work logged yet.</p>';
  }
  $('work-log-list').addEventListener('click', async (event) => {
    const id = event.target.dataset.deleteWork;
    if (!id) return;
    if (!(await askConfirm('Remove this work entry?'))) return;
    try {
      await window.api.workLogs.delete(Number(id));
      await renderWorkLogs();
    } catch (error) {
      await notify(error.message);
    }
  });
  if (!isNew) {
    $('w-save').addEventListener('click', async () => {
      try {
        const hoursRaw = $('w-hours').value.trim();
        const amountRaw = $('w-amount').value.trim();
        await window.api.workLogs.create({
          customer_id: row.id,
          account_id: $('w-account').value || null,
          work_date: $('w-date').value,
          description: $('w-desc').value.trim(),
          hours: hoursRaw === '' ? null : Number(hoursRaw),
          amount: amountRaw === '' ? null : Number(amountRaw),
        });
        $('w-desc').value = '';
        $('w-hours').value = '';
        $('w-amount').value = '';
        $('w-account').value = '';
        await renderWorkLogs();
      } catch (error) {
        await notify(error.message);
      }
    });
  }
  renderWorkLogs();

  let customerSaveInFlight = false;
  async function persistCustomer({ showRecord = true } = {}) {
    if (customerSaveInFlight) return 'failed';
    customerSaveInFlight = true;
    try {
      syncContactsFromDom();
      syncAccountsFromDom();
      const draftNote = isNew
        ? {
            activity_type: $('c-act-type')?.value || 'note',
            due_date: $('c-act-due')?.value || null,
            subject: $('c-act-subject')?.value.trim() || '',
            body: $('c-act-body')?.value.trim() || '',
          }
        : null;
      const payload = {
        name: $('d-name').value.trim(),
        account_number: $('d-acct').value.trim(),
        contact: $('d-contact').value.trim(),
        phone: $('d-phone').value.trim(),
        email: $('d-email').value.trim(),
        billing_email: $('d-bill-email').value.trim(),
        website: $('d-website').value.trim(),
        industry: $('d-industry').value.trim(),
        source: $('d-source').value.trim(),
        owner: $('d-owner').value.trim(),
        external_crm_id: $('d-external').value.trim(),
        tags: $('d-tags').value.trim(),
        payment_terms: $('d-terms').value.trim(),
        credit_limit: Number($('d-credit').value || 0),
        tax_id: $('d-taxid').value.trim(),
        tax_exempt: $('d-exempt').checked,
        billing_address_line1: $('d-bill1').value.trim(),
        billing_address_line2: $('d-bill2').value.trim(),
        billing_city: $('d-bill-city').value.trim(),
        billing_state: $('d-bill-state').value.trim(),
        billing_postal_code: $('d-bill-zip').value.trim(),
        address: $('d-bill1').value.trim(),
        shipping_address_line1: $('d-ship1').value.trim(),
        shipping_address_line2: $('d-ship2').value.trim(),
        shipping_city: $('d-ship-city').value.trim(),
        shipping_state: $('d-ship-state').value.trim(),
        shipping_postal_code: $('d-ship-zip').value.trim(),
        notes: $('d-notes').value.trim(),
        contacts,
        accounts,
      };
      if (isNew && window.api.crm) {
        const match = await window.api.crm.match({
          name: payload.name,
          email: payload.email || payload.billing_email,
          external_crm_id: payload.external_crm_id,
        });
        if (match?.customer) {
          const openExisting = await askConfirm(
            `A customer already matches on ${match.matchedOn}: ${match.customer.name}. Open that record instead of creating a duplicate?`
          );
          if (openExisting) {
            pendingNewCustomer = null;
            state.creating = false;
            state.selectedId = match.customer.id;
            await refreshList({ keepSelection: true });
            await showSelectedDetail();
            return 'opened-existing';
          }
        }
      }
      const saved = isNew
        ? await window.api.customers.create(payload)
        : await window.api.customers.update(row.id, payload);
      if (isNew && draftNote && (draftNote.subject || draftNote.body) && window.api.crm?.activities?.create) {
        try {
          await window.api.crm.activities.create({
            customer_id: saved.id,
            activity_type: draftNote.activity_type,
            due_date: draftNote.due_date,
            subject: draftNote.subject,
            body: draftNote.body,
          });
        } catch (error) {
          await notify(error.message);
        }
      }
      pendingNewCustomer = null;
      state.creating = false;
      state.selectedId = saved.id;
      if (showRecord) {
        await refreshList();
        await showSelectedDetail();
      }
      return 'saved';
    } catch (error) {
      await notify(error.message);
      return 'failed';
    } finally {
      customerSaveInFlight = false;
    }
  }
  if (isNew) pendingNewCustomer = { save: persistCustomer };
  $('detail-save').addEventListener('click', () => persistCustomer({ showRecord: true }));
  if (!isNew) {
    $('detail-delete').addEventListener('click', async () => {
      if (!(await askConfirm('Delete this customer?'))) return;
      await window.api.customers.delete(row.id);
      state.selectedId = null;
      await refreshList();
      showEmptyDetail();
    });
  }
}

function renderPartyDetail(kind, row) {
  if (kind === 'customers') return renderCustomerDetail(row);
  const isNew = !row;
  const isVendor = true;
  $('detail-root').innerHTML = detailShell(
    isNew ? 'New vendor' : escapeHtml(row.name),
    `${isNew ? '' : '<button type="button" class="btn danger" id="detail-delete">Delete</button>'}
     <button type="button" class="btn primary" id="detail-save">Save</button>`,
    `<div class="field-grid">
      <label class="field">Name<input id="d-name" value="${escapeHtml(row?.name || '')}" /></label>
      <label class="field">Contact<input id="d-contact" value="${escapeHtml(row?.contact || '')}" /></label>
      <label class="field">Email<input id="d-email" value="${escapeHtml(row?.email || '')}" /></label>
      <label class="field full">Address<textarea id="d-address" rows="2">${escapeHtml(row?.address || '')}</textarea></label>
      <label class="field full">Notes<textarea id="d-notes" rows="2">${escapeHtml(row?.notes || '')}</textarea></label>
      <label class="field checkbox-field"><input id="d-1099" type="checkbox" ${row?.is_1099 !== false ? 'checked' : ''}/> 1099 contractor</label>
      <label class="field checkbox-field"><input id="d-tin" type="checkbox" ${row?.tin_on_file ? 'checked' : ''}/> W-9 / TIN on file</label>
    </div>`
  );
  $('detail-save').addEventListener('click', async () => {
    try {
      const payload = {
        name: $('d-name').value.trim(),
        contact: $('d-contact').value.trim(),
        email: $('d-email').value.trim(),
        address: $('d-address').value.trim(),
        notes: $('d-notes').value.trim(),
        is_1099: $('d-1099').checked,
        tin_on_file: $('d-tin').checked,
      };
      const saved = isNew ? await window.api.vendors.create(payload) : await window.api.vendors.update(row.id, payload);
      state.creating = false;
      state.selectedId = saved.id;
      await refreshList();
      await showSelectedDetail();
    } catch (error) {
      await notify(error.message);
    }
  });
  if (!isNew) {
    $('detail-delete').addEventListener('click', async () => {
      if (!(await askConfirm('Delete this vendor?'))) return;
      await window.api.vendors.delete(row.id);
      state.selectedId = null;
      await refreshList();
      showEmptyDetail();
    });
  }
  void isVendor;
}

function blankLine() {
  return { description: '', quantity: 1, unit_price: 0, product_id: '', taxable: true };
}

function activeProducts() {
  return (state.products || []).filter((product) => product.is_active !== false);
}

function invoicePdfMeta(invoice) {
  if (!invoice) return '';
  const doc = invoice.issued_pdf || invoice.latest_pdf;
  const journal = invoice.journal_entry_id ? `Posted to ledger (journal #${invoice.journal_entry_id}). ` : '';
  if (!doc) return journal.trim();
  const kind = doc.kind === 'issued' ? 'Issued PDF locked to this invoice' : 'Latest PDF preview';
  const short = String(doc.sha256 || '').slice(0, 12);
  return `${journal}${kind}: ${doc.file_name}${short ? ` · ${short}…` : ''}`;
}

function previewInvoiceTotals(lines, taxable, rate, discount) {
  const round = (n) => Math.round((Number(n) || 0) * 100) / 100;
  const subtotal = round(lines.reduce((sum, line) => sum + line.quantity * line.unit_price, 0));
  const disc = Math.min(Math.max(round(discount), 0), subtotal);
  const net = round(subtotal - disc);
  const taxableGross = taxable
    ? round(lines.reduce((sum, line) => sum + (line.taxable === false ? 0 : line.quantity * line.unit_price), 0))
    : 0;
  const share = subtotal > 0 ? taxableGross / subtotal : 0;
  const taxableBase = round(taxableGross - disc * share);
  const tax = taxable ? round(taxableBase * rate) : 0;
  return { subtotal, disc, taxableBase, tax, total: round(net + tax) };
}

function renderInvoiceDetail(invoice) {
  const isNew = !invoice;
  const items = invoice?.items?.length ? invoice.items : [blankLine()];
  const customers = state.customers;
  const locked = !!(invoice && invoice.journal_entry_id);
  $('detail-root').innerHTML = detailShell(
    isNew ? 'New invoice' : escapeHtml(invoice.invoice_number || `Invoice #${invoice.id}`),
    `${isNew ? '' : '<button type="button" class="btn ghost" id="detail-pdf">PDF</button><button type="button" class="btn danger" id="detail-delete">Delete</button>'}
     ${locked && invoice.status === 'sent' ? '<button type="button" class="btn primary" id="detail-paid">Mark paid</button>' : ''}
     ${locked ? '' : '<button type="button" class="btn primary" id="detail-save">Save</button>'}`,
    `<div class="invoice-status-field">
      <span>Status</span>
      ${invoiceStatusBar(invoice?.status || 'draft')}
    </div>
    <div class="field-grid">
      <label class="field">Customer
        <select id="d-customer" ${locked ? 'disabled' : ''}><option value="">Select…</option>
          ${customers.map((c)=>`<option value="${c.id}" ${String(invoice?.customer_id)===String(c.id)?'selected':''}>${escapeHtml(c.name)}</option>`).join('')}
        </select>
      </label>
      <label class="field">Issue date<input id="d-date" type="date" ${locked ? 'disabled' : ''} value="${escapeHtml(invoice?.issue_date || today())}" /></label>
      <label class="field">Due date<input id="d-due" type="date" ${locked ? 'disabled' : ''} value="${escapeHtml(invoice?.due_date || '')}" /></label>
      <label class="field">Service date<input id="d-service" type="date" ${locked ? 'disabled' : ''} value="${escapeHtml(invoice?.service_date || '')}" /></label>
      <label class="field">PO number<input id="d-po" ${locked ? 'disabled' : ''} value="${escapeHtml(invoice?.po_number || '')}" /></label>
      <label class="field">Payment terms<input id="d-terms" ${locked ? 'disabled' : ''} value="${escapeHtml(invoice?.payment_terms || state.company?.payment_terms || 'Net 30')}" /></label>
      <label class="field">Discount<input id="d-discount" type="number" min="0" step="0.01" ${locked ? 'disabled' : ''} value="${invoice?.discount_amount ?? 0}" /></label>
      <label class="field checkbox-field"><input id="d-taxable" type="checkbox" ${locked ? 'disabled' : ''} ${invoice?.taxable ? 'checked' : ''}/> Taxable (sales tax)</label>
      <label class="field">Sales tax rate<input id="d-taxrate" type="number" step="0.0001" min="0" max="0.0825" ${locked ? 'disabled' : ''} value="${invoice?.sales_tax_rate ?? state.company?.default_sales_tax_rate ?? 0.0625}" /></label>
      <label class="field full">Exemption note<textarea id="d-exempt" rows="2" ${locked ? 'disabled' : ''}>${escapeHtml(invoice?.exemption_note || '')}</textarea></label>
      <label class="field full">Late fee terms<textarea id="d-late" rows="2" ${locked ? 'disabled' : ''}>${escapeHtml(invoice?.late_fee_terms || '')}</textarea></label>
      <label class="field full">Notes<textarea id="d-notes" rows="2" ${locked ? 'disabled' : ''}>${escapeHtml(invoice?.notes || '')}</textarea></label>
    </div>
    <p class="muted">Leave the due date blank to calculate it from the payment terms (Net 30, Net 15, or Due on Receipt). Uncheck Tax on a line when that charge is not taxable.</p>
    <h3 class="section-title">Line items</h3>
    <div class="line-items" id="d-lines"></div>
    ${locked ? '' : '<button type="button" class="btn ghost" id="add-line">Add line</button>'}
    <p class="muted" id="d-totals"></p>
    ${invoice?.deal ? `<p class="muted">CRM deal #${invoice.deal.id} · ${escapeHtml(invoice.deal.name)} · ${escapeHtml(invoice.deal.stage)} · books status ${escapeHtml(invoice.deal.accounting_status || invoice.status)}</p>` : ''}
    <p class="muted" id="invoice-pdf-meta">${escapeHtml(invoicePdfMeta(invoice))}</p>`
  );

  const linesRoot = $('d-lines');
  let lines = items.map((item) => ({ ...item, taxable: item.taxable !== false }));
  function renderLines() {
    const products = activeProducts();
    linesRoot.innerHTML = lines
      .map(
        (item, index) => `<div class="line-item invoice-line">
        <select data-i="${index}" data-f="product_id" ${locked ? 'disabled' : ''}>
          <option value="">Custom</option>
          ${products
            .map(
              (product) =>
                `<option value="${product.id}" ${String(item.product_id) === String(product.id) ? 'selected' : ''}>${escapeHtml(product.name)}</option>`
            )
            .join('')}
        </select>
        <input data-i="${index}" data-f="description" placeholder="Description" ${locked ? 'disabled' : ''} value="${escapeHtml(item.description || '')}" />
        <input data-i="${index}" data-f="quantity" type="number" step="0.01" ${locked ? 'disabled' : ''} value="${item.quantity}" />
        <input data-i="${index}" data-f="unit_price" type="number" step="0.01" ${locked ? 'disabled' : ''} value="${item.unit_price}" />
        <label class="line-tax"><input data-i="${index}" data-f="taxable" type="checkbox" ${locked ? 'disabled' : ''} ${item.taxable === false ? '' : 'checked'}/> Tax</label>
        ${locked ? '' : `<button type="button" class="btn ghost" data-remove="${index}">×</button>`}</div>`
      )
      .join('');
    updateTotals();
  }
  function readLines() {
    return lines.map((item, index) => {
      const product = linesRoot.querySelector(`[data-i="${index}"][data-f="product_id"]`);
      const desc = linesRoot.querySelector(`[data-i="${index}"][data-f="description"]`);
      const qty = linesRoot.querySelector(`[data-i="${index}"][data-f="quantity"]`);
      const price = linesRoot.querySelector(`[data-i="${index}"][data-f="unit_price"]`);
      const tax = linesRoot.querySelector(`[data-i="${index}"][data-f="taxable"]`);
      return {
        product_id: product?.value || '',
        description: desc?.value || '',
        quantity: Number(qty?.value || 0),
        unit_price: Number(price?.value || 0),
        taxable: tax ? tax.checked : item.taxable !== false,
      };
    });
  }
  function updateTotals() {
    const current = readLines();
    const customer = customers.find((row) => String(row.id) === String($('d-customer').value));
    const headerTaxable = customer?.tax_exempt ? false : $('d-taxable').checked;
    const totals = previewInvoiceTotals(
      current,
      headerTaxable,
      Number($('d-taxrate').value || 0),
      Number($('d-discount').value || 0)
    );
    const exemptNote = customer?.tax_exempt ? 'Tax-exempt customer. ' : '';
    $('d-totals').textContent = `${exemptNote}Subtotal ${money.format(totals.subtotal)} · Discount ${money.format(totals.disc)} · Taxable ${money.format(totals.taxableBase)} · Texas sales tax ${money.format(totals.tax)} · Total ${money.format(totals.total)}`;
  }
  function invoicePayload(status) {
    return {
      customer_id: Number($('d-customer').value) || null,
      status: status || $('d-status').value,
      issue_date: $('d-date').value,
      due_date: $('d-due').value || null,
      service_date: $('d-service').value || '',
      po_number: $('d-po').value.trim(),
      payment_terms: $('d-terms').value.trim(),
      discount_amount: Number($('d-discount').value || 0),
      exemption_note: $('d-exempt').value.trim(),
      late_fee_terms: $('d-late').value.trim(),
      notes: $('d-notes').value.trim(),
      taxable: $('d-taxable').checked,
      sales_tax_rate: Number($('d-taxrate').value || 0),
      items: readLines()
        .filter((line) => line.description)
        .map((line) => ({ ...line, product_id: Number(line.product_id) || null })),
    };
  }
  function paintInvoiceStatus(status) {
    const input = $('d-status');
    if (input) input.value = status;
    $('detail-root').querySelectorAll('.status-step').forEach((btn) => {
      const on = btn.dataset.status === status;
      btn.classList.toggle('current', on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  let statusSaveInFlight = false;
  async function saveInvoiceStatus(nextStatus) {
    const previous = $('d-status')?.value || invoice?.status || 'draft';
    if (!nextStatus || nextStatus === previous || statusSaveInFlight) return;
    statusSaveInFlight = true;
    paintInvoiceStatus(nextStatus);
    // A sent invoice is already posted. Paid only records the payment; the form
    // fields are not an edit, and the books reject a full update.
    const markPaidOnly = !isNew && invoice.journal_entry_id && invoice.status === 'sent' && nextStatus === 'paid';
    const payload = markPaidOnly ? { status: 'paid' } : invoicePayload(nextStatus);
    if (!markPaidOnly) {
      if (!payload.customer_id) {
        paintInvoiceStatus(previous);
        statusSaveInFlight = false;
        return notify('Select a customer.');
      }
      if (!payload.items.length) {
        paintInvoiceStatus(previous);
        statusSaveInFlight = false;
        return notify('Add at least one line item.');
      }
    }
    try {
      const saved = isNew
        ? await window.api.invoices.create(payload)
        : await window.api.invoices.update(invoice.id, payload);
      state.creating = false;
      state.selectedId = saved.id;
      await refreshList({ keepSelection: true });
      await showSelectedDetail();
    } catch (error) {
      paintInvoiceStatus(previous);
      await notify(error.message);
    } finally {
      statusSaveInFlight = false;
    }
  }
  $('detail-root').querySelectorAll('.status-step').forEach((btn) => {
    btn.addEventListener('click', () => saveInvoiceStatus(btn.dataset.status));
  });
  renderLines();
  if (!locked) {
    linesRoot.addEventListener('input', () => {
      lines = readLines();
      updateTotals();
    });
    linesRoot.addEventListener('change', (event) => {
      lines = readLines();
      if (event.target.dataset.f === 'product_id' && event.target.value) {
        const product = activeProducts().find((item) => String(item.id) === event.target.value);
        const index = Number(event.target.dataset.i);
        if (product && lines[index]) {
          lines[index].description = product.name;
          lines[index].unit_price = product.default_price;
          lines[index].taxable = !!product.taxable;
          lines[index].product_id = product.id;
          renderLines();
          return;
        }
      }
      updateTotals();
    });
    linesRoot.addEventListener('click', (e) => {
      if (e.target.dataset.remove == null) return;
      lines = readLines();
      lines.splice(Number(e.target.dataset.remove), 1);
      if (!lines.length) lines = [blankLine()];
      renderLines();
    });
    $('add-line').addEventListener('click', () => {
      lines = readLines();
      lines.push(blankLine());
      renderLines();
    });
    $('d-taxable').addEventListener('change', updateTotals);
    $('d-taxrate').addEventListener('input', updateTotals);
    $('d-discount').addEventListener('input', updateTotals);
    $('d-customer').addEventListener('change', () => {
      const customer = customers.find((row) => String(row.id) === $('d-customer').value);
      if (!customer) return;
      if (customer.payment_terms && !$('d-terms').dataset.touched) $('d-terms').value = customer.payment_terms;
      if (customer.tax_exempt) {
        $('d-taxable').checked = false;
        if (!$('d-exempt').value.trim()) $('d-exempt').value = 'Exemption or resale certificate on file.';
      }
      updateTotals();
    });
    $('d-terms').addEventListener('input', () => {
      $('d-terms').dataset.touched = '1';
    });

    $('detail-save').addEventListener('click', async () => {
      try {
        const payload = invoicePayload();
        if (!payload.customer_id) return notify('Select a customer.');
        if (!payload.items.length) return notify('Add at least one line item.');
        const saved = isNew
          ? await window.api.invoices.create(payload)
          : await window.api.invoices.update(invoice.id, payload);
        state.creating = false;
        state.selectedId = saved.id;
        await refreshList();
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
  }
  if (!isNew && invoice.status === 'sent' && $('detail-paid')) {
    $('detail-paid').addEventListener('click', async () => {
      try {
        const saved = await window.api.invoices.update(invoice.id, { status: 'paid' });
        state.selectedId = saved.id;
        await refreshList({ keepSelection: true });
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
  }
  if (!isNew) {
    $('detail-pdf').addEventListener('click', async () => {
      try {
        await openInvoicePdfPreview(invoice.id);
      } catch (error) {
        await notify(error.message);
      }
    });
    $('detail-delete').addEventListener('click', async () => {
      if (!(await askConfirm('Delete this invoice?'))) return;
      await window.api.invoices.delete(invoice.id);
      state.selectedId = null;
      await refreshList();
      showEmptyDetail();
    });
  }
}

function renderExpenseDetail(expense) {
  const isNew = !expense;
  const expenseAccounts = state.accounts.filter((a) => a.account_type === 'expense' || a.account_type === 'cogs');
  $('detail-root').innerHTML = detailShell(
    isNew ? 'New expense' : `Expense · ${money.format(expense.amount)}`,
    `${isNew ? '' : '<button type="button" class="btn danger" id="detail-delete">Delete</button>'}
     <button type="button" class="btn primary" id="detail-save">Save</button>`,
    `<div class="field-grid">
      <label class="field">Amount<input id="d-amount" type="number" min="0" step="0.01" value="${expense?.amount ?? ''}" /></label>
      <label class="field">Date<input id="d-date" type="date" value="${escapeHtml(expense?.date || today())}" /></label>
      <label class="field">Account
        <select id="d-account">${expenseAccounts.map((a)=>`<option value="${a.id}" ${String(expense?.account_id)===String(a.id)?'selected':''}>${escapeHtml(a.code)} ${escapeHtml(a.name)}</option>`).join('')}</select>
      </label>
      <label class="field">Vendor
        <select id="d-vendor"><option value="">None</option>${state.vendors.map((v)=>`<option value="${v.id}" ${String(expense?.vendor_id)===String(v.id)?'selected':''}>${escapeHtml(v.name)}</option>`).join('')}</select>
      </label>
      <label class="field">Customer
        <select id="d-customer"><option value="">None</option>${state.customers.map((c)=>`<option value="${c.id}" ${String(expense?.customer_id)===String(c.id)?'selected':''}>${escapeHtml(c.name)}</option>`).join('')}</select>
      </label>
      <label class="field">Deal
        <select id="d-deal"><option value="">None</option>${(state.deals || []).map((d)=>`<option value="${d.id}" data-customer="${d.customer_id}" ${String(expense?.deal_id)===String(d.id)?'selected':''}>${escapeHtml(d.name)}</option>`).join('')}</select>
      </label>
      <label class="field">Category<input id="d-category" value="${escapeHtml(expense?.category || 'General')}" /></label>
      <label class="field full">Notes<textarea id="d-notes" rows="3">${escapeHtml(expense?.notes || '')}</textarea></label>
    </div>
    ${expense?.journal_entry_id ? `<p class="muted">Posted to ledger (journal #${expense.journal_entry_id}). Amount stays locked. Customer and deal links can still be saved.</p>` : '<p class="muted">Saving posts a balanced cash expense entry. Link a customer or deal when the cost belongs to that relationship.</p>'}`
  );
  const filterDeals = () => {
    const customerId = $('d-customer').value;
    $('d-deal').querySelectorAll('option').forEach((option) => {
      if (!option.value) return;
      const match = !customerId || option.dataset.customer === customerId || option.value === $('d-deal').value;
      option.hidden = !match;
    });
  };
  $('d-customer').addEventListener('change', filterDeals);
  filterDeals();
  $('detail-save').addEventListener('click', async () => {
    try {
      const payload = {
        amount: Number($('d-amount').value),
        date: $('d-date').value,
        account_id: Number($('d-account').value),
        vendor_id: Number($('d-vendor').value) || null,
        customer_id: Number($('d-customer').value) || null,
        deal_id: Number($('d-deal').value) || null,
        category: $('d-category').value.trim(),
        notes: $('d-notes').value.trim(),
      };
      const saved = isNew
        ? await window.api.expenses.create(payload)
        : await window.api.expenses.update(expense.id, payload);
      state.creating = false;
      state.selectedId = saved.id;
      await refreshList();
      await showSelectedDetail();
    } catch (error) {
      await notify(error.message);
    }
  });
  if (!isNew) {
    $('detail-delete').addEventListener('click', async () => {
      if (!(await askConfirm('Delete this expense?'))) return;
      await window.api.expenses.delete(expense.id);
      state.selectedId = null;
      await refreshList();
      showEmptyDetail();
    });
  }
}

function renderJournalDetail(entry) {
  const isNew = !entry;
  if (!isNew) {
    $('detail-root').innerHTML = detailShell(
      `Journal #${entry.id}`,
      '',
      `<p class="muted">${shownDate(entry.entry_date)} · ${escapeHtml(entry.source_type)} · ${escapeHtml(entry.memo || '')}</p>
       <table class="report-table"><thead><tr><th>Account</th><th>Description</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead>
       <tbody>${entry.lines.map((l)=>`<tr><td>${escapeHtml(l.account_code)} ${escapeHtml(l.account_name)}</td><td>${escapeHtml(l.description)}</td><td class="num">${money.format(l.debit)}</td><td class="num">${money.format(l.credit)}</td></tr>`).join('')}</tbody></table>`
    );
    return;
  }
  let lines = [
    { account_id: state.accounts[0]?.id, description: '', debit: 0, credit: 0 },
    { account_id: state.accounts[1]?.id || state.accounts[0]?.id, description: '', debit: 0, credit: 0 },
  ];
  $('detail-root').innerHTML = detailShell(
    'New journal entry',
    `<button type="button" class="btn primary" id="detail-save">Post</button>`,
    `<div class="field-grid">
      <label class="field">Date<input id="d-date" type="date" value="${today()}" /></label>
      <label class="field full">Memo<input id="d-memo" /></label>
    </div>
    <h3 class="section-title">Lines</h3>
    <div id="d-lines" class="line-items"></div>
    <button type="button" class="btn ghost" id="add-line">Add line</button>
    <p class="muted">Debits must equal credits.</p>`
  );
  const root = $('d-lines');
  function paint() {
    root.innerHTML = lines
      .map(
        (line, i) => `<div class="line-item" style="grid-template-columns:1.4fr 1fr 0.7fr 0.7fr auto">
        <select data-i="${i}" data-f="account_id">${state.accounts.map((a)=>`<option value="${a.id}" ${String(line.account_id)===String(a.id)?'selected':''}>${escapeHtml(a.code)} ${escapeHtml(a.name)}</option>`).join('')}</select>
        <input data-i="${i}" data-f="description" value="${escapeHtml(line.description || '')}" placeholder="Description" />
        <input data-i="${i}" data-f="debit" type="number" step="0.01" value="${line.debit || 0}" />
        <input data-i="${i}" data-f="credit" type="number" step="0.01" value="${line.credit || 0}" />
        <button type="button" class="btn ghost" data-remove="${i}">×</button></div>`
      )
      .join('');
  }
  function read() {
    return lines.map((_, i) => ({
      account_id: Number(root.querySelector(`[data-i="${i}"][data-f="account_id"]`).value),
      description: root.querySelector(`[data-i="${i}"][data-f="description"]`).value,
      debit: Number(root.querySelector(`[data-i="${i}"][data-f="debit"]`).value || 0),
      credit: Number(root.querySelector(`[data-i="${i}"][data-f="credit"]`).value || 0),
    }));
  }
  paint();
  $('add-line').addEventListener('click', () => {
    lines = read();
    lines.push({ account_id: state.accounts[0]?.id, description: '', debit: 0, credit: 0 });
    paint();
  });
  root.addEventListener('click', (e) => {
    if (e.target.dataset.remove == null) return;
    lines = read();
    lines.splice(Number(e.target.dataset.remove), 1);
    if (lines.length < 2) lines.push({ account_id: state.accounts[0]?.id, description: '', debit: 0, credit: 0 });
    paint();
  });
  $('detail-save').addEventListener('click', async () => {
    try {
      const saved = await window.api.journal.create({
        entry_date: $('d-date').value,
        memo: $('d-memo').value.trim(),
        lines: read(),
      });
      state.creating = false;
      state.selectedId = saved.id;
      await refreshList();
      await showSelectedDetail();
    } catch (error) {
      await notify(error.message);
    }
  });
}

async function renderReport(kind) {
  const year = state.year;
  if (kind === 'crm' && uiHooks.renderCrmReport) return uiHooks.renderCrmReport();
  let html = '';
  if (kind === 'pl') {
    const pl = await window.api.reports.pl(year);
    html = `<div class="stat-row"><div><div class="muted">Income</div><strong>${money.format(pl.totalIncome)}</strong></div>
      <div><div class="muted">COGS</div><strong>${money.format(pl.totalCogs)}</strong></div>
      <div><div class="muted">Net income</div><strong>${money.format(pl.netIncome)}</strong></div></div>
      <h3 class="section-title">Income</h3>${reportAccountTable(pl.income)}
      <h3 class="section-title">COGS</h3>${reportAccountTable(pl.cogs)}
      <h3 class="section-title">Expenses</h3>${reportAccountTable(pl.expenses)}`;
  } else if (kind === 'bs') {
    const bs = await window.api.reports.bs(`${year}-12-31`);
    html = `<p class="muted">As of ${escapeHtml(bs.asOf)} · Balanced: ${bs.balanced ? 'yes' : 'review'}</p>
      <div class="stat-row"><div><div class="muted">Assets</div><strong>${money.format(bs.totalAssets)}</strong></div>
      <div><div class="muted">Liabilities</div><strong>${money.format(bs.totalLiabilities)}</strong></div>
      <div><div class="muted">Equity</div><strong>${money.format(bs.totalEquity)}</strong></div></div>
      <h3 class="section-title">Assets</h3>${reportAccountTable(bs.assets)}
      <h3 class="section-title">Liabilities</h3>${reportAccountTable(bs.liabilities)}
      <h3 class="section-title">Equity</h3>${reportAccountTable(bs.equity)}
      <p class="muted">YTD net income included in equity: ${money.format(bs.retainedEarningsYtd)}</p>`;
  } else if (kind === 'tb') {
    const tb = await window.api.reports.tb(year);
    html = `<p class="muted">Debits ${money.format(tb.totalDebits)} · Credits ${money.format(tb.totalCredits)}</p>
      <table class="report-table"><thead><tr><th>Account</th><th class="num">Debits</th><th class="num">Credits</th></tr></thead>
      <tbody>${tb.rows.map((r)=>`<tr><td>${escapeHtml(r.code)} ${escapeHtml(r.name)}</td><td class="num">${money.format(r.debits)}</td><td class="num">${money.format(r.credits)}</td></tr>`).join('')}</tbody></table>`;
  } else {
    const cf = await window.api.reports.cf(year);
    html = `<div class="stat-row"><div><div class="muted">Net income</div><strong>${money.format(cf.netIncome)}</strong></div>
      <div><div class="muted">Cash account change</div><strong>${money.format(cf.cashChange)}</strong></div></div>
      <p class="muted">${escapeHtml(cf.note)}</p>`;
  }
  const company = state.company || (await loadCompanyProfile());
  const companyLine = company.needs_setup
    ? '<p class="muted">Company profile not set — add it under Company for invoice/report branding.</p>'
    : `<p class="muted">${escapeHtml(company.display_name)}${company.ein ? ` · EIN ${escapeHtml(company.ein)}` : ''}${company.texas_taxpayer_number ? ` · TX # ${escapeHtml(company.texas_taxpayer_number)}` : ''}</p>`;
  $('detail-root').innerHTML = detailShell(
    { pl: 'Profit & Loss', bs: 'Balance Sheet', tb: 'Trial Balance', cf: 'Cash summary', crm: 'CRM pipeline' }[kind],
    '',
    `${companyLine}${html}`
  );
}

function reportAccountTable(rows) {
  if (!rows?.length) return '<p class="muted">None</p>';
  return `<table class="report-table"><thead><tr><th>Account</th><th class="num">Amount</th></tr></thead>
    <tbody>${rows.map((r)=>`<tr><td>${escapeHtml(r.code)} ${escapeHtml(r.name)}</td><td class="num">${money.format(r.balance)}</td></tr>`).join('')}</tbody></table>`;
}

async function renderSalesTax() {
  const summary = await window.api.tax.salesSummary(state.year);
  $('detail-root').innerHTML = detailShell(
    `Sales tax · ${state.year}`,
    '',
    `${summary.nexusAlert ? `<div class="alert-banner warn">Nexus threshold alert ($${summary.nexusThreshold.toLocaleString()} Texas revenue).</div>` : ''}
     <div class="stat-row">
       <div><div class="muted">Taxable sales</div><strong>${money.format(summary.taxableSales)}</strong></div>
       <div><div class="muted">Tax collected</div><strong>${money.format(summary.taxCollected)}</strong></div>
       <div><div class="muted">Default rate</div><strong>${(summary.defaultRate * 100).toFixed(3)}%</strong></div>
     </div>
     <p class="muted">State rate ${(summary.stateRate * 100).toFixed(2)}%; combined max ${(summary.combinedMax * 100).toFixed(2)}%. ${escapeHtml(summary.notes)}</p>
     <p class="muted">${summary.invoiceCount} taxable posted invoices this year.</p>`
  );
}

function franchiseResultHtml(franchise) {
  if (!franchise) return '';
  const longForm = franchise.longForm || {};
  return `<p><strong>${escapeHtml(franchise.status || '')}</strong></p>
    <p class="muted">${escapeHtml(franchise.notes || '')}</p>
    <div class="stat-row">
      <div><div class="muted">70% of revenue</div><strong>${money.format(longForm.seventyPercent || 0)}</strong></div>
      <div><div class="muted">Revenue minus COGS</div><strong>${money.format(longForm.revenueMinusCogs || 0)}</strong></div>
      <div><div class="muted">Revenue minus compensation</div><strong>${money.format(longForm.revenueMinusCompensation || 0)}</strong></div>
    </div>
    <div class="stat-row">
      <div><div class="muted">Taxable margin</div><strong>${money.format(longForm.taxableMargin || 0)}</strong></div>
      <div><div class="muted">Standard method</div><strong>${money.format(longForm.taxAtStandard || 0)}</strong></div>
      <div><div class="muted">Retail / wholesale</div><strong>${money.format(longForm.taxAtRetail || 0)}</strong></div>
      <div><div class="muted">EZ method</div><strong>${franchise.ez && franchise.ez.tax == null ? 'n/a' : money.format(franchise.ez?.tax || 0)}</strong></div>
      <div><div class="muted">No-tax-due threshold</div><strong>${franchise.underThreshold ? 'Under' : 'At or above'}</strong></div>
    </div>`;
}

function estimatedReminderHtml(tax) {
  const upcoming = (tax.calendar || []).filter((item) => String(item.item_key || '').startsWith('est_') && item.status !== 'done');
  if (!upcoming.length) return '<p class="muted">Estimated-tax reminders appear for disregarded and partnership LLCs.</p>';
  const next = upcoming[0];
  return `<p class="muted">Next estimated-tax reminder: ${escapeHtml(next.title)} due ${shownDate(next.due_date)}. ${escapeHtml(next.notes || '')}</p>`;
}

async function renderComplianceOverview() {
  const tax = state.tax || (await window.api.tax.get(state.year));
  state.tax = tax;
  const p = tax.profile;
  $('detail-root').innerHTML = detailShell(
    `Compliance · ${tax.books.year}`,
    `<button type="button" class="btn primary" id="tax-save">Save entity</button>`,
    `<p class="tax-disclaimer">${escapeHtml(tax.disclaimer)}</p>
     <p class="muted">Business name, address, EIN, and Texas taxpayer # live under the <strong>Company</strong> tab. Entity tax flags below still drive the calculators and calendar.</p>
     <div class="field-grid">
       <label class="field">Tax year<input id="t-year" type="number" value="${tax.books.year}" /></label>
       <label class="field full">Entity type<select id="t-type">${ENTITY_OPTIONS.map(([v,l])=>`<option value="${v}" ${p.entity_type===v?'selected':''}>${l}</option>`).join('')}</select></label>
       <label class="field">Default sales tax rate<input id="t-rate" type="number" step="0.0001" min="0" max="0.0825" value="${p.default_sales_tax_rate}" /></label>
       <label class="field checkbox-field"><input id="t-emp" type="checkbox" ${p.has_employees?'checked':''}/> Has employees</label>
       <label class="field checkbox-field"><input id="t-taxable" type="checkbox" ${p.sells_taxable_items?'checked':''}/> Sells taxable items/services</label>
       <label class="field full">Notes<textarea id="t-notes" rows="2">${escapeHtml(p.notes || '')}</textarea></label>
     </div>
     <p class="muted">Tax mapping target: ${escapeHtml(p.entity_type_meta?.taxMapping || '')}. Owner vs employee: ${escapeHtml(p.entity_type_meta?.ownerVsEmployee || '')}.</p>
     <h3 class="section-title">Books snapshot</h3>
     <div class="stat-row">
       <div><div class="muted">Revenue</div><strong>${money.format(tax.books.revenue)}</strong></div>
       <div><div class="muted">COGS + expenses</div><strong>${money.format(tax.books.cogs + tax.books.expenses)}</strong></div>
       <div><div class="muted">Net</div><strong>${money.format(tax.books.netProfit)}</strong></div>
     </div>
     <h3 class="section-title">Texas franchise calculator</h3>
     <p class="muted">Records tied to this DB stay in the company file on this computer. These figures are a helper, not a filed return.</p>
     <div class="field-grid">
       <label class="field">Revenue<input id="fr-rev" type="number" step="0.01" value="${tax.books.revenue}" /></label>
       <label class="field">COGS<input id="fr-cogs" type="number" step="0.01" value="${tax.books.cogs}" /></label>
       <label class="field">Compensation<input id="fr-comp" type="number" step="0.01" value="0" /></label>
     </div>
     <button type="button" class="btn ghost" id="fr-calc">Recalculate</button>
     <div id="franchise-result">${franchiseResultHtml(tax.franchise)}</div>
     <h3 class="section-title">Self-employment, estimated tax, and QBI</h3>
     ${tax.selfEmployment.applicable
       ? `<div class="stat-row"><div><div class="muted">SE estimate</div><strong>${money.format(tax.selfEmployment.total)}</strong></div>
          <div><div class="muted">½ deductible</div><strong>${money.format(tax.selfEmployment.halfDeduction)}</strong></div>
          <div><div class="muted">QBI upper bound</div><strong>${money.format(tax.qbi.maxIllustration || 0)}</strong></div></div>
          <p class="muted">${escapeHtml(tax.selfEmployment.notes)}</p>
          ${estimatedReminderHtml(tax)}`
       : `<p class="muted">${escapeHtml(tax.selfEmployment.notes)}</p>${estimatedReminderHtml(tax)}`}
     <h3 class="section-title">1099 watch (≥ $600)</h3>
     ${(tax.form1099 || [])
       .filter((v) => v.over1099Threshold)
       .map((v) => `<div class="record-card"><strong>${escapeHtml(v.name)}</strong><div class="meta">${money.format(v.paid)} paid · ${v.tin_on_file ? 'TIN on file' : 'Need W-9'}</div></div>`)
       .join('') || '<p class="muted">No vendors over the $600 threshold yet.</p>'}`
  );
  $('fr-calc').addEventListener('click', async () => {
    try {
      const preview = await window.api.tax.preview({
        revenue: Number($('fr-rev').value || 0),
        cogs: Number($('fr-cogs').value || 0),
        compensation: Number($('fr-comp').value || 0),
      });
      $('franchise-result').innerHTML = franchiseResultHtml(preview);
    } catch (error) {
      await notify(error.message);
    }
  });
  $('tax-save').addEventListener('click', async () => {
    try {
      state.year = Number($('t-year').value) || state.year;
      state.tax = await window.api.tax.updateProfile({
        entity_type: $('t-type').value,
        tax_year: state.year,
        default_sales_tax_rate: Number($('t-rate').value),
        has_employees: $('t-emp').checked,
        sells_taxable_items: $('t-taxable').checked,
        notes: $('t-notes').value,
      });
      state.compliance = state.tax.calendar || [];
      await loadCompanyProfile();
      renderList();
      await renderComplianceOverview();
      await notify('Entity profile saved. Compliance calendar refreshed.');
    } catch (error) {
      await notify(error.message);
    }
  });
}

function renderComplianceItem(item) {
  $('detail-root').innerHTML = detailShell(
    escapeHtml(item.title),
    `<button type="button" class="btn ghost" id="c-open">Open</button>
     <button type="button" class="btn ghost" id="c-na">N/A</button>
     <button type="button" class="btn primary" id="c-done">Mark done</button>`,
    `<div class="field-grid">
      <div class="field"><span class="muted">Authority</span><strong>${escapeHtml(item.authority)}</strong></div>
      <div class="field"><span class="muted">Due</span><strong>${shownDate(item.due_date)}</strong></div>
      <div class="field"><span class="muted">Status</span><strong class="pill ${escapeHtml(item.status)}">${escapeHtml(item.status)}</strong></div>
      <div class="field full"><span class="muted">Notes</span><p>${escapeHtml(item.notes || '')}</p></div>
    </div>
    <p class="tax-disclaimer">Reminder/checklist only — confirm current filing instructions before submitting.</p>`
  );
  const setStatus = async (status) => {
    await window.api.tax.updateCompliance(item.id, status);
    state.tax = await window.api.tax.get(state.year);
    state.compliance = state.tax.calendar || [];
    state.selectedId = item.id;
    renderList();
    const updated = state.compliance.find((c) => String(c.id) === String(item.id));
    if (updated) renderComplianceItem(updated);
  };
  $('c-open').addEventListener('click', () => setStatus('open'));
  $('c-na').addEventListener('click', () => setStatus('na'));
  $('c-done').addEventListener('click', () => setStatus('done'));
}

function formatBackupTime(value) {
  if (!value) return 'Not backed up yet';
  const date = new Date(`${String(value).replace(' ', 'T')}Z`);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(date)} ET`;
}

function azureSettingsCard(backup) {
  const signIn = (backup && backup.azure_sign_in) || {};
  const pending = signIn.phase === 'pending';
  const device = pending
    ? `<div class="alert-banner" id="azure-device">
        <div>Enter this code at ${escapeHtml(signIn.verificationUri || 'https://microsoft.com/devicelogin')}</div>
        <strong class="azure-code">${escapeHtml(signIn.userCode || '')}</strong>
        <div class="muted">${escapeHtml(signIn.message || '')}</div>
      </div>`
    : '';
  const problem = !pending && signIn.error ? `<div class="alert-banner bad">${escapeHtml(signIn.error)}</div>` : '';
  const who = backup && backup.azure_signed_in
    ? `Signed in${backup.azure_account ? ` as ${escapeHtml(backup.azure_account)}` : ''}.`
    : 'Not signed in.';
  let blob = 'Azure Blob upload is off.';
  if (backup && backup.azure_backup_enabled) {
    if (backup.azure_last_error) blob = `Azure Blob backup failed — ${escapeHtml(backup.azure_last_error)}`;
    else if (backup.azure_last_success_at) blob = `Azure Blob backup on — last success ${escapeHtml(formatBackupTime(backup.azure_last_success_at))}`;
    else blob = 'Azure Blob backup on — not run yet.';
  }
  return `<div class="record-card azure-card">
    <strong>Azure</strong>
    <p class="muted">Sign in with a device code. Tokens stay on this computer, outside the books file. Leave tenant, application ID, storage account, and container empty until you have them. Versa does not ship with Azure credentials. The app registration is a public client (device code, Azure Storage, and Azure SQL) and has no client secret. Backup Now still writes the local SQLite copy first.</p>
    ${device}
    ${problem}
    <div class="field-grid">
      <label class="field">Tenant ID<input id="azure-tenant" value="${escapeHtml((backup && backup.azure_tenant) || '')}" placeholder="Directory (tenant) ID" autocomplete="off" /></label>
      <label class="field">Application (client) ID<input id="azure-client" value="${escapeHtml((backup && backup.azure_client_id) || '')}" placeholder="Public client application ID" autocomplete="off" /></label>
      <label class="field">Storage account<input id="azure-account" value="${escapeHtml((backup && backup.azure_storage_account) || '')}" placeholder="Storage account name" autocomplete="off" /></label>
      <label class="field">Blob container<input id="azure-container" value="${escapeHtml((backup && backup.azure_container) || '')}" placeholder="Container name" autocomplete="off" /></label>
      <label class="field checkbox-field full"><input id="azure-backup-on" type="checkbox" ${backup && backup.azure_backup_enabled ? 'checked' : ''}/> Upload the SQLite books to Azure Blob on Backup Now</label>
    </div>
    <div class="meta">${who}</div>
    <div class="meta">${blob}</div>
    <div class="detail-actions">
      <button type="button" class="btn ghost" id="azure-save">Save Azure settings</button>
      ${pending ? '<button type="button" class="btn ghost" id="azure-cancel">Cancel sign-in</button>' : '<button type="button" class="btn ghost" id="azure-sign-in">Sign in</button>'}
      ${backup && backup.azure_signed_in ? '<button type="button" class="btn ghost" id="azure-sign-out">Sign out</button>' : ''}
    </div>
  </div>`;
}

function ensureAzurePoll() {
  if (azurePoll) return;
  azurePoll = setInterval(async () => {
    try {
      const status = await window.api.settings.backupState();
      const phase = status && status.azure_sign_in && status.azure_sign_in.phase;
      if (phase === 'pending') return;
      clearInterval(azurePoll);
      azurePoll = null;
      if (state.tab === 'settings') await renderSettings();
    } catch (_) {}
  }, 2000);
}

function azureFormPayload() {
  return {
    tenant: $('azure-tenant').value.trim(),
    clientId: $('azure-client').value.trim(),
    storageAccount: $('azure-account').value.trim(),
    container: $('azure-container').value.trim(),
    backupEnabled: $('azure-backup-on').checked,
  };
}

async function renderSettings() {
  const links = await window.api.settings.list();
  const booksPath = await window.api.dbPath();
  const backup = await window.api.settings.backupState();
  const rows = links.length
    ? links
        .map(
          (link) => `<div class="record-card activity-card">
            <div>
              <strong>${escapeHtml(link.name)}</strong>
              <div class="settings-path">${escapeHtml(link.path)}</div>
              ${linkedConnectionLine(link)}
              ${azureLinkStatus(link)}
              <div class="meta">Last backup ${escapeHtml(formatBackupTime(link.last_backup_at))}</div>
            </div>
            <div class="detail-actions">
              ${isAzureSqlUrl(link.db_url) ? `<button type="button" class="btn ghost" data-connect-link="${link.id}">Test connection</button>` : ''}
              <button type="button" class="btn ghost" data-backup-link="${link.id}">Back up</button>
              <button type="button" class="btn danger" data-remove-link="${link.id}">Remove</button>
            </div>
          </div>`
        )
        .join('')
    : '<p class="muted">No external databases linked yet.</p>';
  const prefs = loadAppPrefs();
  const pane = settingsPaneId();
  state.settingsPane = pane;
  const paneLabel = SETTINGS_PANES.find(([id]) => id === pane)[1];
  let appVersion = '';
  if ((pane === 'updates' || pane === 'version') && window.api.updates) {
    try {
      appVersion = await window.api.updates.version();
    } catch (_) {
      appVersion = '';
    }
  }
  const themeButton = (id, label) =>
    `<button type="button" class="theme-choice ${prefs.theme === id ? 'active' : ''}" data-theme-choice="${id}" aria-pressed="${prefs.theme === id ? 'true' : 'false'}">${label}</button>`;
  const swatches = PRIMARY_COLORS.map(
    (color) =>
      `<button type="button" class="color-swatch ${prefs.accent === color.id ? 'active' : ''}" data-accent-choice="${color.id}" style="--swatch:${color.accent}" aria-label="${escapeHtml(color.label)}" title="${escapeHtml(color.label)}" aria-pressed="${prefs.accent === color.id ? 'true' : 'false'}"></button>`
  ).join('');
  const visualsBody = `<section class="settings-group" aria-labelledby="settings-visuals-heading">
       <h3 id="settings-visuals-heading" class="section-title">Appearance</h3>
       <div class="settings-block">
         <div class="field">Color mode</div>
         <div class="theme-toggle" role="group" aria-label="Color mode">
           ${themeButton('light', 'Light mode')}
           ${themeButton('dark', 'Dark mode')}
         </div>
         <div class="field">Primary color</div>
         <div class="color-swatches" role="group" aria-label="Primary color">${swatches}</div>
       </div>
     </section>`;
  const datesBody = `<section class="settings-group" aria-labelledby="settings-dates-heading">
       <h3 id="settings-dates-heading" class="section-title">Dates and amounts</h3>
       <div class="settings-block">
         <div class="field-grid">
           <label class="field">Date format
             <select id="pref-date">
               <option value="iso" ${prefs.dateFormat === 'iso' ? 'selected' : ''}>Year-month-day</option>
               <option value="mdy" ${prefs.dateFormat === 'mdy' ? 'selected' : ''}>Month/day/year</option>
               <option value="dmy" ${prefs.dateFormat === 'dmy' ? 'selected' : ''}>Day/month/year</option>
             </select>
           </label>
           <label class="field">Negative amounts
             <select id="pref-negative">
               <option value="minus" ${prefs.negativeStyle === 'minus' ? 'selected' : ''}>Minus sign (-$10.00)</option>
               <option value="accounting" ${prefs.negativeStyle === 'accounting' ? 'selected' : ''}>Parentheses ($10.00)</option>
             </select>
           </label>
         </div>
         <p class="muted">Lists, the dashboard, and journal lines use this date format. Date fields you type in stay year-month-day.</p>
       </div>
     </section>`;
  const safetyBody = `<section class="settings-group" aria-labelledby="settings-safety-heading">
       <h3 id="settings-safety-heading" class="section-title">Safety and startup</h3>
       <div class="settings-block">
         <div class="field-grid">
           <label class="field checkbox-field full"><input id="pref-confirm-delete" type="checkbox" ${prefs.confirmDelete ? 'checked' : ''}/> Ask before deleting a record</label>
           <label class="field">Backup reminder
             <select id="pref-backup-reminder">
               <option value="0" ${prefs.backupReminderDays === 0 ? 'selected' : ''}>Off</option>
               <option value="1" ${prefs.backupReminderDays === 1 ? 'selected' : ''}>Every day</option>
               <option value="7" ${prefs.backupReminderDays === 7 ? 'selected' : ''}>Every 7 days</option>
               <option value="14" ${prefs.backupReminderDays === 14 ? 'selected' : ''}>Every 14 days</option>
               <option value="30" ${prefs.backupReminderDays === 30 ? 'selected' : ''}>Every 30 days</option>
             </select>
           </label>
           <label class="field">Open Versa to
             <select id="pref-startup">
               <option value="dashboard" ${prefs.startup === 'dashboard' ? 'selected' : ''}>Dashboard</option>
               <option value="last" ${prefs.startup === 'last' ? 'selected' : ''}>The last screen I used</option>
             </select>
           </label>
         </div>
         <p class="muted">Restore, backup, and removing a database link still ask. The reminder appears on the dashboard.</p>
       </div>
     </section>`;
  const updatesBody = `<section class="settings-group" aria-labelledby="settings-updates-heading">
       <h3 id="settings-updates-heading" class="section-title">GitHub releases</h3>
       <div class="settings-block">
         <p class="muted">This portable checks GitHub Releases and replaces itself when a newer portable is published. Check for updates runs that check.</p>
         <div class="record-card">
           <div class="muted">Current version</div>
           <strong>${escapeHtml(appVersion || 'Unknown')}</strong>
         </div>
         <div class="detail-actions">
           <button type="button" class="btn primary" id="settings-check-updates">Check for updates</button>
         </div>
       </div>
     </section>`;
  const versionBody = `<section class="settings-group" aria-labelledby="settings-version-heading">
       <h3 id="settings-version-heading" class="section-title">This copy</h3>
       <div class="settings-block">
         <div class="record-card">
           <div class="muted">Running version</div>
           <strong id="settings-running-version">${escapeHtml(appVersion || 'Unknown')}</strong>
         </div>
       </div>
     </section>`;
  const databaseBody = `<section class="settings-group" aria-labelledby="settings-db-heading">
       <h3 id="settings-db-heading" class="section-title">Database</h3>
       <div class="settings-block">
         <strong>Local database</strong>
         <p class="muted">The open books stay in the SQLite file on this computer. Backup Now writes a timestamped copy after saving every pending change. Close other copies of Versa before you restore.</p>
         <div class="record-card">
           <div class="muted">Local books</div><strong class="settings-path">${escapeHtml(booksPath)}</strong>
           <div class="meta">Last backup ${escapeHtml(backup.last_local_backup_at ? formatBackupTime(backup.last_local_backup_at) : 'never')}${backup.backup_target_label ? ` · ${escapeHtml(backup.backup_target_label)}` : ''}${backup.last_local_backup_path ? ` · ${escapeHtml(backup.last_local_backup_path)}` : ''}</div>
           <div class="meta">${escapeHtml(backup.status_label || 'Local only')}</div>
         </div>
         <div class="detail-actions">
           <button type="button" class="btn primary" id="settings-backup-now">Backup Now</button>
           <button type="button" class="btn ghost" id="settings-restore">Restore from backup</button>
           <button type="button" class="btn ghost" id="settings-new">New backup file</button>
         </div>
       </div>
       <div class="settings-block">
         <strong>Remote database</strong>
         <p class="muted">Link a database on another computer or Azure SQL. Editing stays in the local file. Test connection checks Azure SQL. Back up copies the local books onto the linked file.</p>
         <div class="detail-actions">
           <button type="button" class="btn ghost" id="settings-link">Link database</button>
           <button type="button" class="btn ghost" id="settings-backup-all">Back up linked</button>
         </div>
         ${pendingDatabaseLink ? linkDatabaseForm(pendingDatabaseLink) : ''}
         <div class="line-items" id="settings-links">${rows}</div>
         <details class="more-details">
           <summary>Remote backup copy</summary>
           <p class="muted">Optional. A failed remote copy never blocks Backup Now. The access token stays in the OS keychain, not in the books file.</p>
           <div class="field-grid">
             <label class="field checkbox-field"><input id="remote-on" type="checkbox" ${backup.remote_enabled ? 'checked' : ''}/> Enable remote backup</label>
             <label class="field">Kind<select id="remote-kind"><option value="folder" ${backup.remote_kind === 'folder' ? 'selected' : ''}>Folder or network share</option><option value="https" ${backup.remote_kind === 'https' ? 'selected' : ''}>HTTPS address</option></select></label>
             <label class="field full">Destination<input id="remote-target" value="${escapeHtml(backup.remote_target || '')}" placeholder="Folder path or https://..." /></label>
             <label class="field full">Access token<input id="remote-token" type="password" placeholder="${backup.has_token ? 'Saved — leave blank to keep' : 'Optional bearer token'}" /></label>
           </div>
           <button type="button" class="btn ghost" id="remote-save">Save remote backup</button>
         </details>
       </div>
       <div class="settings-block">
         <strong>Personal backup address</strong>
         <p class="muted">Backup Now can PUT a timestamped copy of the saved SQLite file to this address. Use HTTPS, or plain HTTP only when the backup box is on this computer. The token stays on this computer, outside the books file. Restore can pull the newest snapshot from the same address.</p>
         <div class="field-grid">
           <label class="field full">HTTPS URL<input id="personal-url" value="${escapeHtml(backup.personal_url || '')}" placeholder="https://backup.example or http://127.0.0.1:8787" autocomplete="off" /></label>
           <label class="field full">Access token<input id="personal-token" type="password" placeholder="${backup.has_personal_token ? 'Saved — leave blank to keep' : 'Optional bearer token'}" /></label>
           <label class="field checkbox-field full"><input id="personal-on" type="checkbox" ${backup.personal_enabled ? 'checked' : ''}/> Upload the SQLite books to this address on Backup Now</label>
         </div>
         <div class="meta">${backup.personal_last_error ? `Personal backup failed — ${escapeHtml(backup.personal_last_error)}` : backup.personal_last_success_at ? `Last personal backup ${escapeHtml(formatBackupTime(backup.personal_last_success_at))}` : 'Personal backup has not run yet.'}</div>
         <button type="button" class="btn ghost" id="personal-save">Save personal backup</button>
       </div>
       <div class="settings-block">
         <strong>Azure</strong>
         ${azureSettingsCard(backup)}
       </div>
     </section>
     <section class="settings-group" aria-labelledby="settings-export-heading">
       <h3 id="settings-export-heading" class="section-title">Data export</h3>
       <div class="settings-block">
         <strong>Excel</strong>
         <p class="muted">One workbook of the open books: company, accounts, customers, invoices, expenses, journal, profit and loss, trial balance, balance sheet, compliance, 1099 watch, products, deals, quotes, time, team, and the audit log.</p>
         <button type="button" class="btn ghost" id="settings-export-excel">Export Excel</button>
       </div>
       <div class="settings-block">
         <strong>SQLite</strong>
         <p class="muted">A timestamped copy of the open books file, saved beside the local database. Remote backup and Azure Blob upload still run when they are turned on. This is the same copy as Backup Now.</p>
         <button type="button" class="btn ghost" id="settings-export-sqlite">Export SQLite</button>
       </div>
       <div class="settings-block">
         <strong>PDFs</strong>
         <p class="muted">Invoice PDF is on each invoice. A contract summary PDF is saved from that contract. Those files are separate from the Excel workbook.</p>
       </div>
     </section>`;
  const paneBody = {
    visuals: visualsBody,
    database: databaseBody,
    updates: updatesBody,
    dates: datesBody,
    safety: safetyBody,
    version: versionBody,
  }[pane];
  $('detail-root').innerHTML = detailShell(
    paneLabel,
    '',
    `<p class="muted">Preferences for this computer. Legal name, address, EIN, and logo stay on the Company tab.</p>
     ${paneBody}`,
    'wide settings-page'
  );

  function wireAppPreferenceControls() {
    document.querySelectorAll('[data-theme-choice]').forEach((button) => {
      button.addEventListener('click', async () => {
        saveAppPrefs({ theme: button.dataset.themeChoice });
        await renderSettings();
      });
    });
    document.querySelectorAll('[data-accent-choice]').forEach((button) => {
      button.addEventListener('click', async () => {
        saveAppPrefs({ accent: button.dataset.accentChoice });
        await renderSettings();
      });
    });
    const datePref = $('pref-date');
    if (datePref) datePref.addEventListener('change', async () => {
      saveAppPrefs({ dateFormat: datePref.value });
      renderList();
      await renderSettings();
    });
    const negativePref = $('pref-negative');
    if (negativePref) negativePref.addEventListener('change', async () => {
      saveAppPrefs({ negativeStyle: negativePref.value });
      renderList();
      await renderSettings();
    });
    const confirmPref = $('pref-confirm-delete');
    if (confirmPref) confirmPref.addEventListener('change', () => {
      saveAppPrefs({ confirmDelete: confirmPref.checked });
    });
    const reminderPref = $('pref-backup-reminder');
    if (reminderPref) reminderPref.addEventListener('change', () => {
      saveAppPrefs({ backupReminderDays: Number(reminderPref.value) });
    });
    const startupPref = $('pref-startup');
    if (startupPref) startupPref.addEventListener('change', () => {
      saveAppPrefs({ startup: startupPref.value });
    });
  }
  wireAppPreferenceControls();
  const checkUpdates = $('settings-check-updates');
  if (checkUpdates) {
    checkUpdates.addEventListener('click', async () => {
      checkUpdates.disabled = true;
      try {
        await showUpdateResult(await window.api.updates.check());
      } catch (error) {
        await notify(error.message);
      } finally {
        checkUpdates.disabled = false;
      }
    });
  }
  const bind = (id, type, listener) => {
    const node = $(id);
    if (node) node.addEventListener(type, listener);
  };

  async function linkChosen(chosen) {
    if (!chosen || chosen.canceled || !chosen.path) return;
    const base = chosen.path.split(/[/\\]/).pop() || 'Backup';
    const suggested = base.replace(/\.(sqlite3?|db)$/i, '') || 'Backup';
    const draft = pendingDatabaseLink || {};
    pendingDatabaseLink = {
      path: chosen.path,
      name: String(draft.name || '').trim() ? draft.name : suggested,
      url: draft.url || '',
      port: draft.port || '',
      connector: draft.connector || '',
    };
    state.settingsPane = 'database';
    await renderSettings();
    const urlField = $('link-url');
    if (urlField) urlField.focus();
  }

  bind('settings-link', 'click', async () => {
    try {
      stashLinkDraft();
      await linkChosen(await window.api.settings.pick());
    } catch (error) {
      await notify(error.message);
    }
  });
  bind('settings-new', 'click', async () => {
    try {
      stashLinkDraft();
      await linkChosen(await window.api.settings.pickNew());
    } catch (error) {
      await notify(error.message);
    }
  });
  if ($('link-db-form')) {
    $('link-cancel').addEventListener('click', async () => {
      pendingDatabaseLink = null;
      await renderSettings();
    });
    $('link-db-form').addEventListener('submit', async (event) => {
      event.preventDefault();
      const draft = pendingDatabaseLink;
      if (!draft?.path) return;
      const name = $('link-name').value.trim();
      const url = $('link-url').value.trim();
      const port = $('link-port').value.trim();
      const connector = $('link-connector').value.trim();
      pendingDatabaseLink = { ...draft, name, url, port, connector };
      if (!name) {
        await notify('Name this linked database');
        $('link-name').focus();
        return;
      }
      if (!url) {
        await notify('Enter a database URL');
        $('link-url').focus();
        return;
      }
      if (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
        await notify('Enter a port from 1 to 65535');
        $('link-port').focus();
        return;
      }
      if (!connector) {
        await notify('Enter a connector');
        $('link-connector').focus();
        return;
      }
      try {
        await window.api.settings.link({ name, path: draft.path, url, port: Number(port), connector });
        pendingDatabaseLink = null;
        await renderSettings();
      } catch (error) {
        await notify(error.message);
      }
    });
  }
  async function runBackupNow() {
    try {
      const result = await window.api.settings.backupNow();
      if (result.canceled) return;
      const remoteNote = result.remote && result.remote.ok === false ? `\nRemote backup failed — ${result.remote.error}` : '';
      const azureNote = result.azure && result.azure.ok === false
        ? `\nAzure backup failed — ${result.azure.error}`
        : result.azure && result.azure.ok
          ? `\nAzure Blob: ${result.azure.account}/${result.azure.container}/${result.azure.blob}`
          : '';
      const personalNote = result.personal && result.personal.ok === false
        ? `\nPersonal backup failed — ${result.personal.error}`
        : result.personal && result.personal.ok
          ? `\nPersonal backup: ${result.personal.fileName || result.personal.url}`
          : '';
      const targetNote = result.backup_target === 'both'
        ? '\nTarget: Azure and personal'
        : result.backup_target === 'azure'
          ? '\nTarget: Azure'
          : result.backup_target === 'personal'
            ? '\nTarget: personal'
            : '\nTarget: local';
      await notify(`Backup saved to:\n${result.path}${targetNote}${remoteNote}${azureNote}${personalNote}`);
      await renderSettings();
    } catch (error) {
      await notify(error.message);
    }
  }
  bind('settings-backup-now', 'click', runBackupNow);
  bind('settings-export-sqlite', 'click', runBackupNow);
  bind('settings-export-excel', 'click', () => exportExcelWorkbook());
  bind('settings-restore', 'click', async () => {
    const ok = await askConfirm(
      'Restore replaces the open books with the snapshot you choose. Versa saves a safety copy beside the current file first. Close every other copy of Versa before continuing. Do not open the books file over a network share.'
    );
    if (!ok) return;
    const source = await askChoice('Restore the local books from', [
      { id: 'file', label: 'A backup file on this computer' },
      { id: 'azure', label: 'Azure' },
      { id: 'personal', label: 'Personal backup address' },
    ]);
    if (!source) return;
    try {
      let restored;
      if (source === 'file') {
        const chosen = await window.api.settings.pickRestore();
        if (!chosen || chosen.canceled || !chosen.path) return;
        restored = await window.api.settings.restore(chosen.path);
      } else {
        restored = await window.api.settings.restoreRemote(source);
      }
      await notify(`Books restored. Safety copy:\n${restored.safety}`);
      window.location.reload();
    } catch (error) {
      await notify(error.message);
    }
  });
  bind('personal-save', 'click', async () => {
    try {
      await window.api.settings.personalSave({
        url: $('personal-url').value.trim(),
        enabled: $('personal-on').checked,
        token: $('personal-token').value,
      });
      await notify($('personal-on').checked ? 'Personal backup saved.' : 'Personal backup turned off. Local backup is unchanged.');
      await renderSettings();
    } catch (error) {
      await notify(error.message);
    }
  });
  bind('azure-save', 'click', async () => {
    try {
      await window.api.settings.azureSave(azureFormPayload());
      await notify('Azure settings saved.');
      await renderSettings();
    } catch (error) {
      await notify(error.message);
    }
  });
  if ($('azure-sign-in')) {
    $('azure-sign-in').addEventListener('click', async () => {
      try {
        await window.api.settings.azureSave(azureFormPayload());
        await window.api.azure.startSignIn();
        await renderSettings();
        ensureAzurePoll();
      } catch (error) {
        await notify(error.message);
      }
    });
  }
  if ($('azure-cancel')) {
    $('azure-cancel').addEventListener('click', async () => {
      try {
        await window.api.azure.cancelSignIn();
        await renderSettings();
      } catch (error) {
        await notify(error.message);
      }
    });
  }
  if ($('azure-sign-out')) {
    $('azure-sign-out').addEventListener('click', async () => {
      try {
        await window.api.azure.signOut();
        await notify('Signed out of Azure on this computer. The local books are unchanged.');
        await renderSettings();
      } catch (error) {
        await notify(error.message);
      }
    });
  }
  bind('remote-save', 'click', async () => {
    try {
      await window.api.settings.remoteSave({
        enabled: $('remote-on').checked,
        kind: $('remote-kind').value,
        target: $('remote-target').value.trim(),
        token: $('remote-token').value,
      });
      await notify($('remote-on').checked ? 'Remote backup saved.' : 'Remote backup turned off. Local backup is unchanged.');
      await renderSettings();
    } catch (error) {
      await notify(error.message);
    }
  });
  bind('settings-backup-all', 'click', async () => {
    stashLinkDraft();
    if (!links.length) {
      await notify('Link a database before backing up.');
      return;
    }
    const ok = await askConfirm(
      `Back up the local books to ${links.length} linked database${links.length === 1 ? '' : 's'}? This replaces those files.`
    );
    if (!ok) return;
    try {
      await window.api.settings.backupAll();
      await notify('Books backed up to every linked database.');
      await renderSettings();
    } catch (error) {
      await notify(error.message);
      await renderSettings();
    }
  });
  bind('settings-links', 'click', async (event) => {
    stashLinkDraft();
    const backupId = event.target.dataset.backupLink;
    const removeId = event.target.dataset.removeLink;
    const connectId = event.target.dataset.connectLink;
    if (!backupId && !removeId && !connectId) return;
    const link = links.find((item) => String(item.id) === String(backupId || removeId || connectId));
    if (!link) return;
    try {
      if (connectId) {
        await window.api.settings.connect(link.id);
        await notify(`Connected to Azure SQL at ${link.db_url}. The open books stay in the local file.`);
      } else if (backupId) {
        const ok = await askConfirm(`Back up the local books to ${link.name}? This replaces the file at ${link.path}.`);
        if (!ok) return;
        await window.api.settings.backup(link.id);
        await notify(`Books backed up to ${link.name}.`);
      } else {
        const ok = await askConfirm(`Remove the link to ${link.name}? The file itself stays where it is.`);
        if (!ok) return;
        await window.api.settings.unlink(link.id);
      }
      await renderSettings();
    } catch (error) {
      await notify(error.message);
      if (state.tab === 'settings') await renderSettings();
    }
  });
  if (backup.azure_sign_in && backup.azure_sign_in.phase === 'pending') ensureAzurePoll();
}

function showEmptyDetail() {
  $('detail-root').innerHTML = `<div class="detail-empty"><h2>Select a record</h2><p>Choose an item on the left, or click New.</p></div>`;
}

async function showSelectedDetail() {
  syncListPane();
  if (!(state.tab === 'customers' && state.creating)) pendingNewCustomer = null;
  if (uiHooks.showDetail && (await uiHooks.showDetail())) return;
  if (state.tab === 'settings') return renderSettings();
  if (state.tab === 'dashboard') return renderDashboard();
  if (state.tab === 'company') return renderCompanyProfile();
  if (state.tab === 'salestax') return renderSalesTax();
  if (state.tab === 'reports') {
    if (!state.selectedId) state.selectedId = 'pl';
    return renderReport(state.selectedId);
  }
  if (state.tab === 'compliance') {
    if (!state.selectedId || state.selectedId === 'overview') return renderComplianceOverview();
    const item = state.compliance.find((c) => String(c.id) === String(state.selectedId));
    if (!item) return renderComplianceOverview();
    return renderComplianceItem(item);
  }
  if (state.creating) {
    if (state.tab === 'accounts') return renderAccountDetail(null);
    if (state.tab === 'customers') {
      const preview = window.api.customers.nextAccountNumber
        ? await window.api.customers.nextAccountNumber()
        : '';
      return renderCustomerDetail(null, preview);
    }
    if (state.tab === 'vendors') return renderPartyDetail('vendors', null);
    if (state.tab === 'invoices') return renderInvoiceDetail(null);
    if (state.tab === 'expenses') return renderExpenseDetail(null);
    if (state.tab === 'ledger') return renderJournalDetail(null);
  }
  if (!state.selectedId) return showEmptyDetail();
  if (state.tab === 'accounts') {
    const row = state.accounts.find((a) => String(a.id) === String(state.selectedId));
    return row ? renderAccountDetail(row) : showEmptyDetail();
  }
  if (state.tab === 'customers') {
    const row = await window.api.customers.get(state.selectedId);
    return row ? renderPartyDetail('customers', row) : showEmptyDetail();
  }
  if (state.tab === 'vendors') {
    const row = await window.api.vendors.get(state.selectedId);
    return row ? renderPartyDetail('vendors', row) : showEmptyDetail();
  }
  if (state.tab === 'invoices') {
    const row = await window.api.invoices.get(state.selectedId);
    return row ? renderInvoiceDetail(row) : showEmptyDetail();
  }
  if (state.tab === 'expenses') {
    const row = await window.api.expenses.get(state.selectedId);
    return row ? renderExpenseDetail(row) : showEmptyDetail();
  }
  if (state.tab === 'ledger') {
    const row = await window.api.journal.get(state.selectedId);
    return row ? renderJournalDetail(row) : showEmptyDetail();
  }
  if (state.tab === 'quotes') {
    const row = await window.api.crm.quotes.get(state.selectedId);
    return row ? renderQuoteDetail(row) : showEmptyDetail();
  }
  showEmptyDetail();
}

async function renderQuoteDetail(quote) {
  $('detail-root').innerHTML = detailShell(
    escapeHtml(quote.quote_number || `Quote #${quote.id}`),
    `<button type="button" class="btn ghost" id="quote-accept">Accept</button>
     <button type="button" class="btn ghost" id="quote-decline">Decline</button>`,
    `<p class="muted"><span class="pill ${escapeHtml(quote.status)}">${escapeHtml(quote.status)}</span> · ${money.format(quote.total || 0)}</p>
     <div class="line-items">${(quote.items || [])
       .map(
         (item) =>
           `<div class="record-card"><strong>${escapeHtml(item.description)}</strong><div class="meta">${item.quantity} × ${money.format(item.unit_price || 0)}</div></div>`
       )
       .join('') || '<p class="muted">No lines on this quote.</p>'}</div>
     <p class="muted">Quotes are written on a deal. Accepting one still creates the draft invoice.</p>`
  );
  $('quote-accept').addEventListener('click', async () => {
    try {
      const saved = await window.api.crm.quotes.accept(quote.id);
      await notify(saved.invoice_id ? `Quote accepted. Draft invoice #${saved.invoice_id} is ready.` : 'Quote accepted.');
      await refreshList({ keepSelection: true });
      await showSelectedDetail();
    } catch (error) {
      await notify(error.message);
    }
  });
  $('quote-decline').addEventListener('click', async () => {
    try {
      await window.api.crm.quotes.decline(quote.id);
      await refreshList({ keepSelection: true });
      await showSelectedDetail();
    } catch (error) {
      await notify(error.message);
    }
  });
}

async function refreshList({ keepSelection = false } = {}) {
  state.accounts = await window.api.accounts.list({ activeOnly: false });
  if (state.tab === 'customers') state.customers = await window.api.customers.list({ search: state.search });
  else state.customers = await window.api.customers.list({});
  if (state.tab === 'vendors') state.vendors = await window.api.vendors.list({ search: state.search });
  else state.vendors = await window.api.vendors.list({});
  if (state.tab === 'invoices') state.invoices = await window.api.invoices.list({ search: state.search });
  else state.invoices = await window.api.invoices.list({});
  if (state.tab === 'expenses') state.expenses = await window.api.expenses.list({ search: state.search });
  else state.expenses = await window.api.expenses.list({});
  if (state.tab === 'ledger') state.journal = await window.api.journal.list({});
  if (window.api.crm) {
    state.stages = await window.api.crm.stages();
    state.products = await window.api.crm.products.list(state.tab === 'products' ? { search: state.search } : {});
    state.deals = await window.api.crm.deals.list(state.tab === 'pipeline' || state.tab === 'kanban' ? { search: state.search } : {});
    state.quotes = await window.api.crm.quotes.list({});
  }
  if (window.api.clientWork) {
    state.engagements = await window.api.clientWork.engagements.list({
      search: state.tab === 'work' ? state.search : '',
    });
    state.members = await window.api.clientWork.members.list();
    state.timeEntries = await window.api.clientWork.time.list({
      search: state.tab === 'work-time' ? state.search : '',
    });
    if (state.tab === 'work-profit') state.workProfit = await window.api.clientWork.profitability(state.year);
  }
  if (state.tab === 'dashboard') state.dashboard = await window.api.dashboard(state.year);
  if (state.tab === 'compliance' || state.tab === 'salestax') {
    state.tax = await window.api.tax.get(state.year);
    state.compliance = state.tax.calendar || [];
  }
  if (!keepSelection) {
    // keep selection
  }
  renderList();
}

const SECTION_SUBS = {
  sales: [
    ['customers', 'Customers'],
    ['pipeline', 'Pipeline'],
    ['quotes', 'Quotes'],
  ],
  books: [
    ['invoices', 'Invoices'],
    ['expenses', 'Expenses'],
    ['vendors', 'Vendors'],
    ['ledger', 'Ledger'],
  ],
  company: [
    ['company', 'Profile'],
    ['accounts', 'Accounts'],
    ['products', 'Products'],
  ],
  tax: [
    ['reports', 'Reports'],
    ['salestax', 'Sales tax'],
    ['compliance', 'Compliance'],
  ],
  work: [
    ['work', 'Engagements'],
    ['work-time', 'Time'],
    ['work-team', 'Team'],
    ['work-profit', 'Profit'],
  ],
};
const SECTION_LABELS = { sales: 'Sales', books: 'Books', tax: 'Tax', company: 'Company', work: 'Work' };

function activeSection() {
  if (state.tab === 'dashboard') return 'dashboard';
  if (state.tab === 'kanban' || state.tab === 'customers' || state.tab === 'pipeline' || state.tab === 'quotes') return 'sales';
  if (state.tab === 'invoices' || state.tab === 'expenses' || state.tab === 'vendors' || state.tab === 'ledger') return 'books';
  if (state.tab === 'company' || state.tab === 'accounts' || state.tab === 'products') return 'company';
  if (state.tab === 'settings') return 'settings';
  if (state.tab === 'reports' || state.tab === 'salestax' || state.tab === 'compliance') return 'tax';
  if (state.tab === 'work' || state.tab === 'work-time' || state.tab === 'work-team' || state.tab === 'work-profit') return 'work';
  return state.tab;
}

function syncListPane() {
  const workspace = document.querySelector('.workspace');
  if (!workspace) return;
  workspace.classList.toggle('list-hidden', state.tab === 'dashboard');
}

function renderSubnav() {
  const nav = $('subnav');
  const items = SECTION_SUBS[activeSection()];
  if (!nav) return;
  if (!items || activeSection() === 'company') {
    nav.classList.add('hidden');
    nav.innerHTML = '';
    nav.dataset.section = '';
    return;
  }
  nav.classList.remove('hidden');
  nav.dataset.section = SECTION_LABELS[activeSection()] || '';
  nav.innerHTML = items
    .map(
      ([id, label]) =>
        `<button type="button" class="subtab ${state.tab === id ? 'active' : ''}" data-sub="${id}">${label}</button>`
    )
    .join('');
  nav.querySelectorAll('[data-sub]').forEach((button) => {
    button.addEventListener('click', () => switchTab(button.dataset.sub));
  });
}

async function switchSection(section) {
  const fallback = {
    dashboard: 'dashboard',
    sales: 'customers',
    books: 'invoices',
    company: 'company',
    tax: 'reports',
    work: 'work',
  }[section];
  await switchTab(state.subs[section] || fallback);
}

async function switchTab(tab) {
  if (tab === 'kanban') tab = 'pipeline';
  if (!(await confirmLeaveNewCustomer())) return;
  saveAppPrefs({ lastTab: tab });
  state.tab = tab;
  state.creating = false;
  state.selectedId = null;
  state.search = '';
  state.workCustomerId = null;
  const section = activeSection();
  if (SECTION_SUBS[section]) state.subs[section] = tab;
  document.querySelectorAll('.tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === section));
  const newBtn = $('btn-new');
  if (canCreate()) {
    newBtn.classList.remove('hidden');
    newBtn.textContent = newLabel();
  } else {
    newBtn.classList.add('hidden');
  }
  renderSubnav();
  syncListPane();
  renderToolbar();
  await refreshList();
  if (tab === 'dashboard') state.selectedId = 'overview';
  if (tab === 'company') state.selectedId = 'profile';
  if (tab === 'reports') state.selectedId = 'pl';
  if (tab === 'salestax') state.selectedId = 'summary';
  if (tab === 'compliance') state.selectedId = 'overview';
  if (tab === 'settings') state.selectedId = 'databases';
  await showSelectedDetail();
  renderList();
}

const MAXIMIZE_ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="1.75" y="1.75" width="8.5" height="8.5" fill="none" stroke="currentColor" stroke-width="1.25" rx="0.6"/></svg>';
const RESTORE_ICON = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3.6 1.8h6.6V8.2M1.8 3.6h6.6V10H1.8z" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linejoin="round"/></svg>';

function setMaximizeLabel(maximized) {
  const button = $('win-maximize');
  if (!button) return;
  button.setAttribute('aria-label', maximized ? 'Restore' : 'Maximize');
  button.innerHTML = maximized ? RESTORE_ICON : MAXIMIZE_ICON;
}

function wireWindowControls() {
  const gear = $('gear-toggle');
  if (gear) gear.addEventListener('click', () => switchTab('settings'));
  const controls = window.api && window.api.windowControls;
  if (!controls) return;
  $('win-minimize').addEventListener('click', () => controls.minimize());
  $('win-maximize').addEventListener('click', async () => {
    setMaximizeLabel(await controls.toggleMaximize());
  });
  $('win-close').addEventListener('click', () => controls.close());
  if (controls.onMaximized) controls.onMaximized(setMaximizeLabel);
  controls.isMaximized().then(setMaximizeLabel).catch(() => {});
  const topbar = document.querySelector('.topbar');
  if (topbar) {
    topbar.addEventListener('dblclick', (event) => {
      if (event.target.closest('button, input, select, textarea, a')) return;
      controls.toggleMaximize().then(setMaximizeLabel).catch(() => {});
    });
  }
}

function wireEvents() {
  wireWindowControls();
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.tab;
      if (['dashboard', 'sales', 'work', 'books', 'tax', 'company'].includes(id)) return switchSection(id);
      return switchTab(id);
    });
  });
  $('btn-new').addEventListener('click', async () => {
    if (!canCreate()) return;
    if (!(await confirmLeaveNewCustomer())) return;
    state.creating = true;
    state.selectedId = null;
    renderList();
    await showSelectedDetail();
  });
}

async function focusTab(tab, id, { creating = false, workCustomerId = null } = {}) {
  await switchTab(tab);
  state.creating = creating;
  state.selectedId = id;
  state.workCustomerId = workCustomerId;
  renderList();
  await showSelectedDetail();
}

async function boot() {
  wireAppModal();
  if (window.api.updates && window.api.updates.onStatus) {
    window.api.updates.onStatus((result) => showUpdateResult(result));
  }
  wirePdfPreview();
  wireEvents();
  if (window.api.onNavigate) {
    window.api.onNavigate((tab) => {
      if (tab) switchTab(tab);
    });
  }
  if (window.installCrmUi) {
    window.installCrmUi({
      state,
      $,
      escapeHtml,
      detailShell,
      money,
      today,
      notify,
      askConfirm,
      refreshList,
      showSelectedDetail,
      renderList,
      switchTab,
      confirmLeaveNewCustomer,
      uiHooks,
    });
  }
  if (window.installContractsUi) {
    window.installContractsUi({
      state,
      $,
      escapeHtml,
      money,
      notify,
      askConfirm,
      refreshList,
      focusTab,
    });
  }
  if (window.installClientWorkUi) {
    window.installClientWorkUi({
      state,
      $,
      escapeHtml,
      detailShell,
      money,
      today,
      notify,
      askConfirm,
      refreshList,
      showSelectedDetail,
      renderList,
      switchTab,
      focusTab,
      uiHooks,
    });
  }
  const company = await loadCompanyProfile();
  if (company.needs_setup) {
    showCompanySetup(company);
    return;
  }
  applyAppPrefs();
  const prefs = loadAppPrefs();
  if (prefs.startup === 'last' && START_TABS.has(prefs.lastTab) && prefs.lastTab !== 'dashboard') {
    await switchTab(prefs.lastTab);
    return;
  }
  await switchSection('dashboard');
}

boot().catch((error) => {
  console.error(error);
  notify(`Failed to start Versa: ${error.message}`);
});
