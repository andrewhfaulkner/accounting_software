/**
 * Client work recording for marketing and service work.
 * Customers stay the account. Engagements (retainer, fixed fee, or time and
 * materials), tasks, time, retainer cash, and pass-through costs hang off
 * that customer and can draft an invoice the books already post.
 */

const ENGAGEMENT_TYPES = new Set(['retainer', 'fixed_fee', 'time_materials']);
const ENGAGEMENT_STATUSES = new Set(['active', 'paused', 'closed']);
const TASK_STATUSES = new Set(['open', 'in_progress', 'done']);
const TIME_STATUSES = new Set(['draft', 'approved']);
const CADENCES = new Set(['monthly', 'quarterly', 'annual', 'milestone']);

function createClientWork(ctx) {
  const {
    getDb,
    rowsFrom,
    queryAll,
    assertDb,
    persist,
    lastId,
    money,
    today,
    audit,
    getCustomer,
    createInvoice,
    getInvoice,
    createExpense,
    createJournalEntry,
    accountByCode,
  } = ctx;

  function db() {
    assertDb();
    return getDb();
  }

  function q(value) {
    return String(value ?? '').replace(/'/g, "''");
  }

  function ensureColumn(table, column, ddl) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(column)) {
      throw new Error('Invalid column change');
    }
    const names = rowsFrom(db().exec(`PRAGMA table_info(${table})`)).map((columnInfo) => columnInfo.name);
    if (!names.includes(column)) db().run(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
  }

  function dateOrNull(value, label) {
    if (value == null || String(value).trim() === '') return null;
    const text = String(value).trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error(`${label} must use YYYY-MM-DD`);
    return text;
  }

  function requireCustomer(customerId) {
    const id = Number(customerId);
    if (!Number.isFinite(id) || id <= 0) throw new Error('Customer is required');
    const customer = getCustomer(id);
    if (!customer) throw new Error('Customer not found');
    return customer;
  }

  function ensureDeferredAccount() {
    const existing = accountByCode('2300');
    if (existing) return existing;
    db().run(
      `INSERT INTO accounts (code, name, account_type, tax_mapping, parent_id, is_active, created_at, updated_at)
       VALUES ('2300', 'Deferred Revenue', 'liability', 'balance_sheet', NULL, 1, datetime('now'), datetime('now'))`
    );
    return accountByCode('2300');
  }

  function migrateSchema() {
    const database = db();
    database.run(`
      CREATE TABLE IF NOT EXISTS team_members (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT '',
        bill_rate REAL NOT NULL DEFAULT 0,
        cost_rate REAL NOT NULL DEFAULT 0,
        is_active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at TEXT
      );
    `);
    database.run(`
      CREATE TABLE IF NOT EXISTS engagements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        deal_id INTEGER,
        quote_id INTEGER,
        name TEXT NOT NULL,
        engagement_type TEXT NOT NULL DEFAULT 'fixed_fee',
        status TEXT NOT NULL DEFAULT 'active',
        start_date TEXT,
        end_date TEXT,
        budget_hours REAL NOT NULL DEFAULT 0,
        budget_amount REAL NOT NULL DEFAULT 0,
        sow_reference TEXT NOT NULL DEFAULT '',
        bill_rate REAL NOT NULL DEFAULT 0,
        next_action TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        monthly_amount REAL NOT NULL DEFAULT 0,
        included_hours REAL NOT NULL DEFAULT 0,
        scope_description TEXT NOT NULL DEFAULT '',
        billing_cadence TEXT NOT NULL DEFAULT 'monthly',
        renewal_date TEXT,
        alert_warn_pct REAL NOT NULL DEFAULT 75,
        alert_high_pct REAL NOT NULL DEFAULT 90,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at TEXT,
        FOREIGN KEY (customer_id) REFERENCES customers(id)
      );
    `);
    database.run(`
      CREATE TABLE IF NOT EXISTS engagement_tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        engagement_id INTEGER NOT NULL,
        customer_id INTEGER NOT NULL,
        description TEXT NOT NULL,
        assignee TEXT NOT NULL DEFAULT '',
        estimated_hours REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'open',
        billable INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at TEXT,
        FOREIGN KEY (engagement_id) REFERENCES engagements(id),
        FOREIGN KEY (customer_id) REFERENCES customers(id)
      );
    `);
    database.run(`
      CREATE TABLE IF NOT EXISTS time_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        engagement_id INTEGER NOT NULL,
        task_id INTEGER,
        member_id INTEGER,
        member_name TEXT NOT NULL DEFAULT '',
        work_date TEXT NOT NULL,
        hours REAL NOT NULL DEFAULT 0,
        description TEXT NOT NULL DEFAULT '',
        billable INTEGER NOT NULL DEFAULT 1,
        bill_rate REAL NOT NULL DEFAULT 0,
        cost_rate REAL NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'draft',
        invoice_id INTEGER,
        timer_started_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        deleted_at TEXT,
        FOREIGN KEY (customer_id) REFERENCES customers(id),
        FOREIGN KEY (engagement_id) REFERENCES engagements(id)
      );
    `);
    database.run(`
      CREATE TABLE IF NOT EXISTS retainer_receipts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        engagement_id INTEGER NOT NULL,
        receipt_date TEXT NOT NULL,
        amount REAL NOT NULL,
        memo TEXT NOT NULL DEFAULT '',
        journal_entry_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (customer_id) REFERENCES customers(id),
        FOREIGN KEY (engagement_id) REFERENCES engagements(id)
      );
    `);
    database.run(`
      CREATE TABLE IF NOT EXISTS retainer_recognitions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        customer_id INTEGER NOT NULL,
        engagement_id INTEGER NOT NULL,
        invoice_id INTEGER,
        recognition_date TEXT NOT NULL,
        amount REAL NOT NULL,
        memo TEXT NOT NULL DEFAULT '',
        journal_entry_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        FOREIGN KEY (customer_id) REFERENCES customers(id),
        FOREIGN KEY (engagement_id) REFERENCES engagements(id)
      );
    `);
    database.run(`CREATE INDEX IF NOT EXISTS idx_engagements_customer ON engagements(customer_id);`);
    database.run(`CREATE INDEX IF NOT EXISTS idx_time_customer ON time_entries(customer_id);`);
    database.run(`CREATE INDEX IF NOT EXISTS idx_time_engagement ON time_entries(engagement_id);`);
    database.run(`CREATE INDEX IF NOT EXISTS idx_time_entries_task ON time_entries(task_id);`);
    ensureColumn('expenses', 'engagement_id', 'INTEGER');
    ensureColumn('expenses', 'pass_through', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('expenses', 'markup_percent', 'REAL NOT NULL DEFAULT 0');
    ensureColumn('expenses', 'rebilled_invoice_id', 'INTEGER');
    ensureColumn('invoices', 'engagement_id', 'INTEGER');
    ensureColumn('invoices', 'work_source', "TEXT NOT NULL DEFAULT ''");
    ensureColumn('invoices', 'suppress_journal', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn('invoices', 'defer_on_post', 'INTEGER NOT NULL DEFAULT 0');
    ensureDeferredAccount();
  }

  function inferType(source) {
    const text = `${source.name || ''} ${source.notes || ''} ${source.tags || ''}`.toLowerCase();
    if (text.includes('retainer')) return 'retainer';
    if (text.includes('t&m') || text.includes('time and material') || text.includes('hourly')) return 'time_materials';
    return 'fixed_fee';
  }

  function ensureFromWonSource(source) {
    if (!source || !source.customer_id) return null;
    const dealId = source.deal_id ? Number(source.deal_id) : null;
    const quoteId = source.quote_id ? Number(source.quote_id) : null;
    if (dealId) {
      const existing = queryAll(`SELECT id FROM engagements WHERE deal_id = ? AND deleted_at IS NULL`, [dealId])[0];
      if (existing) return getEngagement(existing.id);
    } else if (quoteId) {
      const existing = queryAll(`SELECT id FROM engagements WHERE quote_id = ? AND deleted_at IS NULL`, [quoteId])[0];
      if (existing) return getEngagement(existing.id);
    }
    const type = inferType(source);
    const amount = money(source.amount || source.estimated_value || 0);
    return createEngagement({
      customer_id: source.customer_id,
      deal_id: dealId,
      quote_id: quoteId,
      name: String(source.name || 'Engagement').trim() || 'Engagement',
      engagement_type: type,
      status: 'active',
      start_date: today(),
      budget_amount: type === 'time_materials' ? amount : amount,
      monthly_amount: type === 'retainer' ? amount : 0,
      bill_rate: 0,
      notes: String(source.notes || '').trim(),
      next_action: String(source.next_action || '').trim(),
      sow_reference: String(source.sow_reference || '').trim(),
    });
  }

  function mapMember(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      name: row.name || '',
      role: row.role || '',
      bill_rate: money(row.bill_rate),
      cost_rate: money(row.cost_rate),
      is_active: Number(row.is_active) !== 0,
    };
  }

  function listMembers({ activeOnly = false } = {}) {
    let sql = `SELECT * FROM team_members WHERE deleted_at IS NULL`;
    if (activeOnly) sql += ` AND is_active = 1`;
    sql += ` ORDER BY name, id`;
    return rowsFrom(db().exec(sql)).map(mapMember);
  }

  function getMember(id) {
    return (
      mapMember(
        queryAll(`SELECT * FROM team_members WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0]
      ) || null
    );
  }

  function saveMember(payload, existing) {
    const name = String(payload.name ?? existing?.name ?? '').trim();
    if (!name) throw new Error('Team member name is required');
    const role = String(payload.role ?? existing?.role ?? '').trim();
    const bill_rate = money(payload.bill_rate != null ? payload.bill_rate : existing?.bill_rate || 0);
    const cost_rate = money(payload.cost_rate != null ? payload.cost_rate : existing?.cost_rate || 0);
    if (bill_rate < 0 || cost_rate < 0) throw new Error('Rates cannot be negative');
    const is_active =
      payload.is_active == null ? (existing ? existing.is_active : true) : payload.is_active !== false && payload.is_active !== 0;
    return { name, role, bill_rate, cost_rate, is_active: is_active ? 1 : 0 };
  }

  function createMember(payload) {
    const row = saveMember(payload, null);
    db().run(
      `INSERT INTO team_members (name, role, bill_rate, cost_rate, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [row.name, row.role, row.bill_rate, row.cost_rate, row.is_active]
    );
    const id = lastId();
    audit('team_member', id, 'created', row.name);
    persist();
    return getMember(id);
  }

  function updateMember(id, payload) {
    const existing = getMember(id);
    if (!existing) throw new Error('Team member not found');
    const row = saveMember(payload, existing);
    db().run(
      `UPDATE team_members SET name=?, role=?, bill_rate=?, cost_rate=?, is_active=?, updated_at=datetime('now') WHERE id=?`,
      [row.name, row.role, row.bill_rate, row.cost_rate, row.is_active, Number(id)]
    );
    audit('team_member', id, 'updated', row.name);
    persist();
    return getMember(id);
  }

  function deleteMember(id) {
    const existing = getMember(id);
    if (!existing) throw new Error('Team member not found');
    db().run(`UPDATE team_members SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [Number(id)]);
    audit('team_member', id, 'deleted', existing.name);
    persist();
    return { ok: true };
  }

  function thresholds(payload, existing) {
    const warn = Number(payload.alert_warn_pct != null ? payload.alert_warn_pct : existing?.alert_warn_pct ?? 75);
    const high = Number(payload.alert_high_pct != null ? payload.alert_high_pct : existing?.alert_high_pct ?? 90);
    if (!Number.isFinite(warn) || !Number.isFinite(high) || warn < 0 || high > 100 || warn > high) {
      throw new Error('Burn alerts must sit between 0 and 100, with the high alert at or above the warning');
    }
    return { alert_warn_pct: Math.round(warn * 10) / 10, alert_high_pct: Math.round(high * 10) / 10 };
  }

  function engagementFields(payload, existing) {
    const customer_id = Number(payload.customer_id != null ? payload.customer_id : existing?.customer_id);
    requireCustomer(customer_id);
    const name = String(payload.name ?? existing?.name ?? '').trim();
    if (!name) throw new Error('Engagement name is required');
    const engagement_type = String(payload.engagement_type ?? existing?.engagement_type ?? 'fixed_fee').toLowerCase();
    if (!ENGAGEMENT_TYPES.has(engagement_type)) throw new Error('Type must be retainer, fixed fee, or time and materials');
    const status = String(payload.status ?? existing?.status ?? 'active').toLowerCase();
    if (!ENGAGEMENT_STATUSES.has(status)) throw new Error('Status must be active, paused, or closed');
    const cadence = String(payload.billing_cadence ?? existing?.billing_cadence ?? 'monthly').toLowerCase();
    if (!CADENCES.has(cadence)) throw new Error('Billing cadence must be monthly, quarterly, annual, or milestone');
    const limits = thresholds(payload, existing);
    const hours = (value, fallback) => {
      const n = money(value != null ? value : fallback || 0);
      if (n < 0) throw new Error('Hours and amounts cannot be negative');
      return n;
    };
    return {
      customer_id,
      deal_id: payload.deal_id != null ? Number(payload.deal_id) || null : existing?.deal_id || null,
      quote_id: payload.quote_id != null ? Number(payload.quote_id) || null : existing?.quote_id || null,
      name,
      engagement_type,
      status,
      start_date: dateOrNull(payload.start_date !== undefined ? payload.start_date : existing?.start_date, 'Start date'),
      end_date: dateOrNull(payload.end_date !== undefined ? payload.end_date : existing?.end_date, 'End date'),
      budget_hours: hours(payload.budget_hours, existing?.budget_hours),
      budget_amount: hours(payload.budget_amount, existing?.budget_amount),
      sow_reference: String(payload.sow_reference ?? existing?.sow_reference ?? '').trim(),
      bill_rate: hours(payload.bill_rate, existing?.bill_rate),
      next_action: String(payload.next_action ?? existing?.next_action ?? '').trim(),
      notes: String(payload.notes ?? existing?.notes ?? '').trim(),
      monthly_amount: hours(payload.monthly_amount, existing?.monthly_amount),
      included_hours: hours(payload.included_hours, existing?.included_hours),
      scope_description: String(payload.scope_description ?? existing?.scope_description ?? '').trim(),
      billing_cadence: cadence,
      renewal_date: dateOrNull(payload.renewal_date !== undefined ? payload.renewal_date : existing?.renewal_date, 'Renewal date'),
      alert_warn_pct: limits.alert_warn_pct,
      alert_high_pct: limits.alert_high_pct,
    };
  }

  function monthKey(dateText) {
    return String(dateText || today()).slice(0, 7);
  }

  function deferredBalance(engagementId) {
    const id = Number(engagementId);
    const receipts = queryAll(`SELECT COALESCE(SUM(amount),0) AS amount FROM retainer_receipts WHERE engagement_id = ?`, [id])[0];
    const recognized = queryAll(`SELECT COALESCE(SUM(amount),0) AS amount FROM retainer_recognitions WHERE engagement_id = ?`, [id])[0];
    const deferredInvoices = queryAll(`SELECT COALESCE(SUM(total - sales_tax_amount),0) AS amount
         FROM invoices
         WHERE deleted_at IS NULL AND engagement_id = ?
           AND defer_on_post = 1 AND journal_entry_id IS NOT NULL AND status != 'void'`, [id])[0];
    return money(Number(receipts?.amount || 0) + Number(deferredInvoices?.amount || 0) - Number(recognized?.amount || 0));
  }

  function burnFor(row) {
    const id = Number(row.id);
    const period = monthKey(today());
    const time = queryAll(
      `SELECT
         COALESCE(SUM(CASE WHEN timer_started_at IS NULL THEN hours ELSE 0 END),0) AS hours,
         COALESCE(SUM(CASE WHEN timer_started_at IS NULL THEN hours * cost_rate ELSE 0 END),0) AS labor_cost,
         COALESCE(SUM(CASE WHEN timer_started_at IS NULL AND billable = 1 AND status = 'approved' AND invoice_id IS NULL THEN hours * bill_rate ELSE 0 END),0) AS unbilled,
         COALESCE(SUM(CASE WHEN timer_started_at IS NULL AND substr(work_date,1,7) = ? THEN hours ELSE 0 END),0) AS period_hours,
         COALESCE(SUM(CASE WHEN timer_started_at IS NULL AND billable = 1 AND substr(work_date,1,7) = ? THEN hours * bill_rate ELSE 0 END),0) AS period_amount
       FROM time_entries
       WHERE deleted_at IS NULL AND engagement_id = ?`,
      [period, period, id]
    )[0] || {};
    const pass = queryAll(`SELECT COALESCE(SUM(amount),0) AS cost FROM expenses
         WHERE deleted_at IS NULL AND pass_through = 1 AND engagement_id = ?`, [id])[0] || {};
    const openTasks = queryAll(`SELECT COUNT(*) AS c FROM engagement_tasks
         WHERE deleted_at IS NULL AND engagement_id = ? AND status != 'done'`, [id])[0];
    const lifetimeHours = money(time.hours);
    const lifetimeCost = money(Number(time.labor_cost || 0) + Number(pass.cost || 0));
    const periodHours = money(time.period_hours);
    const periodAmount = money(time.period_amount);
    const parts = [];
    if (row.engagement_type === 'retainer') {
      if (Number(row.included_hours) > 0) parts.push((periodHours / Number(row.included_hours)) * 100);
      if (Number(row.monthly_amount) > 0) parts.push((periodAmount / Number(row.monthly_amount)) * 100);
    } else if (row.engagement_type === 'fixed_fee') {
      if (Number(row.budget_hours) > 0) parts.push((lifetimeHours / Number(row.budget_hours)) * 100);
      if (Number(row.budget_amount) > 0) parts.push((lifetimeCost / Number(row.budget_amount)) * 100);
    } else {
      if (Number(row.budget_hours) > 0) parts.push((lifetimeHours / Number(row.budget_hours)) * 100);
      if (Number(row.budget_amount) > 0) parts.push((money(time.unbilled) / Number(row.budget_amount)) * 100);
    }
    const consumed = parts.length ? Math.round(Math.max(...parts) * 10) / 10 : 0;
    const warn = Number(row.alert_warn_pct) || 75;
    const high = Number(row.alert_high_pct) || 90;
    let alert = '';
    if (consumed >= high) alert = 'high';
    else if (consumed >= warn) alert = 'warn';
    return {
      period,
      lifetime_hours: lifetimeHours,
      lifetime_cost: lifetimeCost,
      period_hours: periodHours,
      period_amount: periodAmount,
      unbilled_amount: money(time.unbilled),
      deferred_balance: deferredBalance(id),
      open_tasks: Number(openTasks?.c || 0),
      consumed_percent: consumed,
      alert,
    };
  }

  function mapEngagement(row, withBurn = true) {
    if (!row) return null;
    const burn = withBurn ? burnFor(row) : null;
    return {
      id: Number(row.id),
      customer_id: Number(row.customer_id),
      customer_name: row.customer_name || '',
      deal_id: row.deal_id == null ? null : Number(row.deal_id),
      quote_id: row.quote_id == null ? null : Number(row.quote_id),
      name: row.name || '',
      engagement_type: row.engagement_type,
      status: row.status,
      start_date: row.start_date || '',
      end_date: row.end_date || '',
      budget_hours: money(row.budget_hours),
      budget_amount: money(row.budget_amount),
      sow_reference: row.sow_reference || '',
      bill_rate: money(row.bill_rate),
      next_action: row.next_action || '',
      notes: row.notes || '',
      monthly_amount: money(row.monthly_amount),
      included_hours: money(row.included_hours),
      scope_description: row.scope_description || '',
      billing_cadence: row.billing_cadence || 'monthly',
      renewal_date: row.renewal_date || '',
      alert_warn_pct: Number(row.alert_warn_pct) || 75,
      alert_high_pct: Number(row.alert_high_pct) || 90,
      ...(burn || {}),
    };
  }

  function engagementSelect(whereSql, params = []) {
    return queryAll(
      `SELECT e.*, c.name AS customer_name
       FROM engagements e
       JOIN customers c ON c.id = e.customer_id
       WHERE e.deleted_at IS NULL${whereSql}`,
      params
    );
  }

  function listEngagements({ search = '', customer_id = '', status = '', engagement_type = '' } = {}) {
    const params = [];
    let where = '';
    if (customer_id) {
      where += ` AND e.customer_id = ?`;
      params.push(Number(customer_id));
    }
    if (status) {
      where += ` AND e.status = ?`;
      params.push(String(status).toLowerCase());
    }
    if (engagement_type) {
      where += ` AND e.engagement_type = ?`;
      params.push(String(engagement_type).toLowerCase());
    }
    if (search) {
      const like = `%${String(search).trim().toLowerCase()}%`;
      where += ` AND (lower(e.name) LIKE ? OR lower(c.name) LIKE ?)`;
      params.push(like, like);
    }
    where += ` ORDER BY CASE e.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, c.name, e.name`;
    return engagementSelect(where, params).map((row) => mapEngagement(row, true));
  }

  function getEngagement(id) {
    const row = engagementSelect(` AND e.id = ?`, [Number(id)])[0];
    if (!row) return null;
    const engagement = mapEngagement(row, true);
    engagement.tasks = listTasks({ engagement_id: id });
    engagement.time_entries = listTime({ engagement_id: id }).slice(0, 30);
    engagement.economics = economics({ engagement_id: id, year: Number(today().slice(0, 4)) });
    return engagement;
  }

  function insertEngagement(fields) {
    db().run(
      `INSERT INTO engagements
        (customer_id, deal_id, quote_id, name, engagement_type, status, start_date, end_date,
         budget_hours, budget_amount, sow_reference, bill_rate, next_action, notes,
         monthly_amount, included_hours, scope_description, billing_cadence, renewal_date,
         alert_warn_pct, alert_high_pct, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [
        fields.customer_id,
        fields.deal_id,
        fields.quote_id,
        fields.name,
        fields.engagement_type,
        fields.status,
        fields.start_date,
        fields.end_date,
        fields.budget_hours,
        fields.budget_amount,
        fields.sow_reference,
        fields.bill_rate,
        fields.next_action,
        fields.notes,
        fields.monthly_amount,
        fields.included_hours,
        fields.scope_description,
        fields.billing_cadence,
        fields.renewal_date,
        fields.alert_warn_pct,
        fields.alert_high_pct,
      ]
    );
    return lastId();
  }

  function createEngagement(payload) {
    const fields = engagementFields(payload, null);
    const id = insertEngagement(fields);
    audit('engagement', id, 'created', fields.name);
    persist();
    return getEngagement(id);
  }

  function updateEngagement(id, payload) {
    const existing = getEngagement(id);
    if (!existing) throw new Error('Engagement not found');
    const fields = engagementFields(payload, existing);
    db().run(
      `UPDATE engagements SET customer_id=?, name=?, engagement_type=?, status=?, start_date=?, end_date=?,
        budget_hours=?, budget_amount=?, sow_reference=?, bill_rate=?, next_action=?, notes=?,
        monthly_amount=?, included_hours=?, scope_description=?, billing_cadence=?, renewal_date=?,
        alert_warn_pct=?, alert_high_pct=?, updated_at=datetime('now')
       WHERE id=?`,
      [
        fields.customer_id,
        fields.name,
        fields.engagement_type,
        fields.status,
        fields.start_date,
        fields.end_date,
        fields.budget_hours,
        fields.budget_amount,
        fields.sow_reference,
        fields.bill_rate,
        fields.next_action,
        fields.notes,
        fields.monthly_amount,
        fields.included_hours,
        fields.scope_description,
        fields.billing_cadence,
        fields.renewal_date,
        fields.alert_warn_pct,
        fields.alert_high_pct,
        Number(id),
      ]
    );
    audit('engagement', id, 'updated', fields.name);
    persist();
    return getEngagement(id);
  }

  function deleteEngagement(id) {
    const existing = getEngagement(id);
    if (!existing) throw new Error('Engagement not found');
    db().run(`UPDATE engagements SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [Number(id)]);
    audit('engagement', id, 'deleted', existing.name);
    persist();
    return { ok: true };
  }

  function assertEngagement(id, customerId) {
    const engagementId = Number(id);
    if (!Number.isFinite(engagementId) || engagementId <= 0) throw new Error('Project is required');
    const engagement = getEngagement(engagementId);
    if (!engagement) throw new Error('Project not found');
    if (customerId && Number(engagement.customer_id) !== Number(customerId)) {
      throw new Error('Project belongs to a different customer');
    }
    return engagement;
  }

  function mapTask(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      engagement_id: Number(row.engagement_id),
      customer_id: Number(row.customer_id),
      description: row.description || '',
      assignee: row.assignee || '',
      estimated_hours: money(row.estimated_hours),
      status: row.status || 'open',
      billable: Number(row.billable) !== 0,
    };
  }

  function listTasks({ engagement_id = '', customer_id = '' } = {}) {
    const params = [];
    let sql = `SELECT * FROM engagement_tasks WHERE deleted_at IS NULL`;
    if (engagement_id) {
      sql += ` AND engagement_id = ?`;
      params.push(Number(engagement_id));
    }
    if (customer_id) {
      sql += ` AND customer_id = ?`;
      params.push(Number(customer_id));
    }
    sql += ` ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, id`;
    return queryAll(sql, params).map(mapTask);
  }

  function createTask(payload) {
    const engagement = assertEngagement(payload.engagement_id, payload.customer_id || null);
    const description = String(payload.description || '').trim();
    if (!description) throw new Error('Task description is required');
    const status = String(payload.status || 'open').toLowerCase();
    if (!TASK_STATUSES.has(status)) throw new Error('Task status must be open, in progress, or done');
    const estimated = money(payload.estimated_hours || 0);
    if (estimated < 0) throw new Error('Estimated hours cannot be negative');
    const billable = flag(payload.billable, true);
    db().run(
      `INSERT INTO engagement_tasks
        (engagement_id, customer_id, description, assignee, estimated_hours, status, billable, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [
        engagement.id,
        engagement.customer_id,
        description,
        String(payload.assignee || '').trim(),
        estimated,
        status,
        billable,
      ]
    );
    const id = lastId();
    audit('engagement_task', id, 'created', description);
    persist();
    return mapTask(queryAll(`SELECT * FROM engagement_tasks WHERE id = ?`, [id])[0]);
  }

  function updateTask(id, payload) {
    const existing = mapTask(
      queryAll(`SELECT * FROM engagement_tasks WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0]
    );
    if (!existing) throw new Error('Task not found');
    const description = String(payload.description ?? existing.description).trim();
    if (!description) throw new Error('Task description is required');
    const status = String(payload.status ?? existing.status).toLowerCase();
    if (!TASK_STATUSES.has(status)) throw new Error('Task status must be open, in progress, or done');
    const estimated = money(payload.estimated_hours != null ? payload.estimated_hours : existing.estimated_hours);
    if (estimated < 0) throw new Error('Estimated hours cannot be negative');
    const billable = payload.billable == null ? (existing.billable ? 1 : 0) : flag(payload.billable, true);
    db().run(
      `UPDATE engagement_tasks SET description=?, assignee=?, estimated_hours=?, status=?, billable=?, updated_at=datetime('now') WHERE id=?`,
      [description, String(payload.assignee ?? existing.assignee).trim(), estimated, status, billable, Number(id)]
    );
    audit('engagement_task', id, 'updated', description);
    persist();
    return mapTask(queryAll(`SELECT * FROM engagement_tasks WHERE id = ?`, [Number(id)])[0]);
  }

  function deleteTask(id) {
    const existing = queryAll(`SELECT * FROM engagement_tasks WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0];
    if (!existing) throw new Error('Task not found');
    db().run(`UPDATE engagement_tasks SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [Number(id)]);
    audit('engagement_task', id, 'deleted', existing.description || '');
    persist();
    return { ok: true };
  }

  function flag(value, fallback) {
    if (value == null || value === '') return fallback ? 1 : 0;
    if (value === true || value === 1 || value === '1' || value === 'true') return 1;
    if (value === false || value === 0 || value === '0' || value === 'false') return 0;
    throw new Error('Billable status is required');
  }

  function requireBillable(value) {
    if (value == null || value === '') throw new Error('Choose billable or non-billable');
    return flag(value, false);
  }

  function mapTime(row) {
    if (!row) return null;
    return {
      id: Number(row.id),
      customer_id: Number(row.customer_id),
      customer_name: row.customer_name || '',
      engagement_id: Number(row.engagement_id),
      engagement_name: row.engagement_name || '',
      task_id: row.task_id == null ? null : Number(row.task_id),
      task_description: row.task_description || '',
      member_id: row.member_id == null ? null : Number(row.member_id),
      member_name: row.member_name || '',
      work_date: row.work_date || '',
      hours: money(row.hours),
      description: row.description || '',
      billable: Number(row.billable) !== 0,
      bill_rate: money(row.bill_rate),
      cost_rate: money(row.cost_rate),
      amount: money(Number(row.hours || 0) * Number(row.bill_rate || 0)),
      cost_amount: money(Number(row.hours || 0) * Number(row.cost_rate || 0)),
      status: row.status || 'draft',
      invoice_id: row.invoice_id == null ? null : Number(row.invoice_id),
      running: !!row.timer_started_at,
      timer_started_at: row.timer_started_at || '',
    };
  }

  function timeSql(where) {
    return `SELECT t.*, c.name AS customer_name, e.name AS engagement_name, k.description AS task_description
      FROM time_entries t
      JOIN customers c ON c.id = t.customer_id
      JOIN engagements e ON e.id = t.engagement_id
      LEFT JOIN engagement_tasks k ON k.id = t.task_id
      WHERE t.deleted_at IS NULL${where}`;
  }

  function listTime({ customer_id = '', engagement_id = '', status = '', search = '', unbilled = false } = {}) {
    const params = [];
    let where = '';
    if (customer_id) {
      where += ` AND t.customer_id = ?`;
      params.push(Number(customer_id));
    }
    if (engagement_id) {
      where += ` AND t.engagement_id = ?`;
      params.push(Number(engagement_id));
    }
    if (status) {
      where += ` AND t.status = ?`;
      params.push(String(status).toLowerCase());
    }
    if (unbilled) where += ` AND t.invoice_id IS NULL AND t.billable = 1 AND t.status = 'approved' AND t.timer_started_at IS NULL`;
    if (search) {
      const like = `%${String(search).trim().toLowerCase()}%`;
      where += ` AND (lower(t.description) LIKE ? OR lower(c.name) LIKE ? OR lower(e.name) LIKE ? OR lower(t.member_name) LIKE ?)`;
      params.push(like, like, like, like);
    }
    where += ` ORDER BY CASE WHEN t.timer_started_at IS NULL THEN 1 ELSE 0 END, t.work_date DESC, t.id DESC`;
    return queryAll(timeSql(where), params).map(mapTime);
  }

  function getTime(id) {
    return mapTime(queryAll(timeSql(` AND t.id = ?`), [Number(id)])[0]) || null;
  }

  function ratesFor(payload, engagement, member) {
    const bill =
      payload.bill_rate != null && payload.bill_rate !== ''
        ? money(payload.bill_rate)
        : money(member?.bill_rate || engagement.bill_rate || 0);
    const cost =
      payload.cost_rate != null && payload.cost_rate !== ''
        ? money(payload.cost_rate)
        : money(member?.cost_rate || 0);
    if (bill < 0 || cost < 0) throw new Error('Rates cannot be negative');
    return { bill_rate: bill, cost_rate: cost };
  }

  function createTime(payload) {
    if (!payload.customer_id) throw new Error('Customer is required');
    if (!payload.engagement_id) throw new Error('Project is required');
    const engagement = assertEngagement(payload.engagement_id, payload.customer_id);
    const description = String(payload.description || '').trim();
    if (!description) throw new Error('Description is required');
    const billable = requireBillable(payload.billable);
    const work_date = dateOrNull(payload.work_date || today(), 'Work date');
    const hours = money(payload.hours);
    if (!(hours > 0)) throw new Error('Hours must be greater than zero');
    if (hours > 24) throw new Error('Hours cannot exceed 24 on one entry');
    const status = String(payload.status || 'draft').toLowerCase();
    if (!TIME_STATUSES.has(status)) throw new Error('Time status must be draft or approved');
    let member = null;
    if (payload.member_id) {
      member = getMember(payload.member_id);
      if (!member) throw new Error('Team member not found');
    }
    let task_id = null;
    if (payload.task_id) {
      const task = listTasks({ engagement_id: engagement.id }).find((item) => item.id === Number(payload.task_id));
      if (!task) throw new Error('Task not found on this project');
      task_id = task.id;
    }
    const rates = ratesFor(payload, engagement, member);
    const member_name = member?.name || String(payload.member_name || '').trim();
    db().run(
      `INSERT INTO time_entries
        (customer_id, engagement_id, task_id, member_id, member_name, work_date, hours, description,
         billable, bill_rate, cost_rate, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [
        engagement.customer_id,
        engagement.id,
        task_id,
        member ? member.id : null,
        member_name,
        work_date,
        hours,
        description,
        billable,
        rates.bill_rate,
        rates.cost_rate,
        status,
      ]
    );
    const id = lastId();
    audit('time_entry', id, 'created', description);
    persist();
    return getTime(id);
  }

  function updateTime(id, payload) {
    const existing = getTime(id);
    if (!existing) throw new Error('Time entry not found');
    if (existing.invoice_id) throw new Error('Invoiced time cannot be edited');
    if (existing.running) throw new Error('Stop the timer before editing this entry');
    if (existing.status === 'approved' && payload.status !== 'draft') {
      throw new Error('Approved time has to be moved back to draft before editing');
    }
    const description = String(payload.description ?? existing.description).trim();
    if (!description) throw new Error('Description is required');
    const billable = payload.billable == null ? (existing.billable ? 1 : 0) : requireBillable(payload.billable);
    const hours = money(payload.hours != null ? payload.hours : existing.hours);
    if (!(hours > 0)) throw new Error('Hours must be greater than zero');
    if (hours > 24) throw new Error('Hours cannot exceed 24 on one entry');
    const status = String(payload.status ?? existing.status).toLowerCase();
    if (!TIME_STATUSES.has(status)) throw new Error('Time status must be draft or approved');
    const work_date = dateOrNull(payload.work_date || existing.work_date, 'Work date');
    db().run(
      `UPDATE time_entries SET work_date=?, hours=?, description=?, billable=?, status=?,
        bill_rate=?, cost_rate=?, updated_at=datetime('now') WHERE id=?`,
      [
        work_date,
        hours,
        description,
        billable,
        status,
        money(payload.bill_rate != null ? payload.bill_rate : existing.bill_rate),
        money(payload.cost_rate != null ? payload.cost_rate : existing.cost_rate),
        Number(id),
      ]
    );
    audit('time_entry', id, 'updated', description);
    persist();
    return getTime(id);
  }

  function approveTime(payload = {}) {
    const ids = [];
    if (payload.id) ids.push(Number(payload.id));
    else {
      listTime({
        customer_id: payload.customer_id || '',
        engagement_id: payload.engagement_id || '',
        status: 'draft',
      })
        .filter((entry) => !entry.running && entry.hours > 0)
        .forEach((entry) => ids.push(entry.id));
    }
    if (!ids.length) throw new Error('No draft time to approve');
    ids.forEach((id) => {
      const entry = getTime(id);
      if (!entry) throw new Error('Time entry not found');
      if (entry.running) throw new Error('Stop the timer before approving time');
      if (!(entry.hours > 0)) throw new Error('Time needs hours before it can be approved');
      db().run(`UPDATE time_entries SET status='approved', updated_at=datetime('now') WHERE id=?`, [id]);
      audit('time_entry', id, 'approved', entry.description);
    });
    persist();
    return ids.map((id) => getTime(id));
  }

  function deleteTime(id) {
    const existing = getTime(id);
    if (!existing) throw new Error('Time entry not found');
    if (existing.invoice_id) throw new Error('Invoiced time cannot be removed');
    db().run(`UPDATE time_entries SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [Number(id)]);
    audit('time_entry', id, 'deleted', existing.description);
    persist();
    return { ok: true };
  }

  function runningTimer() {
    return mapTime(rowsFrom(db().exec(timeSql(` AND t.timer_started_at IS NOT NULL`)))[0]) || null;
  }

  function startTimer(payload) {
    if (runningTimer()) throw new Error('Stop the running timer before starting another');
    if (!payload.customer_id) throw new Error('Customer is required');
    if (!payload.engagement_id) throw new Error('Project is required');
    const engagement = assertEngagement(payload.engagement_id, payload.customer_id);
    const billable = requireBillable(payload.billable);
    let member = null;
    if (payload.member_id) {
      member = getMember(payload.member_id);
      if (!member) throw new Error('Team member not found');
    }
    const rates = ratesFor(payload, engagement, member);
    const description = String(payload.description || '').trim() || 'Timer';
    db().run(
      `INSERT INTO time_entries
        (customer_id, engagement_id, task_id, member_id, member_name, work_date, hours, description,
         billable, bill_rate, cost_rate, status, timer_started_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'draft', ?, datetime('now'), datetime('now'))`,
      [
        engagement.customer_id,
        engagement.id,
        payload.task_id ? Number(payload.task_id) : null,
        member ? member.id : null,
        member?.name || String(payload.member_name || '').trim(),
        today(),
        description,
        billable,
        rates.bill_rate,
        rates.cost_rate,
        new Date().toISOString(),
      ]
    );
    const id = lastId();
    audit('time_entry', id, 'timer_started', description);
    persist();
    return getTime(id);
  }

  function stopTimer(id) {
    const existing = getTime(id || runningTimer()?.id);
    if (!existing || !existing.running) throw new Error('No running timer');
    const started = Date.parse(existing.timer_started_at);
    const elapsed = Number.isFinite(started) ? (Date.now() - started) / 3600000 : 0.01;
    let hours = Math.round(elapsed * 100) / 100;
    if (hours < 0.01) hours = 0.01;
    if (hours > 24) hours = 24;
    db().run(
      `UPDATE time_entries SET hours=?, timer_started_at=NULL, updated_at=datetime('now') WHERE id=?`,
      [hours, existing.id]
    );
    audit('time_entry', existing.id, 'timer_stopped', String(hours));
    persist();
    return getTime(existing.id);
  }

  function recordRetainerReceipt(payload) {
    const engagement = assertEngagement(payload.engagement_id, payload.customer_id);
    const amount = money(payload.amount);
    if (!(amount > 0)) throw new Error('Advance amount must be greater than zero');
    const receipt_date = dateOrNull(payload.receipt_date || today(), 'Receipt date');
    const memo = String(payload.memo || '').trim() || `Retainer advance · ${engagement.name}`;
    const cash = accountByCode('1000');
    const deferred = ensureDeferredAccount();
    if (!cash || !deferred) throw new Error('Cash or deferred revenue account is missing');
    db().run(
      `INSERT INTO retainer_receipts (customer_id, engagement_id, receipt_date, amount, memo, created_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`,
      [engagement.customer_id, engagement.id, receipt_date, amount, memo]
    );
    const id = lastId();
    const entry = createJournalEntry({
      entry_date: receipt_date,
      memo,
      source_type: 'retainer_receipt',
      source_id: id,
      lines: [
        { account_id: cash.id, description: memo, debit: amount, credit: 0 },
        { account_id: deferred.id, description: memo, debit: 0, credit: amount },
      ],
    });
    db().run(`UPDATE retainer_receipts SET journal_entry_id=? WHERE id=?`, [entry.id, id]);
    audit('retainer_receipt', id, 'created', memo);
    persist();
    return {
      id,
      engagement_id: engagement.id,
      customer_id: engagement.customer_id,
      amount,
      receipt_date,
      memo,
      journal_entry_id: entry.id,
      deferred_balance: deferredBalance(engagement.id),
    };
  }

  function recognizeRetainer(payload) {
    const engagement = assertEngagement(payload.engagement_id, payload.customer_id);
    const requested = money(payload.amount);
    if (!(requested > 0)) throw new Error('Recognition amount must be greater than zero');
    const available = deferredBalance(engagement.id);
    if (requested > available) {
      throw new Error(`Deferred retainer is ${available.toFixed(2)}, less than ${requested.toFixed(2)}`);
    }
    const recognition_date = dateOrNull(payload.recognition_date || today(), 'Recognition date');
    const memo = String(payload.memo || '').trim() || `Recognize retainer · ${engagement.name}`;
    const deferred = ensureDeferredAccount();
    const revenue = accountByCode('4000');
    if (!deferred || !revenue) throw new Error('Deferred revenue or income account is missing');
    db().run(
      `INSERT INTO retainer_recognitions
        (customer_id, engagement_id, invoice_id, recognition_date, amount, memo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
      [engagement.customer_id, engagement.id, payload.invoice_id ? Number(payload.invoice_id) : null, recognition_date, requested, memo]
    );
    const id = lastId();
    try {
      const entry = createJournalEntry({
        entry_date: recognition_date,
        memo,
        source_type: 'retainer_recognition',
        source_id: id,
        lines: [
          { account_id: deferred.id, description: memo, debit: requested, credit: 0 },
          { account_id: revenue.id, description: memo, debit: 0, credit: requested },
        ],
      });
      db().run(`UPDATE retainer_recognitions SET journal_entry_id=? WHERE id=?`, [entry.id, id]);
      audit('retainer_recognition', id, 'created', memo);
      persist();
      return {
        id,
        amount: requested,
        journal_entry_id: entry.id,
        deferred_balance: deferredBalance(engagement.id),
      };
    } catch (error) {
      db().run(`DELETE FROM retainer_recognitions WHERE id=?`, [id]);
      persist();
      throw error;
    }
  }

  function postDeferredInvoice(invoice) {
    const deferred = ensureDeferredAccount();
    const ar = accountByCode('1100');
    const tax = accountByCode('2100');
    if (!deferred || !ar) throw new Error('Deferred revenue or accounts receivable is missing');
    const taxAmount = money(invoice.sales_tax_amount || 0);
    const deferredAmount = money(Number(invoice.total) - taxAmount);
    const label = `Retainer invoice ${invoice.id}`;
    const lines = [{ account_id: ar.id, description: label, debit: money(invoice.total), credit: 0 }];
    if (deferredAmount > 0) lines.push({ account_id: deferred.id, description: label, debit: 0, credit: deferredAmount });
    if (taxAmount > 0) {
      if (!tax) throw new Error('Sales tax payable account is missing');
      lines.push({ account_id: tax.id, description: label, debit: 0, credit: taxAmount });
    }
    const entry = createJournalEntry({
      entry_date: invoice.issue_date || today(),
      memo: invoice.notes || label,
      source_type: 'invoice_deferred',
      source_id: invoice.id,
      lines,
    });
    db().run(`UPDATE invoices SET journal_entry_id=? WHERE id=?`, [entry.id, Number(invoice.id)]);
    persist();
    return entry;
  }

  function recordPassThrough(payload) {
    const engagement = assertEngagement(payload.engagement_id, payload.customer_id);
    const amount = money(payload.amount);
    if (!(amount > 0)) throw new Error('Pass-through amount must be greater than zero');
    const markup = money(payload.markup_percent || 0);
    if (markup < 0) throw new Error('Markup cannot be negative');
    const cogs = accountByCode('5000');
    const expense = createExpense({
      amount,
      date: payload.date || today(),
      account_id: payload.account_id || cogs?.id,
      vendor_id: payload.vendor_id || null,
      category: 'Pass-through',
      notes: String(payload.notes || payload.description || '').trim() || `Pass-through · ${engagement.name}`,
      customer_id: engagement.customer_id,
      engagement_id: engagement.id,
      pass_through: 1,
      markup_percent: markup,
    });
    return expense;
  }

  function draftWorkInvoice(payload) {
    if (!payload.customer_id) throw new Error('Customer is required');
    if (!payload.engagement_id) throw new Error('Project is required');
    const engagement = assertEngagement(payload.engagement_id, payload.customer_id);
    const includeTime = !!payload.include_time;
    const includeRetainer = !!payload.include_retainer;
    const includeFixed = !!payload.include_fixed;
    const includePass = !!payload.include_passthrough;
    if (!includeTime && !includeRetainer && !includeFixed && !includePass) {
      throw new Error('Choose time, a retainer draw, a fixed amount, or pass-through costs');
    }
    const items = [];
    const timeIds = [];
    const expenseIds = [];
    let retainerPlan = null;

    if (includeRetainer && (includeTime || includeFixed || includePass)) {
      throw new Error('Draft the retainer on its own invoice. Time, fixed fees, and pass-through costs use a separate invoice.');
    }

    if (includeTime) {
      const entries = listTime({ engagement_id: engagement.id, unbilled: true });
      if (!entries.length) throw new Error('No approved billable time is waiting to invoice');
      entries.forEach((entry) => {
        if (!(entry.bill_rate > 0)) throw new Error(`Time on ${entry.work_date} has no bill rate`);
        items.push({
          description: `${entry.work_date} · ${entry.member_name || 'Team'} · ${entry.description}`,
          quantity: entry.hours,
          unit_price: entry.bill_rate,
          taxable: false,
        });
        timeIds.push(entry.id);
      });
    }

    if (includeFixed) {
      const amount = money(payload.fixed_amount != null ? payload.fixed_amount : engagement.budget_amount);
      if (!(amount > 0)) throw new Error('Fixed amount must be greater than zero');
      items.push({
        description: payload.fixed_description || engagement.name,
        quantity: 1,
        unit_price: amount,
        taxable: false,
      });
    }

    if (includePass) {
      const expenses = queryAll(`SELECT * FROM expenses
           WHERE deleted_at IS NULL AND pass_through = 1 AND engagement_id = ?
             AND rebilled_invoice_id IS NULL`, [engagement.id]);
      if (!expenses.length) throw new Error('No unreimbursed pass-through costs on this project');
      expenses.forEach((expense) => {
        const markup = money(expense.markup_percent || 0);
        const price = money(Number(expense.amount) * (1 + markup / 100));
        items.push({
          description: `Pass-through · ${expense.notes || expense.category || 'Cost'}`,
          quantity: 1,
          unit_price: price,
          taxable: false,
        });
        expenseIds.push(Number(expense.id));
      });
    }

    if (includeRetainer) {
      const amount = money(payload.retainer_amount != null ? payload.retainer_amount : engagement.monthly_amount);
      if (!(amount > 0)) throw new Error('Retainer amount must be greater than zero');
      const balance = deferredBalance(engagement.id);
      const mode = String(payload.retainer_mode || 'auto');
      if (mode === 'draw' || (mode === 'auto' && balance >= amount)) {
        if (balance + 0.001 < amount) {
          throw new Error(
            `Deferred retainer is ${balance.toFixed(2)}, less than the ${amount.toFixed(2)} draw. Record the rest as an advance, or bill the retainer instead.`
          );
        }
        retainerPlan = { amount, recognize: true, suppress: true, defer: false };
      } else if (mode === 'bill' || (mode === 'auto' && balance === 0)) {
        retainerPlan = { amount, recognize: false, suppress: false, defer: true };
      } else {
        throw new Error(
          `Deferred retainer is ${balance.toFixed(2)}, which does not cover a ${amount.toFixed(2)} draw. Record the rest as an advance, or bill the retainer.`
        );
      }
      const period = monthKey(payload.issue_date || today());
      items.push({
        description: `Retainer · ${engagement.name} · ${period}`,
        quantity: 1,
        unit_price: amount,
        taxable: false,
      });
    }

    const sources = [
      includeTime ? 'time' : '',
      includeRetainer ? 'retainer' : '',
      includeFixed ? 'fixed' : '',
      includePass ? 'passthrough' : '',
    ].filter(Boolean);
    const work_source = sources.length === 1 ? sources[0] : 'mixed';
    const billingLabels = {
      time: 'Time and materials',
      retainer: 'Retainer',
      fixed: 'Fixed fee',
      passthrough: 'Pass-through expenses',
      mixed: 'Mixed billing',
    };
    const billing_model = billingLabels[work_source] || work_source;
    let invoice;
    try {
      invoice = createInvoice({
        customer_id: engagement.customer_id,
        status: 'draft',
        issue_date: payload.issue_date || today(),
        notes:
          payload.notes ||
          `Billing model: ${billing_model}. Draft from ${engagement.name}. Review before sending.`,
        taxable: false,
        items,
      });
      db().run(
        `UPDATE invoices SET engagement_id=?, work_source=?, suppress_journal=?, defer_on_post=? WHERE id=?`,
        [
          engagement.id,
          work_source,
          retainerPlan?.suppress ? 1 : 0,
          retainerPlan?.defer ? 1 : 0,
          invoice.id,
        ]
      );
      timeIds.forEach((timeId) => {
        db().run(`UPDATE time_entries SET invoice_id=?, updated_at=datetime('now') WHERE id=?`, [invoice.id, timeId]);
      });
      expenseIds.forEach((expenseId) => {
        db().run(`UPDATE expenses SET rebilled_invoice_id=? WHERE id=?`, [invoice.id, expenseId]);
      });
      if (retainerPlan?.recognize) {
        recognizeRetainer({
          engagement_id: engagement.id,
          customer_id: engagement.customer_id,
          amount: retainerPlan.amount,
          invoice_id: invoice.id,
          recognition_date: payload.issue_date || today(),
          memo: `Retainer draw · ${engagement.name}`,
        });
      } else {
        persist();
      }
    } catch (error) {
      if (invoice?.id) {
        db().run(`UPDATE invoices SET deleted_at=datetime('now') WHERE id=?`, [invoice.id]);
        db().run(`UPDATE time_entries SET invoice_id=NULL WHERE invoice_id=?`, [invoice.id]);
        db().run(`UPDATE expenses SET rebilled_invoice_id=NULL WHERE rebilled_invoice_id=?`, [invoice.id]);
        persist();
      }
      throw error;
    }
    return {
      invoice: getInvoice(invoice.id),
      work_source,
      billing_model,
      recognized: retainerPlan?.recognize ? retainerPlan.amount : 0,
      deferred_balance: deferredBalance(engagement.id),
    };
  }

  function economics({ customer_id = '', engagement_id = '', year } = {}) {
    const y = String(Number(year) || Number(today().slice(0, 4)));
    const params = [y];
    let timeWhere = `deleted_at IS NULL AND timer_started_at IS NULL AND substr(work_date,1,4)=?`;
    let expenseWhere = `deleted_at IS NULL AND pass_through = 1 AND substr(date,1,4)=?`;
    let invoiceWhere = `deleted_at IS NULL AND status IN ('sent','paid') AND substr(issue_date,1,4)=?`;
    let recognitionWhere = `substr(recognition_date,1,4)=?`;
    if (customer_id) {
      timeWhere += ` AND customer_id = ?`;
      expenseWhere += ` AND customer_id = ?`;
      invoiceWhere += ` AND customer_id = ?`;
      recognitionWhere += ` AND customer_id = ?`;
      params.push(Number(customer_id));
    }
    if (engagement_id) {
      timeWhere += ` AND engagement_id = ?`;
      expenseWhere += ` AND engagement_id = ?`;
      invoiceWhere += ` AND engagement_id = ?`;
      recognitionWhere += ` AND engagement_id = ?`;
      params.push(Number(engagement_id));
    }
    const time = queryAll(
      `SELECT COALESCE(SUM(hours),0) AS hours,
              COALESCE(SUM(CASE WHEN billable=1 THEN hours ELSE 0 END),0) AS billable_hours,
              COALESCE(SUM(hours * cost_rate),0) AS labor_cost,
              COALESCE(SUM(CASE WHEN billable=1 AND status='approved' AND invoice_id IS NULL THEN hours * bill_rate ELSE 0 END),0) AS unbilled
       FROM time_entries WHERE ${timeWhere}`,
      params
    )[0] || {};
    const pass = queryAll(`SELECT COALESCE(SUM(amount),0) AS cost FROM expenses WHERE ${expenseWhere}`, params)[0] || {};
    const recognized = queryAll(
      `SELECT COALESCE(SUM(amount),0) AS amount FROM retainer_recognitions WHERE ${recognitionWhere}`,
      params
    )[0] || {};
    const invoices = queryAll(
      `SELECT status, subtotal, discount_amount, total, suppress_journal, defer_on_post
       FROM invoices WHERE ${invoiceWhere}`,
      params
    );
    let billed = 0;
    let invoiced = 0;
    let paid = 0;
    let outstanding = 0;
    invoices.forEach((invoice) => {
      invoiced = money(invoiced + Number(invoice.total || 0));
      if (invoice.status === 'paid') paid = money(paid + Number(invoice.total || 0));
      if (invoice.status === 'sent') outstanding = money(outstanding + Number(invoice.total || 0));
      if (Number(invoice.suppress_journal) === 1 || Number(invoice.defer_on_post) === 1) return;
      billed = money(billed + Number(invoice.subtotal || 0) - Number(invoice.discount_amount || 0));
    });
    const revenue = money(billed + Number(recognized.amount || 0));
    const labor = money(time.labor_cost);
    const passthrough = money(pass.cost);
    return {
      year: Number(y),
      hours: money(time.hours),
      billable_hours: money(time.billable_hours),
      labor_cost: labor,
      passthrough_cost: passthrough,
      delivery_cost: money(labor + passthrough),
      recognized_retainer: money(recognized.amount),
      billed_revenue: revenue,
      estimated_margin: money(revenue - labor - passthrough),
      unbilled: money(time.unbilled),
      invoiced,
      paid,
      outstanding,
    };
  }

  function customerWork(customerId, year) {
    const customer = requireCustomer(customerId);
    const y = Number(year) || Number(today().slice(0, 4));
    const engagements = listEngagements({ customer_id: customer.id });
    const month = monthKey(today());
    const monthTime = listTime({ customer_id: customer.id }).filter(
      (entry) => !entry.running && String(entry.work_date).slice(0, 7) === month
    );
    const billableHours = money(monthTime.filter((entry) => entry.billable).reduce((sum, entry) => sum + entry.hours, 0));
    const otherHours = money(monthTime.filter((entry) => !entry.billable).reduce((sum, entry) => sum + entry.hours, 0));
    const economicsRow = economics({ customer_id: customer.id, year: y });
    const alerts = engagements
      .filter((engagement) => engagement.alert)
      .map((engagement) => ({
        engagement_id: engagement.id,
        name: engagement.name,
        alert: engagement.alert,
        consumed_percent: engagement.consumed_percent,
      }));
    return {
      customer_id: customer.id,
      customer_name: customer.name,
      year: y,
      engagements,
      alerts,
      time: {
        period: month,
        hours: money(billableHours + otherHours),
        billable_hours: billableHours,
        nonbillable_hours: otherHours,
        unbilled: economicsRow.unbilled,
        recent: listTime({ customer_id: customer.id }).slice(0, 8),
      },
      financials: {
        invoiced_ytd: economicsRow.invoiced,
        paid: economicsRow.paid,
        outstanding: economicsRow.outstanding,
        revenue: economicsRow.billed_revenue,
        labor_cost: economicsRow.labor_cost,
        passthrough_cost: economicsRow.passthrough_cost,
        estimated_margin: economicsRow.estimated_margin,
        deferred: money(engagements.reduce((sum, engagement) => sum + Number(engagement.deferred_balance || 0), 0)),
      },
    };
  }

  function profitability(year) {
    const y = Number(year) || Number(today().slice(0, 4));
    const engagements = listEngagements({}).map((engagement) => ({
      ...engagement,
      economics: economics({ engagement_id: engagement.id, year: y }),
    }));
    const byCustomer = new Map();
    engagements.forEach((engagement) => {
      if (!byCustomer.has(engagement.customer_id)) {
        byCustomer.set(engagement.customer_id, {
          customer_id: engagement.customer_id,
          customer_name: engagement.customer_name,
          economics: economics({ customer_id: engagement.customer_id, year: y }),
        });
      }
    });
    return {
      year: y,
      customers: [...byCustomer.values()],
      engagements,
    };
  }

  return {
    migrateSchema,
    ensureFromWonSource,
    ensureDeferredAccount,
    postDeferredInvoice,
    assertEngagement,
    listMembers,
    getMember,
    createMember,
    updateMember,
    deleteMember,
    listEngagements,
    getEngagement,
    createEngagement,
    updateEngagement,
    deleteEngagement,
    listTasks,
    createTask,
    updateTask,
    deleteTask,
    listTime,
    getTime,
    createTime,
    updateTime,
    approveTime,
    deleteTime,
    startTimer,
    stopTimer,
    runningTimer,
    recordRetainerReceipt,
    recognizeRetainer,
    recordPassThrough,
    draftWorkInvoice,
    customerWork,
    profitability,
    economics,
  };
}

module.exports = { createClientWork, ENGAGEMENT_TYPES };
