window.installClientWorkUi = function installClientWorkUi(app) {
  const { state, $, escapeHtml, detailShell, money, today, notify, askConfirm, refreshList, showSelectedDetail, renderList, focusTab } = app;
  const TYPE_LABELS = {
    retainer: 'Retainer',
    fixed_fee: 'Fixed fee',
    time_materials: 'Time & materials',
  };

  function workTabs() {
    return state.tab === 'work' || state.tab === 'work-time' || state.tab === 'work-team' || state.tab === 'work-profit';
  }

  function customerOptions(selected) {
    return (state.customers || [])
      .map(
        (customer) =>
          `<option value="${customer.id}" ${String(selected) === String(customer.id) ? 'selected' : ''}>${escapeHtml(customer.name)}</option>`
      )
      .join('');
  }

  function memberOptions(selected) {
    return (state.members || [])
      .filter((member) => member.is_active || String(member.id) === String(selected))
      .map(
        (member) =>
          `<option value="${member.id}" ${String(selected) === String(member.id) ? 'selected' : ''}>${escapeHtml(member.name)} · ${money.format(member.bill_rate)} / ${money.format(member.cost_rate)}</option>`
      )
      .join('');
  }

  function engagementOptions(customerId, selected) {
    return (state.engagements || [])
      .filter((engagement) => !customerId || String(engagement.customer_id) === String(customerId))
      .map(
        (engagement) =>
          `<option value="${engagement.id}" ${String(selected) === String(engagement.id) ? 'selected' : ''}>${escapeHtml(engagement.name)}</option>`
      )
      .join('');
  }

  function burnHtml(row) {
    const width = Math.max(0, Math.min(100, Number(row.consumed_percent) || 0));
    const level = row.alert === 'high' ? 'high' : row.alert === 'warn' ? 'warn' : '';
    return `<div class="burn">
      <div class="burn-track"><div class="burn-fill ${level}" style="width:${width}%"></div></div>
      <div class="muted">${width}% of budget used${row.alert === 'high' ? ' · over the high alert' : row.alert === 'warn' ? ' · past the warning' : ''}</div>
    </div>`;
  }

  function engagementForm(row) {
    const preset = row?.customer_id || state.workCustomerId || '';
    return `<div class="field-grid">
      <label class="field">Customer<select id="eng-customer" ${row ? 'disabled' : ''}>${customerOptions(preset)}</select></label>
      <label class="field">Name<input id="eng-name" value="${escapeHtml(row?.name || '')}" /></label>
      <label class="field">Type<select id="eng-type">
        ${['retainer', 'fixed_fee', 'time_materials'].map((type) => `<option value="${type}" ${row?.engagement_type === type ? 'selected' : ''}>${TYPE_LABELS[type]}</option>`).join('')}
      </select></label>
      <label class="field">Status<select id="eng-status">
        ${['active', 'paused', 'closed'].map((status) => `<option value="${status}" ${(row?.status || 'active') === status ? 'selected' : ''}>${status}</option>`).join('')}
      </select></label>
      <label class="field">Start<input id="eng-start" type="date" value="${escapeHtml(row?.start_date || today())}" /></label>
      <label class="field">End<input id="eng-end" type="date" value="${escapeHtml(row?.end_date || '')}" /></label>
      <label class="field">Budget hours<input id="eng-hours" type="number" min="0" step="0.25" value="${row?.budget_hours || 0}" /></label>
      <label class="field">Budget amount<input id="eng-budget" type="number" min="0" step="0.01" value="${row?.budget_amount || 0}" /></label>
      <label class="field">Bill rate<input id="eng-rate" type="number" min="0" step="0.01" value="${row?.bill_rate || 0}" /></label>
      <label class="field">SOW reference<input id="eng-sow" value="${escapeHtml(row?.sow_reference || '')}" /></label>
      <label class="field">Monthly retainer<input id="eng-monthly" type="number" min="0" step="0.01" value="${row?.monthly_amount || 0}" /></label>
      <label class="field">Included hours<input id="eng-included" type="number" min="0" step="0.25" value="${row?.included_hours || 0}" /></label>
      <label class="field">Billing cadence<select id="eng-cadence">
        ${['monthly', 'quarterly', 'annual', 'milestone'].map((cadence) => `<option value="${cadence}" ${(row?.billing_cadence || 'monthly') === cadence ? 'selected' : ''}>${cadence}</option>`).join('')}
      </select></label>
      <label class="field">Renewal<input id="eng-renewal" type="date" value="${escapeHtml(row?.renewal_date || '')}" /></label>
      <label class="field">Warn at %<input id="eng-warn" type="number" min="0" max="100" step="1" value="${row?.alert_warn_pct ?? 75}" /></label>
      <label class="field">High alert %<input id="eng-high" type="number" min="0" max="100" step="1" value="${row?.alert_high_pct ?? 90}" /></label>
      <label class="field full">Scope<textarea id="eng-scope" rows="2">${escapeHtml(row?.scope_description || '')}</textarea></label>
      <label class="field full">Next action<input id="eng-next" value="${escapeHtml(row?.next_action || '')}" /></label>
      <label class="field full">Notes<textarea id="eng-notes" rows="2">${escapeHtml(row?.notes || '')}</textarea></label>
    </div>`;
  }

  function readEngagementForm() {
    return {
      customer_id: Number($('eng-customer').value),
      name: $('eng-name').value.trim(),
      engagement_type: $('eng-type').value,
      status: $('eng-status').value,
      start_date: $('eng-start').value,
      end_date: $('eng-end').value,
      budget_hours: Number($('eng-hours').value || 0),
      budget_amount: Number($('eng-budget').value || 0),
      bill_rate: Number($('eng-rate').value || 0),
      sow_reference: $('eng-sow').value.trim(),
      monthly_amount: Number($('eng-monthly').value || 0),
      included_hours: Number($('eng-included').value || 0),
      scope_description: $('eng-scope').value.trim(),
      billing_cadence: $('eng-cadence').value,
      renewal_date: $('eng-renewal').value,
      alert_warn_pct: Number($('eng-warn').value || 0),
      alert_high_pct: Number($('eng-high').value || 0),
      next_action: $('eng-next').value.trim(),
      notes: $('eng-notes').value.trim(),
    };
  }

  async function renderEngagementDetail(row) {
    if (!row) {
      $('detail-root').innerHTML = detailShell(
        'New engagement',
        `<button type="button" class="btn primary" id="eng-save">Save</button>`,
        `<p class="muted">A project, retainer, or time-and-materials job stays on the customer account.</p>${engagementForm(null)}`
      );
      $('eng-save').addEventListener('click', async () => {
        try {
          const saved = await window.api.clientWork.engagements.create(readEngagementForm());
          state.creating = false;
          state.workCustomerId = null;
          state.selectedId = saved.id;
          await refreshList();
          await showSelectedDetail();
        } catch (error) {
          await notify(error.message);
        }
      });
      return;
    }
    const economics = row.economics || {};
    $('detail-root').innerHTML = detailShell(
      escapeHtml(row.name),
      `<button type="button" class="btn primary" id="eng-save">Save</button>
       <button type="button" class="btn danger" id="eng-delete">Delete</button>`,
      `<p class="muted">${escapeHtml(row.customer_name)} · ${escapeHtml(TYPE_LABELS[row.engagement_type] || row.engagement_type)} · <span class="pill ${escapeHtml(row.status)}">${escapeHtml(row.status)}</span></p>
       ${burnHtml(row)}
       <div class="stat-row">
         <div><div class="muted">Deferred retainer</div><strong>${money.format(row.deferred_balance || 0)}</strong></div>
         <div><div class="muted">Unbilled approved time</div><strong>${money.format(row.unbilled_amount || 0)}</strong></div>
         <div><div class="muted">Estimated margin YTD</div><strong>${money.format(economics.estimated_margin || 0)}</strong></div>
       </div>
       <p class="muted">This period ${row.period_hours || 0} h / ${money.format(row.period_amount || 0)} · lifetime ${row.lifetime_hours || 0} h · delivery cost ${money.format(row.lifetime_cost || 0)}. Labor cost uses team cost rates and is an estimate, separate from payroll journals.</p>
       ${row.next_action ? `<p><strong>Next:</strong> ${escapeHtml(row.next_action)}</p>` : ''}
       ${engagementForm(row)}
       <h3 class="section-title">Tasks</h3>
       <div id="task-list" class="activity-list"></div>
       <div class="field-grid">
         <label class="field full">New task<input id="task-desc" placeholder="Deliverable" /></label>
         <label class="field">Assignee<input id="task-who" /></label>
         <label class="field">Estimated hours<input id="task-hours" type="number" min="0" step="0.25" value="0" /></label>
         <label class="field">Billable<select id="task-bill"><option value="1">Billable</option><option value="0">Non-billable</option></select></label>
       </div>
       <button type="button" class="btn ghost" id="task-add">Add task</button>
       <h3 class="section-title">Billing</h3>
       <div class="work-actions">
         <button type="button" class="btn ghost" id="act-time">Draft time invoice</button>
         <button type="button" class="btn ghost" id="act-fixed">Draft fixed fee</button>
         <button type="button" class="btn ghost" id="act-retainer">Draft retainer</button>
         <button type="button" class="btn ghost" id="act-pass">Add pass-through</button>
       </div>
       <div class="field-grid">
         <label class="field">Retainer amount<input id="ret-amount" type="number" min="0" step="0.01" value="${row.monthly_amount || 0}" /></label>
         <label class="field">Retainer action<select id="ret-mode"><option value="auto">Auto</option><option value="draw">Draw prepaid cash</option><option value="bill">Bill, hold as deferred</option></select></label>
         <label class="field">Advance received<input id="ret-receipt" type="number" min="0" step="0.01" /></label>
         <label class="field">Recognize deferred<input id="ret-recognize" type="number" min="0" step="0.01" /></label>
         <label class="field">Pass-through cost<input id="pass-amount" type="number" min="0" step="0.01" /></label>
         <label class="field">Markup %<input id="pass-markup" type="number" min="0" step="0.1" value="0" /></label>
         <label class="field full">Pass-through note<input id="pass-note" placeholder="Media, freelancer, production" /></label>
       </div>
       <div class="work-actions">
         <button type="button" class="btn ghost" id="act-receipt">Record advance</button>
         <button type="button" class="btn ghost" id="act-recognize">Recognize revenue</button>
         <button type="button" class="btn ghost" id="act-pass-save">Save pass-through</button>
       </div>`
    );
    const tasks = row.tasks || [];
    $('task-list').innerHTML = tasks.length
      ? tasks
          .map(
            (task) => `<div class="record-card activity-card">
              <div><strong>${escapeHtml(task.description)}</strong>
                <div class="meta">${escapeHtml(task.assignee || 'Unassigned')} · ${task.estimated_hours} h · ${task.billable ? 'billable' : 'non-billable'} · ${escapeHtml(task.status)}</div>
              </div>
              <button type="button" class="btn ghost" data-task-done="${task.id}">${task.status === 'done' ? 'Reopen' : 'Done'}</button>
            </div>`
          )
          .join('')
      : '<p class="muted">No tasks yet.</p>';
    $('task-list').addEventListener('click', async (event) => {
      const id = event.target.dataset.taskDone;
      if (!id) return;
      const task = tasks.find((item) => String(item.id) === String(id));
      try {
        await window.api.clientWork.tasks.update(Number(id), { status: task.status === 'done' ? 'open' : 'done' });
        state.selectedId = row.id;
        await refreshList();
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
    $('task-add').addEventListener('click', async () => {
      try {
        await window.api.clientWork.tasks.create({
          engagement_id: row.id,
          customer_id: row.customer_id,
          description: $('task-desc').value.trim(),
          assignee: $('task-who').value.trim(),
          estimated_hours: Number($('task-hours').value || 0),
          billable: $('task-bill').value === '1',
        });
        await refreshList();
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
    $('eng-save').addEventListener('click', async () => {
      try {
        await window.api.clientWork.engagements.update(row.id, readEngagementForm());
        await refreshList();
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
    $('eng-delete').addEventListener('click', async () => {
      if (!(await askConfirm('Delete this engagement?'))) return;
      await window.api.clientWork.engagements.delete(row.id);
      state.selectedId = null;
      await refreshList();
      await showSelectedDetail();
    });
    async function draft(payload) {
      const result = await window.api.clientWork.draftInvoice({
        customer_id: row.customer_id,
        engagement_id: row.id,
        ...payload,
      });
      await notify(`Draft invoice #${result.invoice.id} is ready on the Invoices tab.`);
      await refreshList();
      await showSelectedDetail();
    }
    $('act-time').addEventListener('click', async () => {
      try {
        await draft({ include_time: true });
      } catch (error) {
        await notify(error.message);
      }
    });
    $('act-fixed').addEventListener('click', async () => {
      try {
        await draft({ include_fixed: true, fixed_amount: Number($('eng-budget').value || row.budget_amount || 0) });
      } catch (error) {
        await notify(error.message);
      }
    });
    $('act-retainer').addEventListener('click', async () => {
      try {
        await draft({
          include_retainer: true,
          retainer_amount: Number($('ret-amount').value || 0),
          retainer_mode: $('ret-mode').value,
        });
      } catch (error) {
        await notify(error.message);
      }
    });
    $('act-receipt').addEventListener('click', async () => {
      try {
        const saved = await window.api.clientWork.receipt({
          customer_id: row.customer_id,
          engagement_id: row.id,
          amount: Number($('ret-receipt').value || 0),
        });
        await notify(`Advance recorded. Deferred balance ${money.format(saved.deferred_balance)}.`);
        await refreshList();
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
    $('act-recognize').addEventListener('click', async () => {
      try {
        const saved = await window.api.clientWork.recognize({
          customer_id: row.customer_id,
          engagement_id: row.id,
          amount: Number($('ret-recognize').value || 0),
        });
        await notify(`Recognized ${money.format(saved.amount)}. Deferred balance ${money.format(saved.deferred_balance)}.`);
        await refreshList();
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
    $('act-pass-save').addEventListener('click', async () => {
      try {
        await window.api.clientWork.passThrough({
          customer_id: row.customer_id,
          engagement_id: row.id,
          amount: Number($('pass-amount').value || 0),
          markup_percent: Number($('pass-markup').value || 0),
          notes: $('pass-note').value.trim(),
        });
        await notify('Pass-through cost posted to cost of goods and tagged to this customer.');
        await refreshList();
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
    $('act-pass').addEventListener('click', async () => {
      try {
        await draft({ include_passthrough: true });
      } catch (error) {
        await notify(error.message);
      }
    });
  }

  function timeForm(customerId, engagementId) {
    return `<div class="field-grid">
      <label class="field">Customer<select id="time-customer">${customerOptions(customerId)}</select></label>
      <label class="field">Project<select id="time-engagement">${engagementOptions(customerId, engagementId)}</select></label>
      <label class="field">Teammate<select id="time-member"><option value="">Unassigned</option>${memberOptions('')}</select></label>
      <label class="field">Date<input id="time-date" type="date" value="${today()}" /></label>
      <label class="field">Hours<input id="time-hours" type="number" min="0.01" max="24" step="0.25" /></label>
      <label class="field">Billable<select id="time-billable"><option value="">Choose</option><option value="1">Billable</option><option value="0">Non-billable</option></select></label>
      <label class="field full">Description<input id="time-desc" placeholder="What was done" /></label>
    </div>
    <div class="work-actions">
      <button type="button" class="btn primary" id="time-save">Save time</button>
      <button type="button" class="btn ghost" id="time-start">Start timer</button>
    </div>`;
  }

  async function renderTimeDetail() {
    const running = await window.api.clientWork.time.running();
    const selected = (state.timeEntries || []).find((entry) => String(entry.id) === String(state.selectedId));
    const banner = running
      ? `<div class="alert-banner warn">Timer running for ${escapeHtml(running.customer_name)} · ${escapeHtml(running.engagement_name)} since ${escapeHtml(running.timer_started_at)}.
         <button type="button" class="btn ghost" id="time-stop">Stop</button></div>`
      : '';
    if (selected && !state.creating) {
      $('detail-root').innerHTML = detailShell(
        escapeHtml(selected.description || 'Time entry'),
        `${selected.status === 'draft' && !selected.running ? '<button type="button" class="btn primary" id="time-approve">Approve</button>' : ''}
         ${selected.invoice_id ? '' : '<button type="button" class="btn danger" id="time-delete">Remove</button>'}`,
        `${banner}<p class="muted">${escapeHtml(selected.customer_name)} · ${escapeHtml(selected.engagement_name)} · ${escapeHtml(selected.work_date)}</p>
         <div class="stat-row">
           <div><div class="muted">Hours</div><strong>${selected.hours}</strong></div>
           <div><div class="muted">${selected.billable ? 'Billable' : 'Non-billable'}</div><strong>${money.format(selected.amount || 0)}</strong></div>
           <div><div class="muted">Cost</div><strong>${money.format(selected.cost_amount || 0)}</strong></div>
         </div>
         <p class="muted">${escapeHtml(selected.member_name || 'No teammate')} · ${escapeHtml(selected.status)}${selected.invoice_id ? ` · invoice #${selected.invoice_id}` : ''}</p>`
      );
    } else {
      $('detail-root').innerHTML = detailShell(
        'Log time',
        '',
        `${banner}<p class="muted">Every entry needs a customer, a project, and a billable or non-billable choice.</p>${timeForm(state.workCustomerId || '', '')}`
      );
      $('time-customer').addEventListener('change', () => {
        $('time-engagement').innerHTML = engagementOptions($('time-customer').value, '');
      });
      $('time-save').addEventListener('click', async () => {
        try {
          const saved = await window.api.clientWork.time.create({
            customer_id: Number($('time-customer').value),
            engagement_id: Number($('time-engagement').value),
            member_id: $('time-member').value || null,
            work_date: $('time-date').value,
            hours: Number($('time-hours').value),
            billable: $('time-billable').value === '' ? '' : $('time-billable').value === '1',
            description: $('time-desc').value.trim(),
          });
          state.creating = false;
          state.selectedId = saved.id;
          await refreshList();
          await showSelectedDetail();
        } catch (error) {
          await notify(error.message);
        }
      });
      $('time-start').addEventListener('click', async () => {
        try {
          const saved = await window.api.clientWork.time.start({
            customer_id: Number($('time-customer').value),
            engagement_id: Number($('time-engagement').value),
            member_id: $('time-member').value || null,
            billable: $('time-billable').value === '' ? '' : $('time-billable').value === '1',
            description: $('time-desc').value.trim(),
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
    $('time-stop')?.addEventListener('click', async () => {
      try {
        const saved = await window.api.clientWork.time.stop(running.id);
        state.selectedId = saved.id;
        state.creating = false;
        await refreshList();
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
    $('time-approve')?.addEventListener('click', async () => {
      try {
        await window.api.clientWork.time.approve({ id: selected.id });
        await refreshList();
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
    $('time-delete')?.addEventListener('click', async () => {
      if (!(await askConfirm('Remove this time entry?'))) return;
      await window.api.clientWork.time.delete(selected.id);
      state.selectedId = null;
      await refreshList();
      await showSelectedDetail();
    });
  }

  function memberForm(row) {
    return `<div class="field-grid">
      <label class="field">Name<input id="mem-name" value="${escapeHtml(row?.name || '')}" /></label>
      <label class="field">Role<input id="mem-role" value="${escapeHtml(row?.role || '')}" /></label>
      <label class="field">Bill rate<input id="mem-bill" type="number" min="0" step="0.01" value="${row?.bill_rate || 0}" /></label>
      <label class="field">Cost rate<input id="mem-cost" type="number" min="0" step="0.01" value="${row?.cost_rate || 0}" /></label>
      <label class="field checkbox-field"><input id="mem-active" type="checkbox" ${row?.is_active === false ? '' : 'checked'}/> Active</label>
    </div>
    <p class="muted">Cost rate is the delivery cost used for estimated margin. Bill rate is the default charge on time entries.</p>`;
  }

  async function renderMemberDetail(row) {
    $('detail-root').innerHTML = detailShell(
      row ? escapeHtml(row.name) : 'New teammate',
      `<button type="button" class="btn primary" id="mem-save">Save</button>${row ? '<button type="button" class="btn danger" id="mem-delete">Delete</button>' : ''}`,
      memberForm(row)
    );
    $('mem-save').addEventListener('click', async () => {
      try {
        const payload = {
          name: $('mem-name').value.trim(),
          role: $('mem-role').value.trim(),
          bill_rate: Number($('mem-bill').value || 0),
          cost_rate: Number($('mem-cost').value || 0),
          is_active: $('mem-active').checked,
        };
        const saved = row
          ? await window.api.clientWork.members.update(row.id, payload)
          : await window.api.clientWork.members.create(payload);
        state.creating = false;
        state.selectedId = saved.id;
        await refreshList();
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
    $('mem-delete')?.addEventListener('click', async () => {
      if (!(await askConfirm('Delete this teammate?'))) return;
      await window.api.clientWork.members.delete(row.id);
      state.selectedId = null;
      await refreshList();
      await showSelectedDetail();
    });
  }

  function renderProfit(report) {
    const customers = report?.customers || [];
    const engagements = report?.engagements || [];
    const customerRows = customers.length
      ? customers
          .map((row) => {
            const econ = row.economics;
            return `<tr><td>${escapeHtml(row.customer_name)}</td><td class="num">${money.format(econ.billed_revenue)}</td><td class="num">${money.format(econ.delivery_cost)}</td><td class="num">${money.format(econ.estimated_margin)}</td><td class="num">${money.format(econ.outstanding)}</td></tr>`;
          })
          .join('')
      : '<tr><td colspan="5">No client work yet.</td></tr>';
    const engagementRows = engagements.length
      ? engagements
          .map((row) => {
            const econ = row.economics;
            return `<tr><td>${escapeHtml(row.customer_name)}</td><td>${escapeHtml(row.name)}</td><td class="num">${money.format(econ.billed_revenue)}</td><td class="num">${money.format(econ.labor_cost)}</td><td class="num">${money.format(econ.passthrough_cost)}</td><td class="num">${money.format(econ.estimated_margin)}</td></tr>`;
          })
          .join('')
      : '<tr><td colspan="6">No engagements yet.</td></tr>';
    $('detail-root').innerHTML = detailShell(
      `Client profit · ${report?.year || state.year}`,
      '',
      `<p class="muted">Revenue is invoiced work plus retainer amounts moved out of deferred revenue. Labor cost is hours times each teammate's cost rate. Pass-through cost is the amount you paid, not the marked-up rebill.</p>
       <h3 class="section-title">By customer</h3>
       <table class="report-table"><thead><tr><th>Customer</th><th class="num">Revenue</th><th class="num">Delivery cost</th><th class="num">Estimated margin</th><th class="num">Open AR</th></tr></thead><tbody>${customerRows}</tbody></table>
       <h3 class="section-title">By project</h3>
       <table class="report-table"><thead><tr><th>Customer</th><th>Project</th><th class="num">Revenue</th><th class="num">Labor</th><th class="num">Pass-through</th><th class="num">Estimated margin</th></tr></thead><tbody>${engagementRows}</tbody></table>`
    );
  }

  const previousList = app.uiHooks.renderList;
  const previousDetail = app.uiHooks.showDetail;
  app.uiHooks.renderList = function renderWorkList() {
    if (!workTabs()) return previousList ? previousList() : false;
    const root = $('list-root');
    let rows = [];
    if (state.tab === 'work') {
      rows = (state.engagements || []).map(
        (engagement) => `<button type="button" class="list-item ${String(state.selectedId) === String(engagement.id) ? 'active' : ''}" data-id="${engagement.id}">
          <div class="title">${escapeHtml(engagement.name)}</div>
          <div class="meta">${escapeHtml(engagement.customer_name)} · ${escapeHtml(TYPE_LABELS[engagement.engagement_type] || '')} · ${engagement.consumed_percent || 0}%${engagement.alert ? ` · ${engagement.alert}` : ''}</div>
        </button>`
      );
    } else if (state.tab === 'work-time') {
      rows = (state.timeEntries || []).map(
        (entry) => `<button type="button" class="list-item ${String(state.selectedId) === String(entry.id) ? 'active' : ''}" data-id="${entry.id}">
          <div class="title">${escapeHtml(entry.work_date)} · ${entry.hours} h · ${escapeHtml(entry.description)}</div>
          <div class="meta">${escapeHtml(entry.customer_name)} · ${entry.billable ? 'billable' : 'non-billable'} · ${escapeHtml(entry.status)}${entry.running ? ' · timer' : ''}</div>
        </button>`
      );
    } else if (state.tab === 'work-team') {
      rows = (state.members || []).map(
        (member) => `<button type="button" class="list-item ${String(state.selectedId) === String(member.id) ? 'active' : ''}" data-id="${member.id}">
          <div class="title">${escapeHtml(member.name)}</div>
          <div class="meta">Bill ${money.format(member.bill_rate)} · Cost ${money.format(member.cost_rate)}</div>
        </button>`
      );
    } else {
      rows = ((state.workProfit && state.workProfit.customers) || []).map(
        (row) => `<button type="button" class="list-item ${String(state.selectedId) === String(row.customer_id) ? 'active' : ''}" data-id="${row.customer_id}">
          <div class="title">${escapeHtml(row.customer_name)}</div>
          <div class="meta">Margin ${money.format(row.economics.estimated_margin || 0)}</div>
        </button>`
      );
    }
    root.innerHTML = rows.length ? rows.join('') : `<div class="list-empty">Nothing here yet.</div>`;
    root.querySelectorAll('.list-item').forEach((button) => {
      button.addEventListener('click', async () => {
        state.creating = false;
        state.selectedId = Number(button.dataset.id);
        await showSelectedDetail();
        renderList();
      });
    });
    return true;
  };

  app.uiHooks.showDetail = async function showWorkDetail() {
    if (!workTabs()) return previousDetail ? previousDetail() : false;
    if (state.tab === 'work') {
      if (state.creating) {
        await renderEngagementDetail(null);
        return true;
      }
      if (!state.selectedId) {
        $('detail-root').innerHTML = `<div class="detail-empty"><h2>Engagements</h2><p>Open a project or retainer, or create one. Won deals and accepted quotes land here on the customer.</p></div>`;
        return true;
      }
      const row = await window.api.clientWork.engagements.get(state.selectedId);
      if (!row) {
        $('detail-root').innerHTML = `<div class="detail-empty"><h2>Engagement missing</h2></div>`;
        return true;
      }
      await renderEngagementDetail(row);
      return true;
    }
    if (state.tab === 'work-time') {
      if (!state.creating && !state.selectedId) state.creating = true;
      await renderTimeDetail();
      return true;
    }
    if (state.tab === 'work-team') {
      if (state.creating) {
        await renderMemberDetail(null);
        return true;
      }
      const row = (state.members || []).find((member) => String(member.id) === String(state.selectedId));
      if (!row) {
        $('detail-root').innerHTML = `<div class="detail-empty"><h2>Team</h2><p>Add the people who log time, with a bill rate and a cost rate.</p></div>`;
        return true;
      }
      await renderMemberDetail(row);
      return true;
    }
    if (!state.workProfit || Number(state.workProfit.year) !== Number(state.year)) {
      state.workProfit = await window.api.clientWork.profitability(state.year);
    }
    renderProfit(state.workProfit);
    return true;
  };

  window.clientWorkUi = {
    async mountCustomer(row) {
      const root = $('customer-pane-work');
      if (!root) return;
      if (!row) {
        root.innerHTML = '<p class="muted">Save the customer before recording engagements.</p>';
        return;
      }
      const snap = await window.api.clientWork.customer(row.id, state.year);
      const cards = snap.engagements.length
        ? snap.engagements
            .map(
              (engagement) => `<div class="record-card">
                <strong>${escapeHtml(engagement.name)}</strong>
                <div class="meta">${escapeHtml(TYPE_LABELS[engagement.engagement_type] || '')} · ${escapeHtml(engagement.status)} · ${engagement.consumed_percent || 0}% used · deferred ${money.format(engagement.deferred_balance || 0)}</div>
                ${burnHtml(engagement)}
                <div class="meta">Retainer hours ${engagement.period_hours || 0} used of ${engagement.included_hours || 0} included · unbilled ${money.format(engagement.unbilled_amount || 0)}</div>
                <button type="button" class="btn ghost" data-open-engagement="${engagement.id}">Open</button>
                ${Number(engagement.unbilled_amount) > 0 ? `<button type="button" class="btn ghost" data-draft-unbilled="${engagement.id}">Create draft invoice from unbilled time</button>` : ''}
              </div>`
            )
            .join('')
        : '<p class="muted">No engagements on this customer yet.</p>';
      const alerts = snap.alerts.length
        ? snap.alerts
            .map(
              (alert) =>
                `<div class="alert-banner ${alert.alert === 'high' ? 'bad' : 'warn'}">${escapeHtml(alert.name)} is at ${alert.consumed_percent}% of budget.</div>`
            )
            .join('')
        : '';
      root.innerHTML = `${alerts}
        <div class="stat-row">
          <div><div class="muted">Invoiced ${snap.year}</div><strong>${money.format(snap.financials.invoiced_ytd)}</strong></div>
          <div><div class="muted">Paid</div><strong>${money.format(snap.financials.paid)}</strong></div>
          <div><div class="muted">Outstanding</div><strong>${money.format(snap.financials.outstanding)}</strong></div>
        </div>
        <div class="stat-row">
          <div><div class="muted">Revenue</div><strong>${money.format(snap.financials.revenue)}</strong></div>
          <div><div class="muted">Estimated margin</div><strong>${money.format(snap.financials.estimated_margin)}</strong></div>
          <div><div class="muted">Deferred</div><strong>${money.format(snap.financials.deferred)}</strong></div>
        </div>
        <h3 class="section-title">Active work</h3>
        <p class="muted">${snap.engagements.filter((item) => item.status !== 'closed' && item.status !== 'cancelled').length} open engagements · unbilled ${money.format(snap.time.unbilled)} · ${snap.time.period}: ${snap.time.billable_hours} billable h</p>
        <div class="work-actions">
          <button type="button" class="btn ghost" id="cust-new-eng">New engagement</button>
          <button type="button" class="btn ghost" id="cust-log-time">Log time</button>
        </div>
        <h3 class="section-title">Engagements</h3>
        <div class="activity-list">${cards}</div>`;
      root.querySelectorAll('[data-open-engagement]').forEach((button) => {
        button.addEventListener('click', () => focusTab('work', Number(button.dataset.openEngagement)));
      });
      root.querySelectorAll('[data-draft-unbilled]').forEach((button) => {
        button.addEventListener('click', async () => {
          try {
            const drafted = await window.api.clientWork.draftInvoice({
              customer_id: row.id,
              engagement_id: Number(button.dataset.draftUnbilled),
              include_time: true,
            });
            await notify(`Draft invoice #${drafted.invoice.id} uses ${drafted.billing_model}. Review it before sending.`);
            await focusTab('invoices', drafted.invoice.id);
          } catch (error) {
            await notify(error.message);
          }
        });
      });
      $('cust-new-eng').addEventListener('click', () => focusTab('work', null, { creating: true, workCustomerId: row.id }));
      $('cust-log-time').addEventListener('click', () => focusTab('work-time', null, { creating: true, workCustomerId: row.id }));
    },
  };
};
