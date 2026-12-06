window.installContractsUi = function installContractsUi(app) {
  const { $, escapeHtml, money, notify, askConfirm, refreshList, focusTab } = app;
  const TYPES = [
    ['msa', 'MSA'],
    ['sow', 'SOW'],
    ['retainer', 'Retainer'],
    ['nda', 'NDA'],
    ['amendment', 'Amendment'],
  ];
  const STATUSES = ['draft', 'sent', 'negotiating', 'signed', 'active', 'expired', 'terminated'];

  function form(contract) {
    return `<div class="field-grid" id="contract-form">
      <label class="field">Type<select id="k-type">${TYPES.map(([v, l]) => `<option value="${v}" ${contract?.type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <label class="field">Value<input id="k-value" type="number" min="0" step="0.01" value="${contract?.value || 0}" /></label>
      <label class="field">Effective<input id="k-start" type="date" value="${escapeHtml(contract?.effective_date || '')}" /></label>
      <label class="field">End<input id="k-end" type="date" value="${escapeHtml(contract?.end_date || '')}" /></label>
      <label class="field">Renewal<input id="k-renew" type="date" value="${escapeHtml(contract?.renewal_date || '')}" /></label>
      <label class="field">Notice days<input id="k-notice" type="number" min="0" step="1" value="${contract?.notice_period_days ?? 30}" /></label>
      <label class="field">Payment terms<input id="k-terms" value="${escapeHtml(contract?.payment_terms || '')}" /></label>
      <label class="field checkbox-field"><input id="k-renews" type="checkbox" ${contract?.auto_renew ? 'checked' : ''}/> Auto renew</label>
      <label class="field full">Notes<textarea id="k-notes" rows="2">${escapeHtml(contract?.notes || '')}</textarea></label>
    </div>`;
  }

  function readForm() {
    return {
      type: $('k-type').value,
      value: Number($('k-value').value || 0),
      effective_date: $('k-start').value,
      end_date: $('k-end').value,
      renewal_date: $('k-renew').value,
      notice_period_days: Number($('k-notice').value || 0),
      payment_terms: $('k-terms').value,
      auto_renew: $('k-renews').checked,
      notes: $('k-notes').value,
    };
  }

  async function mount(row) {
    const root = $('customer-pane-contracts');
    if (!root) return;
    if (!row) {
      root.innerHTML = '<p class="muted">Save the customer before adding a contract.</p>';
      return;
    }
    const contracts = await window.api.contracts.list({ customer_id: row.id });
    const reminders = (await window.api.contracts.reminders()).filter((item) => Number(item.customer_id) === Number(row.id));
    const cards = contracts.length
      ? contracts
          .map(
            (contract) => `<div class="record-card">
              <strong>${escapeHtml(contract.type.toUpperCase())}</strong>
              <span class="pill">${escapeHtml(contract.status)}</span>
              <div class="meta">${money.format(contract.value || 0)} · renews ${escapeHtml(contract.renewal_date || contract.end_date || '—')} · notice ${contract.notice_period_days} days</div>
              <div class="detail-actions">
                <button type="button" class="btn ghost" data-contract-edit="${contract.id}">Edit</button>
                <button type="button" class="btn ghost" data-contract-pdf="${contract.id}">Summary PDF</button>
              </div>
            </div>`
          )
          .join('')
      : '<p class="muted">No contracts on this customer yet.</p>';
    const reminderHtml = reminders.length
      ? reminders
          .map(
            (item) =>
              `<div class="alert-banner warn">${escapeHtml(item.customer_name)} ${escapeHtml(item.type)} is inside ${item.window_days} days of renewal.
                <button type="button" class="btn ghost" data-dismiss-reminder="${item.id}">Dismiss</button></div>`
          )
          .join('')
      : '';
    root.innerHTML = `${reminderHtml}
      <div class="activity-list">${cards}</div>
      <button type="button" class="btn ghost" id="contract-new">New contract</button>
      <div id="contract-editor"></div>`;
    $('contract-new').addEventListener('click', () => {
      $('contract-editor').innerHTML = `${form(null)}<button type="button" class="btn primary" id="contract-save">Save contract</button>`;
      $('contract-save').addEventListener('click', async () => {
        try {
          await window.api.contracts.create({ ...readForm(), customer_id: row.id, status: 'draft' });
          await mount(row);
        } catch (error) {
          await notify(error.message);
        }
      });
    });
    root.querySelectorAll('[data-contract-edit]').forEach((button) => {
      button.addEventListener('click', async () => {
        const contract = contracts.find((item) => String(item.id) === button.dataset.contractEdit);
        $('contract-editor').innerHTML = `${form(contract)}
          <label class="field">Status<select id="k-status">${STATUSES.map((status) => `<option value="${status}" ${contract.status === status ? 'selected' : ''}>${status}</option>`).join('')}</select></label>
          <button type="button" class="btn primary" id="contract-save">Save contract</button>
          <button type="button" class="btn danger" id="contract-delete">Delete</button>`;
        $('contract-save').addEventListener('click', async () => {
          try {
            await window.api.contracts.update(contract.id, readForm());
            if ($('k-status').value !== contract.status) await window.api.contracts.setStatus(contract.id, $('k-status').value);
            await mount(row);
          } catch (error) {
            await notify(error.message);
          }
        });
        $('contract-delete').addEventListener('click', async () => {
          if (!(await askConfirm('Delete this contract record?'))) return;
          await window.api.contracts.delete(contract.id);
          await mount(row);
        });
      });
    });
    root.querySelectorAll('[data-contract-pdf]').forEach((button) => {
      button.addEventListener('click', async () => {
        try {
          const saved = await window.api.contracts.savePdf(Number(button.dataset.contractPdf));
          if (!saved.canceled) await notify(`Contract summary saved to:\n${saved.path}`);
        } catch (error) {
          await notify(error.message);
        }
      });
    });
    root.querySelectorAll('[data-dismiss-reminder]').forEach((button) => {
      button.addEventListener('click', async () => {
        await window.api.contracts.dismiss(Number(button.dataset.dismissReminder));
        await mount(row);
      });
    });
  }

  window.contractsUi = {
    mount,
    async createFromDeal(deal) {
      const saved = await window.api.contracts.create({
        customer_id: deal.customer_id,
        deal_id: deal.id,
        type: 'msa',
        status: 'draft',
        value: deal.estimated_value || 0,
        renewal_date: deal.expected_close || '',
      });
      await notify(`Draft contract #${saved.id} is on the customer.`);
      await refreshList({ keepSelection: true });
      if (focusTab) await focusTab('customers', deal.customer_id);
      return saved;
    },
  };
};
