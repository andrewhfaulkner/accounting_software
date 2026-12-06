const core = require('./core');
const { FORM_1099 } = require('../tax-constants');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;


function listVendors({ search = '' } = {}) {
  assertDb();
  const params = [];
  let sql = `SELECT * FROM vendors WHERE deleted_at IS NULL`;
  if (search) {
    const like = `%${String(search).toLowerCase()}%`;
    sql += ` AND (lower(name) LIKE ? OR lower(contact) LIKE ?)`;
    params.push(like, like);
  }
  sql += ` ORDER BY name COLLATE NOCASE`;
  return queryAll(sql, params).map((v) => ({
    ...v,
    tin_on_file: Number(v.tin_on_file) === 1,
    is_1099: Number(v.is_1099) === 1,
  }));
}

function getVendor(id) {
  assertDb();
  const v = queryAll(`SELECT * FROM vendors WHERE id = ? AND deleted_at IS NULL`, [Number(id)])[0];
  if (!v) return null;
  return { ...v, tin_on_file: Number(v.tin_on_file) === 1, is_1099: Number(v.is_1099) === 1 };
}

function createVendor(payload) {
  assertDb();
  core.database().run(
    `INSERT INTO vendors (name, contact, email, address, tin_on_file, is_1099, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    [
      String(payload.name || '').trim(),
      String(payload.contact || '').trim(),
      String(payload.email || '').trim(),
      String(payload.address || '').trim(),
      payload.tin_on_file ? 1 : 0,
      payload.is_1099 === false ? 0 : 1,
      String(payload.notes || '').trim(),
    ]
  );
  const id = lastId();
  audit('vendor', id, 'created');
  persist();
  return getVendor(id);
}

function updateVendor(id, payload) {
  assertDb();
  const existing = getVendor(id);
  if (!existing) throw new Error('Vendor not found');
  core.database().run(
    `UPDATE vendors SET name=?, contact=?, email=?, address=?, tin_on_file=?, is_1099=?, notes=?, updated_at=datetime('now') WHERE id=?`,
    [
      String(payload.name ?? existing.name).trim(),
      String(payload.contact ?? existing.contact).trim(),
      String(payload.email ?? existing.email).trim(),
      String(payload.address ?? existing.address).trim(),
      payload.tin_on_file ? 1 : 0,
      payload.is_1099 === false ? 0 : 1,
      String(payload.notes ?? existing.notes).trim(),
      Number(id),
    ]
  );
  audit('vendor', id, 'updated');
  persist();
  return getVendor(id);
}

function deleteVendor(id) {
  assertDb();
  core.database().run(`UPDATE vendors SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?`, [Number(id)]);
  audit('vendor', id, 'deleted');
  persist();
  return { ok: true };
}

function vendorPayTotals(year) {
  const y = Number(year) || currentYear();
  return queryAll(`SELECT v.id, v.name, v.is_1099, v.tin_on_file,
              COALESCE(SUM(e.amount),0) AS paid
       FROM vendors v
       LEFT JOIN expenses e ON e.vendor_id = v.id AND e.deleted_at IS NULL
         AND substr(e.date,1,4) = ?
       WHERE v.deleted_at IS NULL
       GROUP BY v.id
       ORDER BY paid DESC, v.name COLLATE NOCASE`, [y]).map((row) => ({
    ...row,
    is_1099: Number(row.is_1099) === 1,
    tin_on_file: Number(row.tin_on_file) === 1,
    paid: money(row.paid),
    over1099Threshold: Number(row.is_1099) === 1 && money(row.paid) >= FORM_1099.necThreshold,
  }));
}

module.exports = {
  listVendors,
  getVendor,
  createVendor,
  updateVendor,
  deleteVendor,
  vendorPayTotals,
};
