const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

const state = {
  tab: 'expenses',
  selectedId: null,
  creating: false,
  expenseFilters: { category: '', search: '' },
  clientFilters: { search: '', pipeline_stage: '' },
  invoiceFilters: { status: '', search: '' },
  expenses: [],
  invoices: [],
  clients: [],
  categories: [],
  selectedRecord: null,
  taxYear: new Date().getFullYear(),
  taxPrep: null,
  taxFilings: [],
};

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

/**
 * Native window.alert / confirm break keyboard typing on Electron for Windows:
 * after the dialog closes, Blink loses IME focus so WM_CHAR is dropped while
 * the caret can still appear. Use an in-page modal instead.
 */
let modalResolver = null;

function closeAppModal(result) {
  const modal = $('app-modal');
  modal.classList.add('hidden');
  $('app-modal-cancel').classList.add('hidden');
  const resolve = modalResolver;
  modalResolver = null;
  if (resolve) resolve(result);
}

function showAppModal(message, { confirm = false } = {}) {
  return new Promise((resolve) => {
    if (modalResolver) closeAppModal(false);
    modalResolver = resolve;
    const modal = $('app-modal');
    $('app-modal-title').textContent = message;
    const cancel = $('app-modal-cancel');
    cancel.classList.toggle('hidden', !confirm);
    cancel.textContent = 'Cancel';
    $('app-modal-ok').textContent = confirm ? 'Confirm' : 'OK';
    modal.classList.remove('hidden');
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
  $('app-modal').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeAppModal(false);
    }
  });
}

const pdfPreviewState = {
  invoiceId: null,
  fileName: '',
  blobUrl: null,
};

function closePdfPreview() {
  const frame = $('pdf-preview-frame');
  if (frame) frame.src = 'about:blank';
  if (pdfPreviewState.blobUrl) {
    URL.revokeObjectURL(pdfPreviewState.blobUrl);
    pdfPreviewState.blobUrl = null;
  }
  pdfPreviewState.invoiceId = null;
  pdfPreviewState.fileName = '';
  $('pdf-preview').classList.add('hidden');
}

function base64ToBlobUrl(base64, mime = 'application/pdf') {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mime });
  return URL.createObjectURL(blob);
}

async function openInvoicePdfPreview(invoiceId) {
  const preview = await window.api.invoices.pdfPreview(invoiceId);
  if (pdfPreviewState.blobUrl) {
    URL.revokeObjectURL(pdfPreviewState.blobUrl);
  }
  pdfPreviewState.invoiceId = preview.invoiceId;
  pdfPreviewState.fileName = preview.fileName;
  pdfPreviewState.blobUrl = base64ToBlobUrl(preview.base64);
  $('pdf-preview-title').textContent = `Invoice #${preview.invoiceId} PDF`;
  $('pdf-preview-subtitle').textContent = preview.fileName;
  $('pdf-preview-frame').src = pdfPreviewState.blobUrl;
  $('pdf-preview').classList.remove('hidden');
}

function wirePdfPreview() {
  $('pdf-preview-close').addEventListener('click', () => closePdfPreview());
  $('pdf-preview').addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      closePdfPreview();
    }
  });
  $('pdf-preview-save').addEventListener('click', async () => {
    if (!pdfPreviewState.invoiceId) return;
    try {
      const result = await window.api.invoices.pdfSave(pdfPreviewState.invoiceId);
      if (!result.canceled) {
        await notify(`Invoice PDF saved to:\n${result.path}`);
      }
    } catch (error) {
      await notify(`Could not save PDF: ${error.message}`);
    }
  });
  $('pdf-preview-open').addEventListener('click', async () => {
    if (!pdfPreviewState.invoiceId) return;
    try {
      const result = await window.api.invoices.pdfOpen(pdfPreviewState.invoiceId);
      await notify(
        `Opened in your default PDF app:\n${result.path}\n\nUse that app to print or email/send the invoice.`
      );
    } catch (error) {
      await notify(`Could not open PDF: ${error.message}`);
    }
  });
}

function blankLineItem() {
  return { description: '', quantity: 1, unit_price: 0 };
}

async function exportExcelWorkbook() {
  try {
    const result = await window.api.exportExcel();
    if (result.canceled) return;
    await notify(
      `Excel export saved to:\n${result.path}\n\nExpenses: ${result.expenses}\nInvoices: ${result.invoices}`
    );
  } catch (error) {
    await notify(`Could not export Excel: ${error.message}`);
  }
}

async function refreshCategories() {
  state.categories = await window.api.expenses.categories();
  $('category-options').innerHTML = state.categories
    .map((cat) => `<option value="${escapeHtml(cat)}"></option>`)
    .join('');
}

async function refreshFollowupBanner() {
  const banner = $('followup-banner');
  if (state.tab !== 'clients') {
    banner.classList.add('hidden');
    return;
  }
  const open = await window.api.clients.openFollowups();
  if (!open.length) {
    banner.classList.add('hidden');
    banner.textContent = '';
    return;
  }
  banner.classList.remove('hidden');
  banner.textContent = `${open.length} open follow-up${open.length === 1 ? '' : 's'}: ${open
    .slice(0, 3)
    .map((item) => `${item.client_name}: ${item.title} (${item.due_date})`)
    .join(' · ')}`;
}

async function loadTaxPrep() {
  state.taxPrep = await window.api.tax.get(state.taxYear);
  state.taxYear = state.taxPrep.profile.tax_year;
  state.taxFilings = state.taxPrep.filings || [];
  return state.taxPrep;
}

function renderToolbar() {
  const root = $('list-toolbar');
  if (state.tab === 'expenses') {
    root.innerHTML = `
      <input id="filter-search" type="search" placeholder="Search notes or category" value="${escapeHtml(state.expenseFilters.search)}" />
      <select id="filter-secondary">
        <option value="">All categories</option>
        ${state.categories
          .map(
            (cat) =>
              `<option value="${escapeHtml(cat)}" ${
                state.expenseFilters.category === cat ? 'selected' : ''
              }>${escapeHtml(cat)}</option>`
          )
          .join('')}
      </select>`;
  } else if (state.tab === 'invoices') {
    root.innerHTML = `
      <input id="filter-search" type="search" placeholder="Search client or notes" value="${escapeHtml(state.invoiceFilters.search)}" />
      <select id="filter-secondary">
        <option value="">All statuses</option>
        ${['draft', 'sent', 'paid']
          .map(
            (status) =>
              `<option value="${status}" ${
                state.invoiceFilters.status === status ? 'selected' : ''
              }>${status}</option>`
          )
          .join('')}
      </select>`;
  } else if (state.tab === 'tax') {
    const year = state.taxYear || new Date().getFullYear();
    root.innerHTML = `
      <label class="tax-year-label">Tax year
        <input id="tax-year-input" type="number" min="2020" max="2100" value="${year}" />
      </label>
      <button type="button" class="btn ghost" id="tax-overview-btn">Overview</button>`;
    $('tax-year-input').addEventListener('change', async (event) => {
      state.taxYear = Number(event.target.value) || new Date().getFullYear();
      state.selectedId = null;
      await refreshList();
      await renderTaxOverview();
    });
    $('tax-overview-btn').addEventListener('click', async () => {
      state.selectedId = null;
      renderList();
      await renderTaxOverview();
    });
    return;
  } else {
    root.innerHTML = `
      <input id="filter-search" type="search" placeholder="Search clients" value="${escapeHtml(state.clientFilters.search)}" />
      <select id="filter-secondary">
        <option value="">All stages</option>
        ${['lead', 'qualified', 'proposal', 'active', 'won', 'lost']
          .map(
            (stage) =>
              `<option value="${stage}" ${
                state.clientFilters.pipeline_stage === stage ? 'selected' : ''
              }>${stage}</option>`
          )
          .join('')}
      </select>`;
  }

  $('filter-search').addEventListener('input', async (event) => {
    const value = event.target.value.trim();
    if (state.tab === 'expenses') state.expenseFilters.search = value;
    if (state.tab === 'invoices') state.invoiceFilters.search = value;
    if (state.tab === 'clients') state.clientFilters.search = value;
    await refreshList({ keepSelection: true });
  });
  $('filter-secondary').addEventListener('change', async (event) => {
    const value = event.target.value;
    if (state.tab === 'expenses') state.expenseFilters.category = value;
    if (state.tab === 'invoices') state.invoiceFilters.status = value;
    if (state.tab === 'clients') state.clientFilters.pipeline_stage = value;
    await refreshList({ keepSelection: true });
  });
}

function renderList() {
  const root = $('list-root');
  let rows = [];

  if (state.tab === 'expenses') {
    rows = state.expenses.map(
      (item) => `
      <button type="button" class="list-item ${
        !state.creating && String(state.selectedId) === String(item.id) ? 'active' : ''
      }" data-id="${item.id}">
        <div class="title">${money.format(item.amount)} · ${escapeHtml(item.category)}</div>
        <div class="meta">${escapeHtml(item.date)} · ${escapeHtml(item.notes || 'No notes')}</div>
      </button>`
    );
  } else if (state.tab === 'invoices') {
    rows = state.invoices.map(
      (item) => `
      <button type="button" class="list-item ${
        !state.creating && String(state.selectedId) === String(item.id) ? 'active' : ''
      }" data-id="${item.id}">
        <div class="title">${escapeHtml(item.client_name)} · ${money.format(item.total || 0)}</div>
        <div class="meta">${escapeHtml(item.issue_date)} · <span class="pill ${escapeHtml(
        item.status
      )}">${escapeHtml(item.status)}</span></div>
      </button>`
    );
  } else if (state.tab === 'tax') {
    rows = state.taxFilings.map(
      (item) => `
      <button type="button" class="list-item ${
        String(state.selectedId) === String(item.id) ? 'active' : ''
      }" data-id="${item.id}">
        <div class="title">${escapeHtml(item.title)}</div>
        <div class="meta">Due ${escapeHtml(item.due_date)} · <span class="pill ${escapeHtml(
        item.status
      )}">${escapeHtml(item.status)}</span> · ${escapeHtml(item.authority)}</div>
      </button>`
    );
  } else {
    rows = state.clients.map(
      (item) => `
      <button type="button" class="list-item ${
        !state.creating && String(state.selectedId) === String(item.id) ? 'active' : ''
      }" data-id="${item.id}">
        <div class="title">${escapeHtml(item.name)}</div>
        <div class="meta"><span class="pill ${escapeHtml(
          item.pipeline_stage || 'lead'
        )}">${escapeHtml(item.pipeline_stage || 'lead')}</span> · ${escapeHtml(
        item.contact || 'No contact'
      )} · ${Number(item.open_followups || 0)} follow-ups</div>
      </button>`
    );
  }

  root.innerHTML = rows.length
    ? rows.join('')
    : `<div class="list-empty">${
        state.tab === 'tax'
          ? 'No filings for this tax year yet. Open Overview to generate the checklist.'
          : `No ${state.tab} yet. Click New to add one.`
      }</div>`;

  root.querySelectorAll('.list-item').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.creating = false;
      state.selectedId = Number(btn.dataset.id);
      await showSelectedDetail();
      renderList();
    });
  });
}

function renderTaxOverview() {
  const prep = state.taxPrep;
  if (!prep) {
    $('detail-root').innerHTML = `<div class="detail-empty"><h2>Tax prep</h2><p>Loading…</p></div>`;
    return;
  }
  const { profile, books, franchise, selfEmployment, qbi, records, disclaimer, classification } =
    prep;
  const classOptions = [
    ['smllc_disregarded', 'Single-member LLC (disregarded)'],
    ['multi_partnership', 'Multi-member LLC (partnership)'],
    ['s_corp', 'LLC taxed as S-corporation'],
    ['c_corp', 'LLC taxed as C-corporation'],
  ];

  $('detail-root').innerHTML = detailShell(
    `Texas LLC tax prep · ${books.taxYear}`,
    `<button type="button" class="btn primary" id="tax-profile-save">Save profile</button>`,
    `
      <p class="tax-disclaimer">${escapeHtml(disclaimer)}</p>

      <h3 class="section-title">Entity profile</h3>
      <div class="field-grid">
        <label class="field">Legal / DBA name
          <input id="tax-legal-name" type="text" value="${escapeHtml(profile.legal_name || '')}" />
        </label>
        <label class="field">Tax year
          <input id="tax-profile-year" type="number" min="2020" max="2100" value="${books.taxYear}" />
        </label>
        <label class="field full">Federal classification
          <select id="tax-classification">
            ${classOptions
              .map(
                ([value, label]) =>
                  `<option value="${value}" ${
                    profile.classification === value ? 'selected' : ''
                  }>${label}</option>`
              )
              .join('')}
          </select>
        </label>
        <label class="field checkbox-field"><input id="tax-has-ein" type="checkbox" ${
          profile.has_ein ? 'checked' : ''
        } /> LLC has an EIN (Form SS-4)</label>
        <label class="field checkbox-field"><input id="tax-has-employees" type="checkbox" ${
          profile.has_employees ? 'checked' : ''
        } /> Has employees / W-2 payroll</label>
        <label class="field checkbox-field"><input id="tax-sells-taxable" type="checkbox" ${
          profile.sells_taxable_items ? 'checked' : ''
        } /> Sells Texas taxable goods/services</label>
        <label class="field full">Notes
          <textarea id="tax-notes" rows="2">${escapeHtml(profile.notes || '')}</textarea>
        </label>
      </div>
      <p class="muted">Mapped federal return: ${escapeHtml(classification.federalForm)} (calendar-year due ${escapeHtml(
      classification.federalDue
    )}).</p>

      <h3 class="section-title">Books snapshot (from Invoices + Expenses)</h3>
      <div class="tax-stat-row">
        <div><div class="muted">Invoice revenue</div><strong>${money.format(
          books.invoiceRevenue
        )}</strong><div class="meta">${books.invoiceCount} invoices</div></div>
        <div><div class="muted">Expenses</div><strong>${money.format(
          books.expenseTotal
        )}</strong><div class="meta">${books.expenseCount} expenses</div></div>
        <div><div class="muted">Net (books)</div><strong>${money.format(
          books.netProfit
        )}</strong><div class="meta">Revenue − expenses</div></div>
      </div>

      <h3 class="section-title">Texas franchise tax check</h3>
      <p><strong>${escapeHtml(franchise.status)}</strong></p>
      <p class="muted">No-tax-due threshold: ${money.format(
        franchise.threshold
      )}. ${escapeHtml(franchise.notes)}</p>
      ${
        franchise.ezIllustrativeTax != null
          ? `<p>Illustrative EZ Computation only: ${money.format(
              franchise.ezIllustrativeTax
            )} (0.331% × books revenue).</p>`
          : ''
      }

      <h3 class="section-title">Self-employment tax projection</h3>
      ${
        selfEmployment.applicable
          ? `<div class="tax-stat-row">
              <div><div class="muted">Net earnings (×92.35%)</div><strong>${money.format(
                selfEmployment.netEarnings
              )}</strong></div>
              <div><div class="muted">SE tax estimate</div><strong>${money.format(
                selfEmployment.total
              )}</strong></div>
              <div><div class="muted">½ deductible</div><strong>${money.format(
                selfEmployment.halfDeduction
              )}</strong></div>
            </div>
            <p class="muted">${escapeHtml(selfEmployment.notes)}</p>`
          : `<p class="muted">${escapeHtml(selfEmployment.notes)}</p>`
      }

      <h3 class="section-title">QBI illustration</h3>
      <p>${
        qbi.applicable
          ? `Upper-bound illustration (20% × books net): <strong>${money.format(
              qbi.maxIllustration
            )}</strong>`
          : escapeHtml(qbi.notes)
      }</p>
      ${qbi.applicable ? `<p class="muted">${escapeHtml(qbi.notes)}</p>` : ''}

      <h3 class="section-title">Records tied to this DB</h3>
      <div class="tax-records">
        ${records
          .map(
            (row) => `
          <div class="tax-record">
            <strong>${escapeHtml(row.label)}</strong>
            <div class="meta">${escapeHtml(row.source)}${
              row.count != null ? ` · ${row.count}` : ''
            }${row.amount != null ? ` · ${money.format(row.amount)}` : ''}</div>
            <div class="muted">${escapeHtml(row.detail)}</div>
          </div>`
          )
          .join('')}
      </div>
    `
  );

  $('tax-profile-save').addEventListener('click', async () => {
    try {
      state.taxYear = Number($('tax-profile-year').value) || state.taxYear;
      state.taxPrep = await window.api.tax.updateProfile({
        legal_name: $('tax-legal-name').value,
        classification: $('tax-classification').value,
        tax_year: state.taxYear,
        has_ein: $('tax-has-ein').checked,
        has_employees: $('tax-has-employees').checked,
        sells_taxable_items: $('tax-sells-taxable').checked,
        notes: $('tax-notes').value,
      });
      state.taxFilings = state.taxPrep.filings || [];
      renderToolbar();
      renderList();
      renderTaxOverview();
      await notify('Tax profile saved. Filing checklist refreshed from your classification and books.');
    } catch (error) {
      await notify(`Could not save tax profile: ${error.message}`);
    }
  });
}

function renderTaxFilingDetail(filing) {
  $('detail-root').innerHTML = detailShell(
    filing.title,
    `
      <button type="button" class="btn ghost" id="tax-filing-open">Open</button>
      <button type="button" class="btn ghost" id="tax-filing-na">Not applicable</button>
      <button type="button" class="btn primary" id="tax-filing-done">Mark done</button>
    `,
    `
      <div class="field-grid">
        <div class="field"><span class="muted">Authority</span><strong>${escapeHtml(
          filing.authority
        )}</strong></div>
        <div class="field"><span class="muted">Due</span><strong>${escapeHtml(
          filing.due_date
        )}</strong></div>
        <div class="field"><span class="muted">Form</span><strong>${escapeHtml(
          filing.form_hint || '—'
        )}</strong></div>
        <div class="field"><span class="muted">Status</span><strong class="pill ${escapeHtml(
          filing.status
        )}">${escapeHtml(filing.status)}</strong></div>
        <div class="field full"><span class="muted">What the research says</span>
          <p>${escapeHtml(filing.notes || '')}</p>
        </div>
      </div>
      <p class="tax-disclaimer">Checklist item only — confirm current instructions on IRS.gov / comptroller.texas.gov before filing.</p>
    `
  );

  const setStatus = async (status) => {
    try {
      await window.api.tax.updateFiling(filing.id, status);
      await loadTaxPrep();
      state.selectedId = filing.id;
      renderList();
      const updated = state.taxFilings.find((row) => String(row.id) === String(filing.id));
      if (updated) renderTaxFilingDetail(updated);
    } catch (error) {
      await notify(`Could not update filing: ${error.message}`);
    }
  };

  $('tax-filing-done').addEventListener('click', () => setStatus('done'));
  $('tax-filing-open').addEventListener('click', () => setStatus('open'));
  $('tax-filing-na').addEventListener('click', () => setStatus('na'));
}

function detailShell(title, actionsHtml, bodyHtml) {
  return `
    <div class="detail-card">
      <div class="detail-header">
        <div>
          <h2>${title}</h2>
        </div>
        <div class="detail-actions">${actionsHtml}</div>
      </div>
      ${bodyHtml}
    </div>`;
}

function renderExpenseDetail(expense) {
  const isNew = !expense;
  $('detail-root').innerHTML = detailShell(
    isNew ? 'New expense' : 'Expense details',
    `
      ${isNew ? '' : '<button type="button" class="btn danger" id="detail-delete">Delete</button>'}
      <button type="button" class="btn primary" id="detail-save">Save</button>
    `,
    `
      <div class="field-grid">
        <label class="field">Amount
          <input id="d-amount" type="number" min="0" step="0.01" value="${
            expense?.amount ?? ''
          }" />
        </label>
        <label class="field">Date
          <input id="d-date" type="date" value="${escapeHtml(expense?.date || today())}" />
        </label>
        <label class="field">Category
          <input id="d-category" type="text" list="category-options" value="${escapeHtml(
            expense?.category || 'General'
          )}" />
        </label>
        <label class="field full">Notes
          <textarea id="d-notes" rows="4">${escapeHtml(expense?.notes || '')}</textarea>
        </label>
      </div>
    `
  );

  $('detail-save').addEventListener('click', async () => {
    const payload = {
      amount: Number($('d-amount').value),
      date: $('d-date').value,
      category: $('d-category').value.trim() || 'General',
      notes: $('d-notes').value.trim(),
    };
    if (!payload.date || Number.isNaN(payload.amount)) {
      await notify('Amount and date are required.');
      return;
    }
    const saved = isNew
      ? await window.api.expenses.create(payload)
      : await window.api.expenses.update(expense.id, payload);
    state.creating = false;
    state.selectedId = saved.id;
    await refreshCategories();
    await refreshList();
    await showSelectedDetail();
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

  $('d-amount').focus();
}

async function renderInvoiceDetail(invoice) {
  const isNew = !invoice;
  const clients = await window.api.clients.list({});
  state.clients = clients;
  const items = invoice?.items?.length ? invoice.items : [blankLineItem()];

  $('detail-root').innerHTML = detailShell(
    isNew ? 'New invoice' : `Invoice #${invoice.id}`,
    `
      ${
        isNew
          ? ''
          : '<button type="button" class="btn ghost" id="detail-pdf">PDF</button><button type="button" class="btn danger" id="detail-delete">Delete</button>'
      }
      <button type="button" class="btn primary" id="detail-save">Save</button>
    `,
    `
      <div class="field-grid">
        <label class="field">Saved client
          <select id="d-client-id">
            <option value="">Select a client…</option>
            ${clients
              .map(
                (client) =>
                  `<option value="${client.id}" ${
                    String(invoice?.client_id || '') === String(client.id) ? 'selected' : ''
                  }>${escapeHtml(client.name)}</option>`
              )
              .join('')}
          </select>
        </label>
        <label class="field">Issue date
          <input id="d-date" type="date" value="${escapeHtml(invoice?.issue_date || today())}" />
        </label>
        <label class="field">Status
          <select id="d-status">
            ${['draft', 'sent', 'paid']
              .map(
                (status) =>
                  `<option value="${status}" ${
                    (invoice?.status || 'draft') === status ? 'selected' : ''
                  }>${status}</option>`
              )
              .join('')}
          </select>
        </label>
        <label class="field full">Notes
          <textarea id="d-notes" rows="2">${escapeHtml(invoice?.notes || '')}</textarea>
        </label>
      </div>
      <div id="d-client-preview" class="preview"></div>
      <div class="section-title" style="display:flex;justify-content:space-between;align-items:center;">
        <span>Line items</span>
        <button type="button" class="btn ghost small" id="d-add-line">Add line</button>
      </div>
      <div id="d-lines" class="line-items"></div>
      <p class="invoice-total">Total: <strong id="d-total">$0.00</strong></p>
    `
  );

  function renderLines(current) {
    $('d-lines').innerHTML = current
      .map(
        (item, index) => `
        <div class="line-item" data-index="${index}">
          <input data-field="description" type="text" placeholder="Description" value="${escapeHtml(
            item.description
          )}" />
          <input data-field="quantity" type="number" min="0" step="0.01" value="${item.quantity}" />
          <input data-field="unit_price" type="number" min="0" step="0.01" value="${
            item.unit_price
          }" />
          <button type="button" class="btn small danger" data-remove="${index}">Remove</button>
        </div>`
      )
      .join('');
    updateTotal();
  }

  function readLines() {
    return Array.from(document.querySelectorAll('#d-lines .line-item')).map((row) => ({
      description: row.querySelector('[data-field="description"]').value.trim(),
      quantity: Number(row.querySelector('[data-field="quantity"]').value) || 0,
      unit_price: Number(row.querySelector('[data-field="unit_price"]').value) || 0,
    }));
  }

  function updateTotal() {
    const total = readLines().reduce((sum, item) => sum + item.quantity * item.unit_price, 0);
    $('d-total').textContent = money.format(total);
  }

  function updatePreview() {
    const client = clients.find((row) => String(row.id) === String($('d-client-id').value));
    $('d-client-preview').textContent = client
      ? [client.name, client.contact, client.address].filter(Boolean).join('\n')
      : 'Choose a saved client to fill bill-to details.';
  }

  renderLines(items);
  updatePreview();

  $('d-client-id').addEventListener('change', updatePreview);
  $('d-add-line').addEventListener('click', () => {
    const next = readLines();
    next.push(blankLineItem());
    renderLines(next);
  });
  $('d-lines').addEventListener('input', (event) => {
    if (event.target.matches('input')) updateTotal();
  });
  $('d-lines').addEventListener('click', (event) => {
    const index = event.target.dataset.remove;
    if (index === undefined) return;
    const next = readLines();
    next.splice(Number(index), 1);
    renderLines(next.length ? next : [blankLineItem()]);
  });

  $('detail-save').addEventListener('click', async () => {
    const lines = readLines().filter((item) => item.description);
    if (!$('d-client-id').value) {
      await notify('Select a saved client.');
      return;
    }
    if (!lines.length) {
      await notify('Add at least one line item.');
      return;
    }
    const payload = {
      client_id: Number($('d-client-id').value),
      issue_date: $('d-date').value,
      status: $('d-status').value,
      notes: $('d-notes').value.trim(),
      items: lines,
    };
    const saved = isNew
      ? await window.api.invoices.create(payload)
      : await window.api.invoices.update(invoice.id, payload);
    state.creating = false;
    state.selectedId = saved.id;
    await refreshList();
    await showSelectedDetail();
  });

  if (!isNew) {
    $('detail-pdf').addEventListener('click', async () => {
      try {
        await openInvoicePdfPreview(invoice.id);
      } catch (error) {
        await notify(`Could not preview PDF: ${error.message}`);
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

async function renderClientDetail(client) {
  const isNew = !client;
  let crm = null;
  if (!isNew) {
    crm = await window.api.clients.crm(client.id);
  }

  $('detail-root').innerHTML = detailShell(
    isNew ? 'New client' : escapeHtml(client.name),
    `
      ${isNew ? '' : '<button type="button" class="btn danger" id="detail-delete">Delete</button>'}
      <button type="button" class="btn primary" id="detail-save">Save</button>
    `,
    `
      <div class="field-grid">
        <label class="field">Name
          <input id="d-name" type="text" value="${escapeHtml(client?.name || '')}" />
        </label>
        <label class="field">Contact
          <input id="d-contact" type="text" value="${escapeHtml(client?.contact || '')}" />
        </label>
        <label class="field full">Address
          <textarea id="d-address" rows="2">${escapeHtml(client?.address || '')}</textarea>
        </label>
        <label class="field">Pipeline stage
          <select id="d-pipeline">
            ${['lead', 'qualified', 'proposal', 'active', 'won', 'lost']
              .map(
                (stage) =>
                  `<option value="${stage}" ${
                    (client?.pipeline_stage || 'lead') === stage ? 'selected' : ''
                  }>${stage}</option>`
              )
              .join('')}
          </select>
        </label>
        <label class="field">Profile notes
          <textarea id="d-notes" rows="2">${escapeHtml(client?.notes || '')}</textarea>
        </label>
      </div>
      ${
        isNew
          ? '<p class="muted" style="margin-top:16px;">Save the client to unlock notes, follow-ups, and activity history.</p>'
          : `
        <h3 class="section-title">CRM</h3>
        <div class="crm-columns">
          <div class="crm-box">
            <h3>Add note</h3>
            <textarea id="crm-note-body" rows="3" placeholder="Type a note…"></textarea>
            <button type="button" class="btn primary" id="crm-note-save">Save note</button>
            <div id="crm-notes-list" class="crm-list"></div>
          </div>
          <div class="crm-box">
            <h3>Follow-ups</h3>
            <input id="crm-followup-title" type="text" placeholder="Follow-up title" />
            <input id="crm-followup-due" type="date" value="${today()}" />
            <button type="button" class="btn primary" id="crm-followup-save">Add follow-up</button>
            <div id="crm-followups-list" class="crm-list"></div>
          </div>
          <div class="crm-box">
            <h3>Log activity</h3>
            <select id="crm-activity-type">
              <option value="call">Call</option>
              <option value="email">Email</option>
              <option value="meeting">Meeting</option>
              <option value="other">Other</option>
            </select>
            <input id="crm-activity-summary" type="text" placeholder="What happened?" />
            <button type="button" class="btn primary" id="crm-activity-save">Log activity</button>
            <div id="crm-activities-list" class="crm-list"></div>
          </div>
        </div>`
      }
    `
  );

  function fillCrmLists(data) {
    $('crm-notes-list').innerHTML =
      (data.notes_timeline || [])
        .map(
          (note) => `
        <div class="crm-item">
          <div>${escapeHtml(note.body)}</div>
          <div class="meta">${escapeHtml(note.created_at)}</div>
        </div>`
        )
        .join('') || '<p class="muted">No notes yet.</p>';

    $('crm-followups-list').innerHTML =
      (data.followups || [])
        .map(
          (item) => `
        <div class="crm-item">
          <strong>${escapeHtml(item.title)}</strong>
          <div class="meta">Due ${escapeHtml(item.due_date)} · ${escapeHtml(item.status)}</div>
          ${
            item.status === 'open'
              ? `<button type="button" class="btn small ghost" data-complete-followup="${item.id}">Mark done</button>`
              : ''
          }
        </div>`
        )
        .join('') || '<p class="muted">No follow-ups yet.</p>';

    $('crm-activities-list').innerHTML =
      (data.activities || [])
        .map(
          (item) => `
        <div class="crm-item">
          <strong>${escapeHtml(item.activity_type)}</strong>
          <div>${escapeHtml(item.summary || '—')}</div>
          <div class="meta">${escapeHtml(item.created_at)}</div>
        </div>`
        )
        .join('') || '<p class="muted">No activity yet.</p>';
  }

  $('detail-save').addEventListener('click', async () => {
    const payload = {
      name: $('d-name').value.trim(),
      contact: $('d-contact').value.trim(),
      address: $('d-address').value.trim(),
      pipeline_stage: $('d-pipeline').value,
      notes: $('d-notes').value.trim(),
    };
    if (!payload.name) {
      await notify('Client name is required.');
      return;
    }
    const saved = isNew
      ? await window.api.clients.create(payload)
      : await window.api.clients.update(client.id, payload);
    state.creating = false;
    state.selectedId = saved.id;
    await refreshList();
    await showSelectedDetail();
  });

  if (!isNew) {
    fillCrmLists(crm);

    $('crm-note-save').addEventListener('click', async () => {
      const body = $('crm-note-body').value.trim();
      if (!body) {
        await notify('Enter a note.');
        return;
      }
      await window.api.clients.addNote(client.id, body);
      $('crm-note-body').value = '';
      const updated = await window.api.clients.crm(client.id);
      fillCrmLists(updated);
      await refreshList({ keepSelection: true });
    });

    $('crm-followup-save').addEventListener('click', async () => {
      const title = $('crm-followup-title').value.trim();
      const due_date = $('crm-followup-due').value;
      if (!title || !due_date) {
        await notify('Enter a follow-up title and due date.');
        return;
      }
      await window.api.clients.addFollowup(client.id, { title, due_date });
      $('crm-followup-title').value = '';
      $('crm-followup-due').value = today();
      const updated = await window.api.clients.crm(client.id);
      fillCrmLists(updated);
      await refreshList({ keepSelection: true });
    });

    $('crm-activity-save').addEventListener('click', async () => {
      const summary = $('crm-activity-summary').value.trim();
      if (!summary) {
        await notify('Enter an activity summary.');
        return;
      }
      await window.api.clients.addActivity(client.id, {
        activity_type: $('crm-activity-type').value,
        summary,
      });
      $('crm-activity-summary').value = '';
      const updated = await window.api.clients.crm(client.id);
      fillCrmLists(updated);
    });

    $('crm-followups-list').addEventListener('click', async (event) => {
      const id = event.target.dataset.completeFollowup;
      if (!id) return;
      await window.api.clients.completeFollowup(Number(id));
      const updated = await window.api.clients.crm(client.id);
      fillCrmLists(updated);
      await refreshList({ keepSelection: true });
    });

    $('detail-delete').addEventListener('click', async () => {
      if (
        !(await askConfirm(
          'Delete this client? Existing invoices keep the saved client name.'
        ))
      ) {
        return;
      }
      await window.api.clients.delete(client.id);
      state.selectedId = null;
      await refreshList();
      showEmptyDetail();
    });

    $('crm-note-body').focus();
  } else {
    $('d-name').focus();
  }
}

function showEmptyDetail() {
  state.selectedRecord = null;
  $('detail-root').innerHTML = `
    <div class="detail-empty">
      <h2>Select a record</h2>
      <p>Choose an item on the left, or click New to create one.</p>
    </div>`;
}

async function showSelectedDetail() {
  if (state.tab === 'tax') {
    if (!state.selectedId) return renderTaxOverview();
    const filing = state.taxFilings.find((row) => String(row.id) === String(state.selectedId));
    if (!filing) return renderTaxOverview();
    state.selectedRecord = filing;
    return renderTaxFilingDetail(filing);
  }

  if (state.creating) {
    if (state.tab === 'expenses') return renderExpenseDetail(null);
    if (state.tab === 'invoices') return renderInvoiceDetail(null);
    return renderClientDetail(null);
  }

  if (!state.selectedId) {
    showEmptyDetail();
    return;
  }

  if (state.tab === 'expenses') {
    const expense =
      state.expenses.find((row) => String(row.id) === String(state.selectedId)) ||
      (await window.api.expenses.list({})).find(
        (row) => String(row.id) === String(state.selectedId)
      );
    if (!expense) return showEmptyDetail();
    state.selectedRecord = expense;
    return renderExpenseDetail(expense);
  }

  if (state.tab === 'invoices') {
    const invoice = await window.api.invoices.get(state.selectedId);
    if (!invoice) return showEmptyDetail();
    state.selectedRecord = invoice;
    return renderInvoiceDetail(invoice);
  }

  const client = await window.api.clients.get(state.selectedId);
  if (!client) return showEmptyDetail();
  state.selectedRecord = client;
  return renderClientDetail(client);
}

async function refreshList({ keepSelection = false } = {}) {
  if (state.tab === 'expenses') {
    state.expenses = await window.api.expenses.list(state.expenseFilters);
  } else if (state.tab === 'invoices') {
    state.invoices = await window.api.invoices.list(state.invoiceFilters);
  } else if (state.tab === 'tax') {
    await loadTaxPrep();
  } else {
    state.clients = await window.api.clients.list(state.clientFilters);
  }

  if (!keepSelection) {
    // keep current selection if still present
  } else if (state.selectedId) {
    const exists =
      state.tab === 'expenses'
        ? state.expenses.some((row) => String(row.id) === String(state.selectedId))
        : state.tab === 'invoices'
          ? state.invoices.some((row) => String(row.id) === String(state.selectedId))
          : state.tab === 'tax'
            ? state.taxFilings.some((row) => String(row.id) === String(state.selectedId))
            : state.clients.some((row) => String(row.id) === String(state.selectedId));
    if (!exists) {
      state.selectedId = null;
      state.creating = false;
      if (state.tab === 'tax') renderTaxOverview();
      else showEmptyDetail();
    }
  }

  renderList();
  await refreshFollowupBanner();
}

async function switchTab(tab) {
  state.tab = tab;
  state.creating = false;
  state.selectedId = null;
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tab);
  });
  const newBtn = $('btn-new');
  if (tab === 'tax') {
    newBtn.classList.add('hidden');
  } else {
    newBtn.classList.remove('hidden');
    newBtn.textContent =
      tab === 'expenses' ? 'New expense' : tab === 'invoices' ? 'New invoice' : 'New client';
  }
  renderToolbar();
  await refreshList();
  if (tab === 'tax') renderTaxOverview();
  else showEmptyDetail();
}

function wireEvents() {
  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('btn-export').addEventListener('click', exportExcelWorkbook);
  $('btn-new').addEventListener('click', async () => {
    if (state.tab === 'tax') return;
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
  await refreshCategories();
  await switchTab('expenses');
}

boot().catch((error) => {
  console.error(error);
  notify(`Failed to start Ledger Local: ${error.message}`);
});
