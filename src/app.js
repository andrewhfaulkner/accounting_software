const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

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
};

const ENTITY_OPTIONS = [
  ['smllc_disregarded', 'Single-member LLC (disregarded)'],
  ['multi_partnership', 'Multi-member LLC (partnership)'],
  ['s_corp', 'LLC taxed as S-corporation'],
  ['c_corp', 'LLC taxed as C-corporation'],
];

function companyFormHtml(p = {}, { idPrefix = 'co' } = {}) {
  const prefix = idPrefix;
  return `<div class="field-grid company-form-grid">
    <div class="company-section-title">Identity</div>
    <label class="field">Legal business name *<input id="${prefix}-legal" value="${escapeHtml(p.legal_name || '')}" autocomplete="organization" /></label>
    <label class="field">DBA / trade name<input id="${prefix}-dba" value="${escapeHtml(p.dba_name || '')}" /></label>
    <label class="field">Primary contact<input id="${prefix}-contact" value="${escapeHtml(p.contact_name || '')}" autocomplete="name" /></label>
    <label class="field">Phone<input id="${prefix}-phone" value="${escapeHtml(p.phone || '')}" autocomplete="tel" /></label>
    <label class="field">Email<input id="${prefix}-email" type="email" value="${escapeHtml(p.email || '')}" autocomplete="email" /></label>
    <label class="field">Website<input id="${prefix}-website" value="${escapeHtml(p.website || '')}" /></label>
    <div class="company-section-title">Address</div>
    <label class="field full">Street address *<input id="${prefix}-addr1" value="${escapeHtml(p.address_line1 || '')}" autocomplete="address-line1" /></label>
    <label class="field full">Address line 2<input id="${prefix}-addr2" value="${escapeHtml(p.address_line2 || '')}" autocomplete="address-line2" /></label>
    <label class="field">City *<input id="${prefix}-city" value="${escapeHtml(p.city || '')}" autocomplete="address-level2" /></label>
    <label class="field">State *<input id="${prefix}-state" maxlength="2" value="${escapeHtml(p.state || 'TX')}" autocomplete="address-level1" /></label>
    <label class="field">ZIP / postal<input id="${prefix}-postal" value="${escapeHtml(p.postal_code || '')}" autocomplete="postal-code" /></label>
    <label class="field">Country<input id="${prefix}-country" value="${escapeHtml(p.country || 'US')}" autocomplete="country-name" /></label>
    <div class="company-section-title">Tax & entity</div>
    <label class="field">EIN<input id="${prefix}-ein" value="${escapeHtml(p.ein || '')}" placeholder="XX-XXXXXXX" /></label>
    <label class="field">Texas taxpayer number<input id="${prefix}-tx" value="${escapeHtml(p.texas_taxpayer_number || '')}" /></label>
    <label class="field full">Entity type<select id="${prefix}-type">${ENTITY_OPTIONS.map(([v, l]) => `<option value="${v}" ${p.entity_type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="field">Tax year<input id="${prefix}-year" type="number" value="${p.tax_year || state.year}" /></label>
    <label class="field">Default sales tax rate<input id="${prefix}-rate" type="number" step="0.0001" min="0" max="0.0825" value="${p.default_sales_tax_rate ?? 0.0625}" /></label>
    <label class="field checkbox-field"><input id="${prefix}-emp" type="checkbox" ${p.has_employees ? 'checked' : ''}/> Has employees</label>
    <label class="field checkbox-field"><input id="${prefix}-taxable" type="checkbox" ${p.sells_taxable_items ? 'checked' : ''}/> Sells taxable items/services</label>
    <label class="field full">Notes<textarea id="${prefix}-notes" rows="2">${escapeHtml(p.notes || '')}</textarea></label>
  </div>`;
}

function readCompanyForm(idPrefix = 'co') {
  const prefix = idPrefix;
  return {
    legal_name: $(`${prefix}-legal`).value,
    dba_name: $(`${prefix}-dba`).value,
    contact_name: $(`${prefix}-contact`).value,
    phone: $(`${prefix}-phone`).value,
    email: $(`${prefix}-email`).value,
    website: $(`${prefix}-website`).value,
    address_line1: $(`${prefix}-addr1`).value,
    address_line2: $(`${prefix}-addr2`).value,
    city: $(`${prefix}-city`).value,
    state: $(`${prefix}-state`).value,
    postal_code: $(`${prefix}-postal`).value,
    country: $(`${prefix}-country`).value,
    ein: $(`${prefix}-ein`).value,
    texas_taxpayer_number: $(`${prefix}-tx`).value,
    entity_type: $(`${prefix}-type`).value,
    tax_year: Number($(`${prefix}-year`).value) || state.year,
    default_sales_tax_rate: Number($(`${prefix}-rate`).value),
    has_employees: $(`${prefix}-emp`).checked,
    sells_taxable_items: $(`${prefix}-taxable`).checked,
    notes: $(`${prefix}-notes`).value,
  };
}

function applyBrand(company) {
  const title = $('brand-title');
  const subtitle = $('brand-subtitle');
  if (!title || !subtitle) return;
  if (company && !company.needs_setup && company.display_name) {
    title.textContent = company.display_name;
    subtitle.textContent = company.legal_name && company.legal_name !== company.display_name
      ? company.legal_name
      : 'Ledger Local';
  } else {
    title.textContent = 'Ledger Local';
    subtitle.textContent = 'Company profile not set';
  }
}

async function loadCompanyProfile() {
  state.company = await window.api.company.get();
  applyBrand(state.company);
  return state.company;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}
function $(id) {
  return document.getElementById(id);
}
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

let modalResolver = null;
function closeAppModal(result) {
  $('app-modal').classList.add('hidden');
  $('app-modal-cancel').classList.add('hidden');
  const resolve = modalResolver;
  modalResolver = null;
  if (resolve) resolve(result);
}
function showAppModal(message, { confirm = false } = {}) {
  return new Promise((resolve) => {
    if (modalResolver) closeAppModal(false);
    modalResolver = resolve;
    $('app-modal-title').textContent = message;
    $('app-modal-cancel').classList.toggle('hidden', !confirm);
    $('app-modal-ok').textContent = confirm ? 'Confirm' : 'OK';
    $('app-modal').classList.remove('hidden');
    $('app-modal-ok').focus();
  });
}
function notify(message) {
  return showAppModal(message, { confirm: false });
}
function askConfirm(message) {
  return showAppModal(message, { confirm: true });
}
function wireAppModal() {
  $('app-modal-ok').addEventListener('click', () => closeAppModal(true));
  $('app-modal-cancel').addEventListener('click', () => closeAppModal(false));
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
  $('pdf-preview-title').textContent = `Invoice #${preview.invoiceId} PDF`;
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

function detailShell(title, actionsHtml, bodyHtml) {
  return `<div class="detail-card"><div class="detail-header"><div><h2>${title}</h2></div><div class="detail-actions">${actionsHtml}</div></div>${bodyHtml}</div>`;
}

function newLabel() {
  return (
    {
      accounts: 'New account',
      customers: 'New customer',
      vendors: 'New vendor',
      invoices: 'New invoice',
      expenses: 'New expense',
      ledger: 'New journal entry',
    }[state.tab] || 'New'
  );
}

function canCreate() {
  return ['accounts', 'customers', 'vendors', 'invoices', 'expenses', 'ledger'].includes(state.tab);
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

function renderToolbar() {
  const root = $('list-toolbar');
  if (state.tab === 'company') {
    root.innerHTML = `<button type="button" class="btn ghost" id="btn-refresh-panel">Refresh</button>`;
    $('btn-refresh-panel').addEventListener('click', async () => {
      await loadCompanyProfile();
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
  root.innerHTML = `<input id="filter-search" type="search" placeholder="Search" value="${escapeHtml(state.search)}" />`;
  $('filter-search').addEventListener('input', async (e) => {
    state.search = e.target.value.trim();
    await refreshList({ keepSelection: true });
  });
}

function renderList() {
  const root = $('list-root');
  let rows = [];

  if (state.tab === 'dashboard') {
    rows = [
      `<button type="button" class="list-item active" data-id="overview"><div class="title">Overview</div><div class="meta">P&amp;L, AR, alerts</div></button>`,
    ];
  } else if (state.tab === 'company') {
    rows = [
      `<button type="button" class="list-item active" data-id="profile"><div class="title">Company profile</div><div class="meta">Name, address, tax IDs</div></button>`,
    ];
  } else if (state.tab === 'accounts') {
    rows = state.accounts.map(
      (a) => `<button type="button" class="list-item ${String(state.selectedId) === String(a.id) ? 'active' : ''}" data-id="${a.id}">
        <div class="title">${escapeHtml(a.code)} · ${escapeHtml(a.name)}</div>
        <div class="meta">${escapeHtml(a.account_type)} · ${escapeHtml(a.tax_mapping || 'unmapped')}</div></button>`
    );
  } else if (state.tab === 'customers') {
    rows = state.customers.map(
      (c) => `<button type="button" class="list-item ${String(state.selectedId) === String(c.id) ? 'active' : ''}" data-id="${c.id}">
        <div class="title">${escapeHtml(c.name)}</div><div class="meta">${escapeHtml(c.email || c.contact || 'No contact')}</div></button>`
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
        <div class="title">#${i.id} · ${escapeHtml(i.customer_name)} · ${money.format(i.total || 0)}</div>
        <div class="meta">${escapeHtml(i.issue_date)} · <span class="pill ${escapeHtml(i.status)}">${escapeHtml(i.status)}</span></div></button>`
    );
  } else if (state.tab === 'expenses') {
    rows = state.expenses.map(
      (e) => `<button type="button" class="list-item ${String(state.selectedId) === String(e.id) ? 'active' : ''}" data-id="${e.id}">
        <div class="title">${money.format(e.amount)} · ${escapeHtml(e.account_name || e.category)}</div>
        <div class="meta">${escapeHtml(e.date)} · ${escapeHtml(e.vendor_name || 'No vendor')}</div></button>`
    );
  } else if (state.tab === 'ledger') {
    rows = state.journal.map(
      (j) => `<button type="button" class="list-item ${String(state.selectedId) === String(j.id) ? 'active' : ''}" data-id="${j.id}">
        <div class="title">${escapeHtml(j.entry_date)} · ${money.format(j.total || 0)}</div>
        <div class="meta">${escapeHtml(j.memo || j.source_type)}</div></button>`
    );
  } else if (state.tab === 'reports') {
    rows = ['pl', 'bs', 'tb', 'cf'].map(
      (id) => `<button type="button" class="list-item ${state.selectedId === id ? 'active' : ''}" data-id="${id}">
        <div class="title">${{ pl: 'Profit & Loss', bs: 'Balance Sheet', tb: 'Trial Balance', cf: 'Cash summary' }[id]}</div></button>`
    );
  } else if (state.tab === 'salestax') {
    rows = [`<button type="button" class="list-item active" data-id="summary"><div class="title">Sales tax summary</div><div class="meta">Collections & nexus</div></button>`];
  } else if (state.tab === 'compliance') {
    rows = [
      `<button type="button" class="list-item ${!state.selectedId || state.selectedId === 'overview' ? 'active' : ''}" data-id="overview"><div class="title">Entity & calculators</div><div class="meta">Franchise, SE, QBI</div></button>`,
      ...state.compliance.map(
        (c) => `<button type="button" class="list-item ${String(state.selectedId) === String(c.id) ? 'active' : ''}" data-id="${c.id}">
          <div class="title">${escapeHtml(c.title)}</div>
          <div class="meta">Due ${escapeHtml(c.due_date)} · <span class="pill ${escapeHtml(c.status)}">${escapeHtml(c.status)}</span></div></button>`
      ),
    ];
  }

  root.innerHTML = rows.length ? rows.join('') : `<div class="list-empty">Nothing here yet.</div>`;
  root.querySelectorAll('.list-item').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.creating = false;
      const raw = btn.dataset.id;
      state.selectedId = /^\d+$/.test(raw) ? Number(raw) : raw;
      await showSelectedDetail();
      renderList();
    });
  });
}

async function renderCompanyProfile() {
  const company = state.company || (await loadCompanyProfile());
  $('detail-root').innerHTML = detailShell(
    'Company profile',
    `<button type="button" class="btn primary" id="company-save">Save company</button>`,
    `<p class="muted">These details print on invoice PDFs and Excel exports. Required for first-time setup: legal name and mailing address.</p>
     ${companyFormHtml(company, { idPrefix: 'co' })}`
  );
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

async function renderDashboard() {
  const d = state.dashboard || (await window.api.dashboard());
  state.dashboard = d;
  const company = state.company || (await loadCompanyProfile());
  const companyBanner = company.needs_setup
    ? `<div class="alert-banner warn">Company profile is incomplete. Open the Company tab to finish setup.</div>`
    : `<div class="alert-banner">${escapeHtml(company.display_name)} · ${escapeHtml([company.city, company.state].filter(Boolean).join(', ') || 'Address not set')}</div>`;
  $('detail-root').innerHTML = detailShell(
    `Dashboard · ${d.year}`,
    '',
    `${companyBanner}
    ${d.salesTax.nexusAlert ? `<div class="alert-banner warn">Texas remote-seller nexus alert: books revenue at/above $${(d.salesTax.nexusThreshold).toLocaleString()}.</div>` : ''}
    ${!d.franchiseUnder ? `<div class="alert-banner warn">Franchise no-tax-due threshold may be exceeded — review Compliance.</div>` : ''}
    <div class="stat-row">
      <div><div class="muted">Revenue</div><strong>${money.format(d.profitAndLoss.totalIncome)}</strong></div>
      <div><div class="muted">Expenses + COGS</div><strong>${money.format(d.profitAndLoss.totalExpenses + d.profitAndLoss.totalCogs)}</strong></div>
      <div><div class="muted">Net income</div><strong>${money.format(d.profitAndLoss.netIncome)}</strong></div>
    </div>
    <div class="stat-row">
      <div><div class="muted">Open invoices (AR)</div><strong>${money.format(d.accountsReceivable)}</strong><div class="meta">${d.openInvoiceCount} sent</div></div>
      <div><div class="muted">Sales tax collected</div><strong>${money.format(d.salesTax.taxCollected)}</strong></div>
      <div><div class="muted">Franchise threshold</div><strong>${d.franchiseUnder ? 'Under' : 'Review'}</strong></div>
    </div>
    <h3 class="section-title">Upcoming compliance</h3>
    <div class="line-items">
      ${(d.upcomingCompliance || [])
        .map(
          (c) => `<div class="record-card"><strong>${escapeHtml(c.title)}</strong><div class="meta">Due ${escapeHtml(c.due_date)} · ${escapeHtml(c.authority)}</div></div>`
        )
        .join('') || '<p class="muted">No open items.</p>'}
    </div>
    <p class="muted" style="margin-top:16px">Double-entry foundation with Texas tax-accounting helpers. Bank feeds / OCR / full payroll are out of scope for this local build.</p>`
  );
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

function renderPartyDetail(kind, row) {
  const isNew = !row;
  const isVendor = kind === 'vendors';
  $('detail-root').innerHTML = detailShell(
    isNew ? `New ${isVendor ? 'vendor' : 'customer'}` : escapeHtml(row.name),
    `${isNew ? '' : '<button type="button" class="btn danger" id="detail-delete">Delete</button>'}
     <button type="button" class="btn primary" id="detail-save">Save</button>`,
    `<div class="field-grid">
      <label class="field">Name<input id="d-name" value="${escapeHtml(row?.name || '')}" /></label>
      <label class="field">Contact<input id="d-contact" value="${escapeHtml(row?.contact || '')}" /></label>
      <label class="field">Email<input id="d-email" value="${escapeHtml(row?.email || '')}" /></label>
      <label class="field full">Address<textarea id="d-address" rows="2">${escapeHtml(row?.address || '')}</textarea></label>
      <label class="field full">Notes<textarea id="d-notes" rows="2">${escapeHtml(row?.notes || '')}</textarea></label>
      ${
        isVendor
          ? `<label class="field checkbox-field"><input id="d-1099" type="checkbox" ${row?.is_1099 !== false ? 'checked' : ''}/> 1099 contractor</label>
             <label class="field checkbox-field"><input id="d-tin" type="checkbox" ${row?.tin_on_file ? 'checked' : ''}/> W-9 / TIN on file</label>`
          : ''
      }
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
      };
      if (isVendor) {
        payload.is_1099 = $('d-1099').checked;
        payload.tin_on_file = $('d-tin').checked;
      }
      const api = isVendor ? window.api.vendors : window.api.customers;
      const saved = isNew ? await api.create(payload) : await api.update(row.id, payload);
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
      if (!(await askConfirm(`Delete this ${isVendor ? 'vendor' : 'customer'}?`))) return;
      const api = isVendor ? window.api.vendors : window.api.customers;
      await api.delete(row.id);
      state.selectedId = null;
      await refreshList();
      showEmptyDetail();
    });
  }
}

function blankLine() {
  return { description: '', quantity: 1, unit_price: 0 };
}

function renderInvoiceDetail(invoice) {
  const isNew = !invoice;
  const items = invoice?.items?.length ? invoice.items : [blankLine()];
  const customers = state.customers;
  $('detail-root').innerHTML = detailShell(
    isNew ? 'New invoice' : `Invoice #${invoice.id}`,
    `${isNew ? '' : '<button type="button" class="btn ghost" id="detail-pdf">PDF</button><button type="button" class="btn danger" id="detail-delete">Delete</button>'}
     <button type="button" class="btn primary" id="detail-save">Save</button>`,
    `<div class="field-grid">
      <label class="field">Customer
        <select id="d-customer"><option value="">Select…</option>
          ${customers.map((c)=>`<option value="${c.id}" ${String(invoice?.customer_id)===String(c.id)?'selected':''}>${escapeHtml(c.name)}</option>`).join('')}
        </select>
      </label>
      <label class="field">Status
        <select id="d-status">${['draft','sent','paid'].map((s)=>`<option value="${s}" ${ (invoice?.status||'draft')===s?'selected':''}>${s}</option>`).join('')}</select>
      </label>
      <label class="field">Issue date<input id="d-date" type="date" value="${escapeHtml(invoice?.issue_date || today())}" /></label>
      <label class="field">Due date<input id="d-due" type="date" value="${escapeHtml(invoice?.due_date || '')}" /></label>
      <label class="field checkbox-field"><input id="d-taxable" type="checkbox" ${invoice?.taxable ? 'checked' : ''}/> Taxable (sales tax)</label>
      <label class="field">Sales tax rate<input id="d-taxrate" type="number" step="0.0001" min="0" max="0.0825" value="${invoice?.sales_tax_rate ?? 0.0625}" /></label>
      <label class="field full">Notes<textarea id="d-notes" rows="2">${escapeHtml(invoice?.notes || '')}</textarea></label>
    </div>
    <h3 class="section-title">Line items</h3>
    <div class="line-items" id="d-lines"></div>
    <button type="button" class="btn ghost" id="add-line">Add line</button>
    <p class="muted" id="d-totals"></p>
    ${invoice?.journal_entry_id ? `<p class="muted">Posted to ledger (journal #${invoice.journal_entry_id}).</p>` : ''}`
  );

  const linesRoot = $('d-lines');
  let lines = items.map((i) => ({ ...i }));
  function renderLines() {
    linesRoot.innerHTML = lines
      .map(
        (item, index) => `<div class="line-item">
        <input data-i="${index}" data-f="description" placeholder="Description" value="${escapeHtml(item.description || '')}" />
        <input data-i="${index}" data-f="quantity" type="number" step="0.01" value="${item.quantity}" />
        <input data-i="${index}" data-f="unit_price" type="number" step="0.01" value="${item.unit_price}" />
        <button type="button" class="btn ghost" data-remove="${index}">×</button></div>`
      )
      .join('');
    updateTotals();
  }
  function readLines() {
    return lines.map((item, index) => {
      const desc = linesRoot.querySelector(`[data-i="${index}"][data-f="description"]`);
      const qty = linesRoot.querySelector(`[data-i="${index}"][data-f="quantity"]`);
      const price = linesRoot.querySelector(`[data-i="${index}"][data-f="unit_price"]`);
      return {
        description: desc?.value || '',
        quantity: Number(qty?.value || 0),
        unit_price: Number(price?.value || 0),
      };
    });
  }
  function updateTotals() {
    const current = readLines();
    const subtotal = current.reduce((s, l) => s + l.quantity * l.unit_price, 0);
    const taxable = $('d-taxable').checked;
    const rate = Number($('d-taxrate').value || 0);
    const tax = taxable ? subtotal * rate : 0;
    $('d-totals').textContent = `Subtotal ${money.format(subtotal)} · Tax ${money.format(tax)} · Total ${money.format(subtotal + tax)}`;
  }
  renderLines();
  linesRoot.addEventListener('input', () => {
    lines = readLines();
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

  $('detail-save').addEventListener('click', async () => {
    try {
      const payload = {
        customer_id: Number($('d-customer').value) || null,
        status: $('d-status').value,
        issue_date: $('d-date').value,
        due_date: $('d-due').value || null,
        notes: $('d-notes').value.trim(),
        taxable: $('d-taxable').checked,
        sales_tax_rate: Number($('d-taxrate').value || 0),
        items: readLines().filter((l) => l.description),
      };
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
      <label class="field">Category<input id="d-category" value="${escapeHtml(expense?.category || 'General')}" /></label>
      <label class="field full">Notes<textarea id="d-notes" rows="3">${escapeHtml(expense?.notes || '')}</textarea></label>
    </div>
    ${expense?.journal_entry_id ? `<p class="muted">Posted to ledger (journal #${expense.journal_entry_id}).</p>` : '<p class="muted">Saving posts a balanced cash expense entry.</p>'}`
  );
  $('detail-save').addEventListener('click', async () => {
    try {
      const payload = {
        amount: Number($('d-amount').value),
        date: $('d-date').value,
        account_id: Number($('d-account').value),
        vendor_id: Number($('d-vendor').value) || null,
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
      `<p class="muted">${escapeHtml(entry.entry_date)} · ${escapeHtml(entry.source_type)} · ${escapeHtml(entry.memo || '')}</p>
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
    { pl: 'Profit & Loss', bs: 'Balance Sheet', tb: 'Trial Balance', cf: 'Cash summary' }[kind],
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
     <p><strong>${escapeHtml(tax.franchise.status)}</strong></p>
     <p class="muted">${escapeHtml(tax.franchise.notes)}</p>
     ${!tax.franchise.underThreshold ? `<div class="stat-row">
       <div><div class="muted">Long-form margin</div><strong>${money.format(tax.franchise.longForm.taxableMargin)}</strong></div>
       <div><div class="muted">Tax @ 0.75%</div><strong>${money.format(tax.franchise.longForm.taxAtStandard)}</strong></div>
       <div><div class="muted">EZ @ 0.331%</div><strong>${tax.franchise.ez.tax == null ? 'n/a' : money.format(tax.franchise.ez.tax)}</strong></div>
     </div>` : ''}
     <h3 class="section-title">Estimated / SE / QBI</h3>
     ${tax.selfEmployment.applicable
       ? `<div class="stat-row"><div><div class="muted">SE estimate</div><strong>${money.format(tax.selfEmployment.total)}</strong></div>
          <div><div class="muted">½ deductible</div><strong>${money.format(tax.selfEmployment.halfDeduction)}</strong></div>
          <div><div class="muted">QBI upper bound</div><strong>${money.format(tax.qbi.maxIllustration || 0)}</strong></div></div>
          <p class="muted">${escapeHtml(tax.selfEmployment.notes)}</p>`
       : `<p class="muted">${escapeHtml(tax.selfEmployment.notes)}</p>`}
     <h3 class="section-title">1099 watch (≥ $600)</h3>
     ${(tax.form1099 || [])
       .filter((v) => v.over1099Threshold)
       .map((v) => `<div class="record-card"><strong>${escapeHtml(v.name)}</strong><div class="meta">${money.format(v.paid)} paid · ${v.tin_on_file ? 'TIN on file' : 'Need W-9'}</div></div>`)
       .join('') || '<p class="muted">No vendors over the $600 threshold yet.</p>'}`
  );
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
      <div class="field"><span class="muted">Due</span><strong>${escapeHtml(item.due_date)}</strong></div>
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

function showEmptyDetail() {
  $('detail-root').innerHTML = `<div class="detail-empty"><h2>Select a record</h2><p>Choose an item on the left, or click New.</p></div>`;
}

async function showSelectedDetail() {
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
    if (state.tab === 'customers') return renderPartyDetail('customers', null);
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
  showEmptyDetail();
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
  if (state.tab === 'dashboard') state.dashboard = await window.api.dashboard();
  if (state.tab === 'compliance' || state.tab === 'salestax') {
    state.tax = await window.api.tax.get(state.year);
    state.compliance = state.tax.calendar || [];
  }
  if (!keepSelection) {
    // keep selection
  }
  renderList();
}

async function switchTab(tab) {
  state.tab = tab;
  state.creating = false;
  state.selectedId = null;
  state.search = '';
  document.querySelectorAll('.tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tab));
  const newBtn = $('btn-new');
  if (canCreate()) {
    newBtn.classList.remove('hidden');
    newBtn.textContent = newLabel();
  } else {
    newBtn.classList.add('hidden');
  }
  renderToolbar();
  await refreshList();
  if (tab === 'dashboard') state.selectedId = 'overview';
  if (tab === 'company') state.selectedId = 'profile';
  if (tab === 'reports') state.selectedId = 'pl';
  if (tab === 'salestax') state.selectedId = 'summary';
  if (tab === 'compliance') state.selectedId = 'overview';
  await showSelectedDetail();
  renderList();
}

function wireEvents() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  $('btn-export').addEventListener('click', exportExcelWorkbook);
  $('btn-new').addEventListener('click', async () => {
    if (!canCreate()) return;
    state.creating = true;
    state.selectedId = null;
    renderList();
    await showSelectedDetail();
  });
}

async function boot() {
  wireAppModal();
  wirePdfPreview();
  wireEvents();
  const company = await loadCompanyProfile();
  if (company.needs_setup) {
    showCompanySetup(company);
    return;
  }
  await switchTab('dashboard');
}

boot().catch((error) => {
  console.error(error);
  notify(`Failed to start Ledger Local: ${error.message}`);
});
