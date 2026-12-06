window.versaForms = {
  companyFormHtml(p = {}, { idPrefix = 'co' } = {}, { escapeHtml, entityOptions, year }) {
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
    <label class="field full">Entity type<select id="${prefix}-type">${entityOptions.map(([v, l]) => `<option value="${v}" ${p.entity_type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="field">Tax year<input id="${prefix}-year" type="number" value="${p.tax_year || year}" /></label>
    <label class="field">Default sales tax rate<input id="${prefix}-rate" type="number" step="0.0001" min="0" max="0.0825" value="${p.default_sales_tax_rate ?? 0.0625}" /></label>
    <label class="field checkbox-field"><input id="${prefix}-emp" type="checkbox" ${p.has_employees ? 'checked' : ''}/> Has employees</label>
    <label class="field checkbox-field"><input id="${prefix}-taxable" type="checkbox" ${p.sells_taxable_items ? 'checked' : ''}/> Sells taxable items/services</label>
    <div class="company-section-title">Invoicing defaults</div>
    <label class="field">Payment terms<input id="${prefix}-terms" value="${escapeHtml(p.payment_terms || 'Net 30')}" placeholder="Net 30" /></label>
    <label class="field full">Payment instructions<textarea id="${prefix}-payinstr" rows="2">${escapeHtml(p.payment_instructions || '')}</textarea></label>
    <label class="field full">Thank-you message<input id="${prefix}-thanks" value="${escapeHtml(p.thank_you_message || 'Thank you for your business.')}" /></label>
    <label class="field full">Notes<textarea id="${prefix}-notes" rows="2">${escapeHtml(p.notes || '')}</textarea></label>
  </div>`;
  },
  readCompanyForm(idPrefix, { $, year }) {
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
      tax_year: Number($(`${prefix}-year`).value) || year,
      default_sales_tax_rate: Number($(`${prefix}-rate`).value),
      has_employees: $(`${prefix}-emp`).checked,
      sells_taxable_items: $(`${prefix}-taxable`).checked,
      payment_terms: $(`${prefix}-terms`).value,
      payment_instructions: $(`${prefix}-payinstr`).value,
      thank_you_message: $(`${prefix}-thanks`).value,
      notes: $(`${prefix}-notes`).value,
    };
  },
};
