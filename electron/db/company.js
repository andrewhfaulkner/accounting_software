const core = require('./core');
const { ENTITY_TYPES, SALES_TAX } = require('../tax-constants');
const { rowsFrom, queryAll, assertDb, persist, flushPersist, lastId, money, today, currentYear, audit, columnNames, ensureColumn, normalizeCustomerName } = core;

function getTaxAccounting(...args) { return require('./tax').getTaxAccounting(...args); }
function syncComplianceCalendar(...args) { return require('./tax').syncComplianceCalendar(...args); }

function getEntityProfile() {
  assertDb();
  const row = rowsFrom(core.database().exec('SELECT * FROM entity_profile WHERE id = 1'))[0];
  const ein = String(row.ein || '').trim();
  return {
    ...row,
    dba_name: row.dba_name || '',
    contact_name: row.contact_name || '',
    phone: row.phone || '',
    email: row.email || '',
    website: row.website || '',
    address_line1: row.address_line1 || '',
    address_line2: row.address_line2 || '',
    city: row.city || '',
    state: row.state || 'TX',
    postal_code: row.postal_code || '',
    country: row.country || 'US',
    ein,
    texas_taxpayer_number: row.texas_taxpayer_number || '',
    logo_mime: row.logo_mime || '',
    logo_base64: row.logo_base64 || '',
    has_logo: !!(row.logo_base64 && row.logo_mime),
    payment_terms: row.payment_terms || 'Net 30',
    payment_instructions: row.payment_instructions || '',
    thank_you_message: row.thank_you_message || 'Thank you for your business.',
    has_employees: Number(row.has_employees) === 1,
    sells_taxable_items: Number(row.sells_taxable_items) === 1,
    has_ein: Number(row.has_ein) === 1 || !!ein,
    setup_complete: Number(row.setup_complete) === 1,
    default_sales_tax_rate: Number(row.default_sales_tax_rate),
    entity_type_meta: ENTITY_TYPES[row.entity_type] || ENTITY_TYPES.smllc_disregarded,
  };
}

function companyProfileComplete(profile = getEntityProfile()) {
  return !!(
    String(profile.legal_name || '').trim() &&
    String(profile.address_line1 || '').trim() &&
    String(profile.city || '').trim() &&
    String(profile.state || '').trim() &&
    Number(profile.setup_complete) === 1
  );
}

function getCompanyProfile() {
  const profile = getEntityProfile();
  return {
    ...profile,
    needs_setup: !companyProfileComplete(profile),
    display_name: String(profile.dba_name || '').trim() || String(profile.legal_name || '').trim() || 'Versa',
  };
}

function updateCompanyProfile(payload = {}) {
  assertDb();
  const existing = getEntityProfile();
  const entity_type = String(payload.entity_type || existing.entity_type);
  if (!ENTITY_TYPES[entity_type]) throw new Error(`Invalid entity type: ${entity_type}`);
  const tax_year = Number(payload.tax_year || existing.tax_year || currentYear());
  const rate = Number(
    payload.default_sales_tax_rate != null ? payload.default_sales_tax_rate : existing.default_sales_tax_rate
  );
  if (rate < 0 || rate > SALES_TAX.combinedMax + 0.0001) {
    throw new Error(`Sales tax rate must be between 0 and ${SALES_TAX.combinedMax}`);
  }

  const legal_name = String(payload.legal_name ?? existing.legal_name).trim();
  const address_line1 = String(payload.address_line1 ?? existing.address_line1).trim();
  const city = String(payload.city ?? existing.city).trim();
  const state = String(payload.state ?? existing.state ?? 'TX').trim().toUpperCase();
  const ein = String(payload.ein ?? existing.ein).trim();
  const markComplete =
    payload.setup_complete === false || payload.setup_complete === 0
      ? 0
      : legal_name && address_line1 && city && state
        ? 1
        : Number(existing.setup_complete) === 1
          ? 1
          : 0;

  if (payload.require_complete && !(legal_name && address_line1 && city && state)) {
    throw new Error('Company name, street address, city, and state are required.');
  }

  core.database().run(
    `UPDATE entity_profile SET
      legal_name=?, dba_name=?, contact_name=?, phone=?, email=?, website=?,
      address_line1=?, address_line2=?, city=?, state=?, postal_code=?, country=?,
      ein=?, texas_taxpayer_number=?, entity_type=?, tax_year=?,
      has_employees=?, sells_taxable_items=?, default_sales_tax_rate=?, has_ein=?,
      payment_terms=?, payment_instructions=?, thank_you_message=?,
      setup_complete=?, notes=?, updated_at=datetime('now')
     WHERE id=1`,
    [
      legal_name,
      String(payload.dba_name ?? existing.dba_name).trim(),
      String(payload.contact_name ?? existing.contact_name).trim(),
      String(payload.phone ?? existing.phone).trim(),
      String(payload.email ?? existing.email).trim(),
      String(payload.website ?? existing.website).trim(),
      address_line1,
      String(payload.address_line2 ?? existing.address_line2).trim(),
      city,
      state,
      String(payload.postal_code ?? existing.postal_code).trim(),
      String(payload.country ?? existing.country ?? 'US').trim(),
      ein,
      String(payload.texas_taxpayer_number ?? existing.texas_taxpayer_number).trim(),
      entity_type,
      tax_year,
      payload.has_employees ? 1 : 0,
      payload.sells_taxable_items ? 1 : 0,
      rate,
      (ein || payload.has_ein) ? 1 : 0,
      String(payload.payment_terms ?? existing.payment_terms ?? 'Net 30').trim() || 'Net 30',
      String(payload.payment_instructions ?? existing.payment_instructions).trim(),
      String(payload.thank_you_message ?? existing.thank_you_message ?? 'Thank you for your business.').trim(),
      markComplete,
      String(payload.notes ?? existing.notes).trim(),
    ]
  );
  syncComplianceCalendar(tax_year);
  audit('entity_profile', 1, 'company_profile_updated', legal_name);
  persist();
  return getCompanyProfile();
}

const LOGO_MAX_BYTES = 750 * 1024;

const LOGO_MIME_OK = new Set(['image/png', 'image/jpeg', 'image/jpg']);

function setCompanyLogo({ mimeType, base64 } = {}) {
  assertDb();
  const mime = String(mimeType || '').toLowerCase().trim();
  const data = String(base64 || '').replace(/^data:[^;]+;base64,/, '').trim();
  if (!LOGO_MIME_OK.has(mime)) throw new Error('Logo must be PNG or JPEG (used on invoice PDFs).');
  if (!data) throw new Error('Logo file is empty.');
  const approxBytes = Math.floor((data.length * 3) / 4);
  if (approxBytes > LOGO_MAX_BYTES) throw new Error('Logo must be under 750 KB.');
  core.database().run(
    `UPDATE entity_profile SET logo_mime=?, logo_base64=?, updated_at=datetime('now') WHERE id=1`,
    [mime === 'image/jpg' ? 'image/jpeg' : mime, data]
  );
  audit('entity_profile', 1, 'logo_updated');
  persist();
  return getCompanyProfile();
}

function clearCompanyLogo() {
  assertDb();
  core.database().run(`UPDATE entity_profile SET logo_mime='', logo_base64='', updated_at=datetime('now') WHERE id=1`);
  audit('entity_profile', 1, 'logo_cleared');
  persist();
  return getCompanyProfile();
}

function updateEntityProfile(payload = {}) {
  // Compatibility wrapper used by Compliance tab — also updates company identity fields when provided.
  updateCompanyProfile(payload);
  return getTaxAccounting(Number(payload.tax_year) || currentYear());
}

module.exports = {
  getEntityProfile,
  companyProfileComplete,
  getCompanyProfile,
  updateCompanyProfile,
  setCompanyLogo,
  clearCompanyLogo,
  updateEntityProfile,
};
