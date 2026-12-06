window.installCrmUi = function installCrmUi(app) {
  const { state, $, escapeHtml, detailShell, money, today, notify, askConfirm, refreshList, showSelectedDetail, renderList } = app;

  function stages() {
    return state.stages?.length
      ? state.stages
      : [
          { id: 'lead', label: 'Lead' },
          { id: 'qualified', label: 'Qualified' },
          { id: 'proposal', label: 'Proposal' },
          { id: 'negotiation', label: 'Negotiation' },
          { id: 'won', label: 'Won' },
          { id: 'lost', label: 'Lost' },
        ];
  }

  function setBoardMode(on) {
    document.querySelector('.workspace')?.classList.toggle('board-open', !!on);
  }

  function activeProducts() {
    return (state.products || []).filter((product) => product.is_active !== false);
  }

  function customerOptions(selected) {
    return `<option value="">Select…</option>${(state.customers || [])
      .map(
        (customer) =>
          `<option value="${customer.id}" ${String(selected) === String(customer.id) ? 'selected' : ''}>${escapeHtml(customer.name)}</option>`
      )
      .join('')}`;
  }

  function productOptions(selected) {
    return `<option value="">Custom</option>${activeProducts()
      .map(
        (product) =>
          `<option value="${product.id}" ${String(selected) === String(product.id) ? 'selected' : ''}>${escapeHtml(product.name)}</option>`
      )
      .join('')}`;
  }

  function incomeOptions(selected) {
    return `<option value="">Default sales account</option>${(state.accounts || [])
      .filter((account) => account.account_type === 'income')
      .map(
        (account) =>
          `<option value="${account.id}" ${String(selected) === String(account.id) ? 'selected' : ''}>${escapeHtml(account.code)} ${escapeHtml(account.name)}</option>`
      )
      .join('')}`;
  }

  async function renderBoard() {
    setBoardMode(true);
    const summary = await window.api.crm.summary(state.year);
    const deals = state.deals || [];
    const taskNote =
      summary.overdueTaskCount > 0
        ? `<div class="alert-banner warn">${summary.overdueTaskCount} overdue follow-up${summary.overdueTaskCount === 1 ? '' : 's'}.</div>`
        : '';
    const columns = stages()
      .map((stage) => {
        const cards = deals.filter((deal) => deal.stage === stage.id);
        const total = cards.reduce((sum, deal) => sum + Number(deal.estimated_value || 0), 0);
        return `<div class="board-col" data-stage="${stage.id}">
          <h3>${escapeHtml(stage.label)} <span class="muted">${cards.length} · ${money.format(total)}</span></h3>
          ${cards
            .map(
              (deal) => `<article class="deal-card" draggable="true" data-deal="${deal.id}">
              <strong>${escapeHtml(deal.name)}</strong>
              <div class="meta">${escapeHtml(deal.customer_name || '')}</div>
              <div class="meta">${money.format(deal.estimated_value || 0)} · ${deal.probability || 0}%</div>
              ${deal.next_action ? `<div class="meta">Next: ${escapeHtml(deal.next_action)}</div>` : ''}
              ${deal.accounting_status ? `<div class="meta">Invoice ${escapeHtml(deal.accounting_status)}</div>` : ''}
            </article>`
            )
            .join('') || '<p class="muted">Drop a deal here</p>'}
        </div>`;
      })
      .join('');
    $('detail-root').innerHTML = detailShell(
      'Pipeline',
      `<button type="button" class="btn ghost" id="crm-refresh">Refresh</button>`,
      `<label class="field">Search deals
         <input id="board-search" type="search" placeholder="Name, customer, tag, owner" value="${escapeHtml(state.search || '')}" />
       </label>
       ${taskNote}
       <div class="stat-row">
         <div><div class="muted">Open pipeline</div><strong>${money.format(summary.openPipelineValue || 0)}</strong><div class="meta">${summary.openDealCount || 0} deals</div></div>
         <div><div class="muted">Weighted forecast</div><strong>${money.format(summary.weightedPipeline || 0)}</strong></div>
         <div><div class="muted">Invoiced / collected</div><strong>${money.format(summary.invoicedFromDeals || 0)}</strong><div class="meta">Collected ${money.format(summary.collectedFromDeals || 0)}</div></div>
       </div>
       <p class="muted">Drag a card to change stage. Won creates a draft invoice from the quote, or from the estimated value when there is no quote. Lost asks for a reason before it is saved.</p>
       <div class="board-wrap"><div class="board">${columns}</div></div>`
    );
    $('detail-root').querySelector('.detail-card')?.classList.add('wide');
    $('crm-refresh').addEventListener('click', async () => {
      await refreshList({ keepSelection: true });
      await renderBoard();
    });
    $('board-search').addEventListener('change', async (event) => {
      state.search = event.target.value.trim();
      state.deals = await window.api.crm.deals.list({ search: state.search });
      await renderBoard();
    });
    $('detail-root').querySelectorAll('.deal-card').forEach((card) => {
      card.addEventListener('dragstart', (event) => {
        event.dataTransfer.setData('text/plain', card.dataset.deal);
        event.dataTransfer.effectAllowed = 'move';
      });
      card.addEventListener('click', async () => {
        state.creating = false;
        state.pendingStage = '';
        state.selectedId = Number(card.dataset.deal);
        await showSelectedDetail();
        renderList();
      });
    });
    $('detail-root').querySelectorAll('.board-col').forEach((column) => {
      column.addEventListener('dragover', (event) => {
        event.preventDefault();
        column.classList.add('drag-over');
      });
      column.addEventListener('dragleave', () => column.classList.remove('drag-over'));
      column.addEventListener('drop', async (event) => {
        event.preventDefault();
        column.classList.remove('drag-over');
        const id = Number(event.dataTransfer.getData('text/plain'));
        const stage = column.dataset.stage;
        const deal = (state.deals || []).find((row) => Number(row.id) === id);
        if (!deal || deal.stage === stage) return;
        if (stage === 'lost') {
          state.creating = false;
          state.selectedId = id;
          state.pendingStage = 'lost';
          await showSelectedDetail();
          renderList();
          await notify('Add a loss reason, then save the deal.');
          return;
        }
        try {
          const saved = await window.api.crm.deals.update(id, { stage });
          state.deals = await window.api.crm.deals.list({ search: state.search });
          if (stage === 'won' && saved.invoice_id) {
            await notify(`Deal marked won. Draft invoice #${saved.invoice_id} is ready to review.`);
          }
          await renderBoard();
        } catch (error) {
          await notify(error.message);
        }
      });
    });
  }

  function renderDeal(deal) {
    setBoardMode(false);
    const isNew = !deal;
    const stage = state.pendingStage || deal?.stage || 'lead';
    const quotes = deal?.quotes || [];
    const activities = deal?.activities || [];
    $('detail-root').innerHTML = detailShell(
      isNew ? 'New deal' : escapeHtml(deal.name),
      `${isNew ? '' : '<button type="button" class="btn ghost" id="detail-invoice">Create draft invoice</button><button type="button" class="btn danger" id="detail-delete">Delete</button>'}
       <button type="button" class="btn ghost" id="back-board">Board</button>
       <button type="button" class="btn primary" id="detail-save">Save</button>`,
      `<div class="field-grid">
        <label class="field">Deal<input id="d-name" value="${escapeHtml(deal?.name || '')}" /></label>
        <label class="field">Customer<select id="d-customer">${customerOptions(deal?.customer_id)}</select></label>
        <label class="field">Stage
          <select id="d-stage">${stages()
            .map((item) => `<option value="${item.id}" ${stage === item.id ? 'selected' : ''}>${escapeHtml(item.label)}</option>`)
            .join('')}</select>
        </label>
        <label class="field">Estimated value<input id="d-value" type="number" min="0" step="0.01" value="${deal?.estimated_value ?? 0}" /></label>
        <label class="field">Probability %<input id="d-prob" type="number" min="0" max="100" step="1" value="${deal?.probability ?? 10}" /></label>
        <label class="field">Expected close<input id="d-close" type="date" value="${escapeHtml(deal?.expected_close || '')}" /></label>
        <label class="field">Owner<input id="d-owner" value="${escapeHtml(deal?.owner || '')}" /></label>
        <label class="field">External CRM id<input id="d-external" value="${escapeHtml(deal?.external_crm_id || '')}" /></label>
        <label class="field">Next action<input id="d-next" value="${escapeHtml(deal?.next_action || '')}" /></label>
        <label class="field">Next action date<input id="d-next-date" type="date" value="${escapeHtml(deal?.next_action_date || '')}" /></label>
        <label class="field">Tags<input id="d-tags" value="${escapeHtml(deal?.tags || '')}" placeholder="referral, texas" /></label>
        <label class="field">Loss reason<input id="d-loss" value="${escapeHtml(deal?.loss_reason || '')}" /></label>
        <label class="field full">Notes<textarea id="d-notes" rows="2">${escapeHtml(deal?.notes || '')}</textarea></label>
      </div>
      ${
        deal?.invoice
          ? `<p class="muted">Linked invoice #${deal.invoice.id} · ${escapeHtml(deal.invoice.status)} · ${money.format(deal.invoice.total || 0)}
             · journal ${deal.invoice.journal_entry_id || 'not posted'}
             · payment journal ${deal.invoice.payment_journal_entry_id || 'none'}</p>`
          : '<p class="muted">Winning the deal, or accepting a quote, creates a draft invoice. Send it from Invoices when finance is ready.</p>'
      }
      <h3 class="section-title">Quote</h3>
      <div id="quote-list" class="mini-list"></div>
      ${isNew ? '' : '<button type="button" class="btn ghost" id="add-quote">Add quote</button><div id="quote-editor"></div>'}
      <h3 class="section-title">Activity</h3>
      <div id="activity-list" class="mini-list"></div>
      ${
        isNew
          ? ''
          : `<div class="field-grid">
              <label class="field">Type
                <select id="a-type"><option>note</option><option>task</option><option>call</option><option>email</option><option>meeting</option></select>
              </label>
              <label class="field">Due<input id="a-due" type="date" /></label>
              <label class="field full">Subject<input id="a-subject" /></label>
              <label class="field full">Notes<textarea id="a-body" rows="2"></textarea></label>
            </div>
            <button type="button" class="btn ghost" id="add-activity">Log activity</button>`
      }
      ${
        deal?.expenses?.length
          ? `<h3 class="section-title">Linked expenses · ${money.format(deal.expense_total || 0)}</h3>
             <div class="mini-list">${deal.expenses
               .map(
                 (expense) =>
                   `<div class="record-card">${escapeHtml(expense.date)} · ${money.format(expense.amount)} · ${escapeHtml(expense.category || '')}</div>`
               )
               .join('')}</div>`
          : ''
      }`
    );

    const quoteList = $('quote-list');
    quoteList.innerHTML = quotes.length
      ? quotes
          .map(
            (quote) => `<div class="record-card">
            <strong>Quote #${quote.id}</strong> · ${escapeHtml(quote.status)} · ${money.format(quote.total || 0)}
            <div class="meta">${(quote.items || []).map((item) => escapeHtml(item.description)).join(', ')}</div>
            ${
              quote.invoice_id
                ? ''
                : `<div class="detail-actions" style="margin-top:8px">
                    <button type="button" class="btn ghost" data-send-quote="${quote.id}">Mark sent</button>
                    <button type="button" class="btn primary" data-accept-quote="${quote.id}">Accept and invoice</button>
                    <button type="button" class="btn ghost" data-decline-quote="${quote.id}">Decline</button>
                  </div>`
            }
          </div>`
          )
          .join('')
      : '<p class="muted">No quotes yet.</p>';

    const activityList = $('activity-list');
    activityList.innerHTML = activities.length
      ? activities
          .map(
            (activity) => `<div class="record-card">
            <strong>${escapeHtml(activity.activity_type)}</strong> · ${escapeHtml(activity.subject || '')}
            <div class="meta">${escapeHtml(activity.due_date || activity.created_at || '')} · ${escapeHtml(activity.status)}${activity.overdue ? ' · overdue' : ''}</div>
            <div>${escapeHtml(activity.body || '')}</div>
            ${
              activity.status === 'open'
                ? `<button type="button" class="btn ghost" data-complete="${activity.id}">Complete</button>`
                : ''
            }
          </div>`
          )
          .join('')
      : '<p class="muted">No activity yet.</p>';

    $('back-board').addEventListener('click', async () => {
      state.selectedId = null;
      state.creating = false;
      state.pendingStage = '';
      await showSelectedDetail();
      renderList();
    });

    $('detail-save').addEventListener('click', async () => {
      try {
        const payload = {
          name: $('d-name').value.trim(),
          customer_id: Number($('d-customer').value),
          stage: $('d-stage').value,
          estimated_value: Number($('d-value').value || 0),
          probability: Number($('d-prob').value || 0),
          expected_close: $('d-close').value || null,
          owner: $('d-owner').value.trim(),
          external_crm_id: $('d-external').value.trim(),
          next_action: $('d-next').value.trim(),
          next_action_date: $('d-next-date').value || null,
          tags: $('d-tags').value.trim(),
          loss_reason: $('d-loss').value.trim(),
          notes: $('d-notes').value.trim(),
        };
        if (!payload.customer_id) return notify('Select the billing customer for this deal.');
        if (!payload.name) return notify('Deal name is required.');
        const saved = isNew
          ? await window.api.crm.deals.create(payload)
          : await window.api.crm.deals.update(deal.id, payload);
        state.creating = false;
        state.pendingStage = '';
        state.selectedId = saved.id;
        if (payload.stage === 'won' && saved.invoice_id && !deal?.invoice_id) {
          await notify(`Draft invoice #${saved.invoice_id} was created. Review it before sending.`);
        }
        await refreshList({ keepSelection: true });
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });

    if (!isNew) {
      $('detail-delete').addEventListener('click', async () => {
        if (!(await askConfirm('Delete this deal? The invoice, if any, stays in the books.'))) return;
        await window.api.crm.deals.delete(deal.id);
        state.selectedId = null;
        await refreshList();
        await showSelectedDetail();
      });
      $('detail-invoice').addEventListener('click', async () => {
        try {
          const result = await window.api.crm.deals.convert(deal.id);
          await notify(
            result.created
              ? `Draft invoice #${result.invoice.id} created from this deal.`
              : `Invoice #${result.invoice.id} is already linked.`
          );
          state.selectedId = deal.id;
          await refreshList({ keepSelection: true });
          await showSelectedDetail();
        } catch (error) {
          await notify(error.message);
        }
      });
      $('add-quote').addEventListener('click', () => renderQuoteEditor());
      $('add-activity').addEventListener('click', async () => {
        try {
          await window.api.crm.activities.create({
            deal_id: deal.id,
            customer_id: deal.customer_id,
            activity_type: $('a-type').value,
            due_date: $('a-due').value || null,
            subject: $('a-subject').value.trim(),
            body: $('a-body').value.trim(),
          });
          await showSelectedDetail();
        } catch (error) {
          await notify(error.message);
        }
      });
    }

    quoteList.addEventListener('click', async (event) => {
      const accept = event.target.dataset.acceptQuote;
      const decline = event.target.dataset.declineQuote;
      const send = event.target.dataset.sendQuote;
      try {
        if (accept) {
          const result = await window.api.crm.quotes.accept(Number(accept));
          await notify(`Quote accepted. Draft invoice #${result.invoice.id} is ready for review.`);
        } else if (decline) {
          await window.api.crm.quotes.decline(Number(decline));
        } else if (send) {
          await window.api.crm.quotes.update(Number(send), { status: 'sent' });
        } else return;
        await refreshList({ keepSelection: true });
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
    activityList.addEventListener('click', async (event) => {
      if (!event.target.dataset.complete) return;
      await window.api.crm.activities.complete(Number(event.target.dataset.complete));
      await showSelectedDetail();
    });

    function renderQuoteEditor() {
      const editor = $('quote-editor');
      let lines = [{ product_id: '', description: '', quantity: 1, unit_price: 0, taxable: false }];
      editor.innerHTML = `<div class="field-grid">
          <label class="field">Issue date<input id="q-date" type="date" value="${today()}" /></label>
          <label class="field">Valid until<input id="q-until" type="date" /></label>
          <label class="field full">Notes<input id="q-notes" /></label>
        </div>
        <div id="q-lines" class="line-items"></div>
        <button type="button" class="btn ghost" id="q-add-line">Add line</button>
        <button type="button" class="btn primary" id="q-save">Save quote</button>
        <p class="muted" id="q-totals"></p>`;
      const linesRoot = $('q-lines');
      function paint() {
        linesRoot.innerHTML = lines
          .map(
            (line, index) => `<div class="quote-line">
            <select data-i="${index}" data-f="product_id">${productOptions(line.product_id)}</select>
            <input data-i="${index}" data-f="description" placeholder="Description" value="${escapeHtml(line.description || '')}" />
            <input data-i="${index}" data-f="quantity" type="number" step="0.01" value="${line.quantity}" />
            <input data-i="${index}" data-f="unit_price" type="number" step="0.01" value="${line.unit_price}" />
            <label class="checkbox-inline"><input data-i="${index}" data-f="taxable" type="checkbox" ${line.taxable ? 'checked' : ''}/> Tax</label>
            <button type="button" class="btn ghost" data-remove="${index}">×</button>
          </div>`
          )
          .join('');
        const subtotal = lines.reduce((sum, line) => sum + Number(line.quantity || 0) * Number(line.unit_price || 0), 0);
        $('q-totals').textContent = `Line total ${money.format(subtotal)}. Sales tax uses each product's taxability and the company rate when the quote is saved.`;
      }
      function read() {
        return lines.map((line, index) => {
          const product = linesRoot.querySelector(`[data-i="${index}"][data-f="product_id"]`);
          const description = linesRoot.querySelector(`[data-i="${index}"][data-f="description"]`);
          const quantity = linesRoot.querySelector(`[data-i="${index}"][data-f="quantity"]`);
          const price = linesRoot.querySelector(`[data-i="${index}"][data-f="unit_price"]`);
          const taxable = linesRoot.querySelector(`[data-i="${index}"][data-f="taxable"]`);
          return {
            product_id: product?.value || '',
            description: description?.value || '',
            quantity: Number(quantity?.value || 0),
            unit_price: Number(price?.value || 0),
            taxable: !!taxable?.checked,
          };
        });
      }
      paint();
      linesRoot.addEventListener('change', (event) => {
        lines = read();
        if (event.target.dataset.f === 'product_id' && event.target.value) {
          const product = activeProducts().find((item) => String(item.id) === event.target.value);
          const index = Number(event.target.dataset.i);
          if (product) {
            lines[index].description = product.name;
            lines[index].unit_price = product.default_price;
            lines[index].taxable = !!product.taxable;
          }
          paint();
          return;
        }
        paint();
      });
      linesRoot.addEventListener('click', (event) => {
        if (event.target.dataset.remove == null) return;
        lines = read();
        lines.splice(Number(event.target.dataset.remove), 1);
        if (!lines.length) lines = [{ product_id: '', description: '', quantity: 1, unit_price: 0, taxable: false }];
        paint();
      });
      $('q-add-line').addEventListener('click', () => {
        lines = read();
        lines.push({ product_id: '', description: '', quantity: 1, unit_price: 0, taxable: false });
        paint();
      });
      $('q-save').addEventListener('click', async () => {
        try {
          lines = read();
          await window.api.crm.quotes.create({
            deal_id: deal.id,
            customer_id: deal.customer_id,
            issue_date: $('q-date').value,
            valid_until: $('q-until').value || null,
            notes: $('q-notes').value.trim(),
            items: lines.filter((line) => line.description || line.product_id),
          });
          await showSelectedDetail();
        } catch (error) {
          await notify(error.message);
        }
      });
    }
  }

  function renderProduct(product) {
    setBoardMode(false);
    const isNew = !product;
    $('detail-root').innerHTML = detailShell(
      isNew ? 'New product' : escapeHtml(product.name),
      `${isNew ? '' : '<button type="button" class="btn danger" id="detail-delete">Delete</button>'}
       <button type="button" class="btn primary" id="detail-save">Save</button>`,
      `<p class="muted">Catalog prices and taxability feed quotes and invoices. Texas sales tax is calculated from the company rate on taxable lines only. Tax-exempt customers are not charged tax.</p>
       <div class="field-grid">
         <label class="field">Name<input id="d-name" value="${escapeHtml(product?.name || '')}" /></label>
         <label class="field">Default price<input id="d-price" type="number" min="0" step="0.01" value="${product?.default_price ?? 0}" /></label>
         <label class="field">Income account<select id="d-account">${incomeOptions(product?.income_account_id)}</select></label>
         <label class="field checkbox-field"><input id="d-taxable" type="checkbox" ${product?.taxable ? 'checked' : ''}/> Taxable</label>
         <label class="field checkbox-field"><input id="d-active" type="checkbox" ${product?.is_active !== false ? 'checked' : ''}/> Active</label>
         <label class="field full">Description<textarea id="d-desc" rows="3">${escapeHtml(product?.description || '')}</textarea></label>
       </div>`
    );
    $('detail-save').addEventListener('click', async () => {
      try {
        const payload = {
          name: $('d-name').value.trim(),
          default_price: Number($('d-price').value || 0),
          income_account_id: Number($('d-account').value) || null,
          taxable: $('d-taxable').checked,
          is_active: $('d-active').checked,
          description: $('d-desc').value.trim(),
        };
        const saved = isNew
          ? await window.api.crm.products.create(payload)
          : await window.api.crm.products.update(product.id, payload);
        state.creating = false;
        state.selectedId = saved.id;
        await refreshList({ keepSelection: true });
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    });
    if (!isNew) {
      $('detail-delete').addEventListener('click', async () => {
        if (!(await askConfirm('Delete this product? Existing quotes and invoices keep their saved lines.'))) return;
        await window.api.crm.products.delete(product.id);
        state.selectedId = null;
        await refreshList();
        await showSelectedDetail();
      });
    }
  }

  async function renderDuplicates() {
    setBoardMode(false);
    const groups = await window.api.crm.duplicates();
    $('detail-root').innerHTML = detailShell(
      'Possible duplicates',
      '',
      groups.length
        ? groups
            .map(
              (group) => `<div class="record-card">
              <strong>Same ${escapeHtml(group.match)}</strong> · ${escapeHtml(group.key)}
              <div class="detail-actions" style="margin-top:8px">
                ${group.customers
                  .map(
                    (customer) =>
                      `<button type="button" class="btn ghost" data-open-customer="${customer.id}">${escapeHtml(customer.name)}</button>`
                  )
                  .join('')}
              </div>
            </div>`
            )
            .join('')
        : '<p class="muted">No duplicate emails or names found.</p>'
    );
    $('detail-root').addEventListener('click', async (event) => {
      const id = event.target.dataset.openCustomer;
      if (!id) return;
      state.tab = 'customers';
      state.selectedId = Number(id);
      state.creating = false;
      document.querySelectorAll('.tab').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === 'customers'));
      await refreshList({ keepSelection: true });
      await showSelectedDetail();
    });
  }

  async function renderCrmReport() {
    const summary = await window.api.crm.summary(state.year);
    const stageRows = summary.stages
      .map(
        (stage) =>
          `<tr><td>${escapeHtml(stage.label)}</td><td class="num">${stage.count}</td><td class="num">${money.format(stage.value)}</td><td class="num">${money.format(stage.weighted)}</td></tr>`
      )
      .join('');
    $('detail-root').innerHTML = detailShell(
      `CRM pipeline · ${summary.year}`,
      '',
      `<p class="muted">${escapeHtml(summary.ownership)}</p>
       <div class="stat-row">
         <div><div class="muted">Weighted open pipeline</div><strong>${money.format(summary.weightedPipeline)}</strong></div>
         <div><div class="muted">Invoiced from deals</div><strong>${money.format(summary.invoicedFromDeals)}</strong></div>
         <div><div class="muted">Collected from deals</div><strong>${money.format(summary.collectedFromDeals)}</strong></div>
       </div>
       <div class="stat-row">
         <div><div class="muted">Won this year</div><strong>${money.format(summary.wonValue)}</strong><div class="meta">${summary.wonCount} deals</div></div>
         <div><div class="muted">Win rate</div><strong>${summary.winRate == null ? '—' : `${summary.winRate}%`}</strong></div>
         <div><div class="muted">Expenses linked to customers/deals</div><strong>${money.format(summary.linkedExpenseTotal)}</strong></div>
       </div>
       <h3 class="section-title">Pipeline by stage</h3>
       <table class="report-table"><thead><tr><th>Stage</th><th class="num">Deals</th><th class="num">Value</th><th class="num">Weighted</th></tr></thead><tbody>${stageRows}</tbody></table>
       <h3 class="section-title">Open follow-ups</h3>
       ${(summary.openTasks || [])
         .map(
           (task) =>
             `<div class="record-card"><strong>${escapeHtml(task.subject || 'Task')}</strong><div class="meta">Due ${escapeHtml(task.due_date || 'unset')}${task.overdue ? ' · overdue' : ''}</div></div>`
         )
         .join('') || '<p class="muted">No open tasks.</p>'}`
    );
  }

  function fillCustomerExtra(row) {
    const host = $('crm-customer-extra');
    if (!host || !row?.id) return;
    const rel = row.relationship || {};
    const tasks = rel.openActivities || [];
    const recent = rel.recentActivities || [];
    host.innerHTML = `<h3 class="section-title">Relationship</h3>
      <div class="stat-row">
        <div><div class="muted">Invoiced</div><strong>${money.format(rel.invoiced || 0)}</strong></div>
        <div><div class="muted">Collected</div><strong>${money.format(rel.collected || 0)}</strong></div>
        <div><div class="muted">Linked expenses</div><strong>${money.format(rel.expenseTotal || 0)}</strong></div>
      </div>
      <p class="muted">${(rel.deals || []).length} deal(s) · open AR ${money.format(rel.openAr || 0)}. Billing stays on this customer record.</p>
      <div class="mini-list">${(rel.deals || [])
        .slice(0, 6)
        .map(
          (deal) =>
            `<button type="button" class="record-card" data-open-deal="${deal.id}" style="text-align:left"><strong>${escapeHtml(deal.name)}</strong><div class="meta">${escapeHtml(deal.stage)} · ${money.format(deal.estimated_value || 0)}${deal.accounting_status ? ` · invoice ${escapeHtml(deal.accounting_status)}` : ''}</div></button>`
        )
        .join('')}</div>
      <h3 class="section-title">Open follow-ups</h3>
      <div class="mini-list">${
        tasks.length
          ? tasks
              .map(
                (task) =>
                  `<div class="record-card">${escapeHtml(task.subject || task.activity_type)} · ${escapeHtml(task.due_date || 'no date')}${task.overdue ? ' · overdue' : ''}</div>`
              )
              .join('')
          : '<p class="muted">None.</p>'
      }</div>
      <h3 class="section-title">Recent activity</h3>
      <div class="mini-list">${
        recent.length
          ? recent
              .map(
                (activity) =>
                  `<div class="record-card"><strong>${escapeHtml(activity.activity_type)}</strong> ${escapeHtml(activity.subject || '')}<div class="meta">${escapeHtml(activity.body || '')}</div></div>`
              )
              .join('')
          : '<p class="muted">No activity yet.</p>'
      }</div>
      <div class="field-grid">
        <label class="field">Type<select id="c-act-type"><option>note</option><option>task</option><option>call</option><option>email</option><option>meeting</option></select></label>
        <label class="field">Due<input id="c-act-due" type="date" /></label>
        <label class="field full">Subject<input id="c-act-subject" /></label>
        <label class="field full">Notes<textarea id="c-act-body" rows="2"></textarea></label>
      </div>
      <button type="button" class="btn ghost" id="c-act-save">Add to history</button>`;
    host.querySelectorAll('[data-open-deal]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        state.tab = 'pipeline';
        state.selectedId = Number(btn.dataset.openDeal);
        state.creating = false;
        document.querySelectorAll('.tab').forEach((button) => button.classList.toggle('active', button.dataset.tab === 'pipeline'));
        const newBtn = $('btn-new');
        newBtn.classList.remove('hidden');
        newBtn.textContent = 'New deal';
        await refreshList({ keepSelection: true });
        await showSelectedDetail();
      });
    });
    $('c-act-save').addEventListener('click', async () => {
      try {
        await window.api.crm.activities.create({
          customer_id: row.id,
          activity_type: $('c-act-type').value,
          due_date: $('c-act-due').value || null,
          subject: $('c-act-subject').value.trim(),
          body: $('c-act-body').value.trim(),
        });
        const fresh = await window.api.customers.get(row.id);
        fillCustomerExtra(fresh);
      } catch (error) {
        await notify(error.message);
      }
    });
  }

  app.uiHooks.showDetail = async () => {
    if (state.tab === 'pipeline') {
      if (state.creating) {
        renderDeal(null);
        return true;
      }
      if (!state.selectedId) {
        await renderBoard();
        return true;
      }
      const deal = await window.api.crm.deals.get(state.selectedId);
      if (!deal) {
        await renderBoard();
        return true;
      }
      renderDeal(deal);
      return true;
    }
    if (state.tab === 'products') {
      if (state.creating) {
        renderProduct(null);
        return true;
      }
      if (!state.selectedId) {
        setBoardMode(false);
        $('detail-root').innerHTML = `<div class="detail-empty"><h2>Products and services</h2><p>Select a catalog item, or click New. Taxability and income accounts flow into quotes and invoices.</p></div>`;
        return true;
      }
      const product = (state.products || []).find((item) => String(item.id) === String(state.selectedId));
      if (!product) return false;
      renderProduct(product);
      return true;
    }
    if (state.tab === 'customers' && state.selectedId === 'duplicates') {
      await renderDuplicates();
      return true;
    }
    setBoardMode(false);
    return false;
  };

  app.uiHooks.renderList = () => {
    if (state.tab === 'pipeline') {
      const root = $('list-root');
      const rows = (state.deals || []).map(
        (deal) => `<button type="button" class="list-item ${String(state.selectedId) === String(deal.id) ? 'active' : ''}" data-id="${deal.id}">
          <div class="title">${escapeHtml(deal.name)}</div>
          <div class="meta">${escapeHtml(deal.customer_name || '')} · ${escapeHtml(deal.stage)} · ${money.format(deal.estimated_value || 0)}</div>
        </button>`
      );
      root.innerHTML = rows.length ? rows.join('') : `<div class="list-empty">No deals yet.</div>`;
      root.querySelectorAll('.list-item').forEach((btn) => {
        btn.addEventListener('click', async () => {
          state.creating = false;
          state.pendingStage = '';
          state.selectedId = Number(btn.dataset.id);
          await showSelectedDetail();
          renderList();
        });
      });
      return true;
    }
    if (state.tab === 'products') {
      const root = $('list-root');
      const rows = (state.products || []).map(
        (product) => `<button type="button" class="list-item ${String(state.selectedId) === String(product.id) ? 'active' : ''}" data-id="${product.id}">
          <div class="title">${escapeHtml(product.name)}</div>
          <div class="meta">${money.format(product.default_price || 0)} · ${product.taxable ? 'taxable' : 'nontaxable'}${product.is_active ? '' : ' · inactive'}</div>
        </button>`
      );
      root.innerHTML = rows.length ? rows.join('') : `<div class="list-empty">No products yet.</div>`;
      root.querySelectorAll('.list-item').forEach((btn) => {
        btn.addEventListener('click', async () => {
          state.creating = false;
          state.selectedId = Number(btn.dataset.id);
          await showSelectedDetail();
          renderList();
        });
      });
      return true;
    }
    return false;
  };

  app.uiHooks.renderCrmReport = renderCrmReport;
  app.uiHooks.fillCustomerExtra = fillCustomerExtra;

  window.crmActions = {
    async importCustomers() {
      try {
        const result = await window.api.crm.importFile();
        if (!result || result.canceled) return;
        await notify(
          `Import finished.\nCreated: ${result.created}\nUpdated: ${result.updated}\nSkipped: ${result.skipped}\n\nMatches use external CRM id, then email, then customer name.`
        );
        await refreshList();
        await showSelectedDetail();
      } catch (error) {
        await notify(error.message);
      }
    },
    async showDuplicates() {
      state.creating = false;
      state.selectedId = 'duplicates';
      renderList();
      await showSelectedDetail();
    },
  };
};
