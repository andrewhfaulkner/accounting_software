"""Company profile reads and writes used by invoices and tax defaults."""

from __future__ import annotations

import sqlite3

from .db import audit, query_one

ENTITY_TYPES = {
    "smllc_disregarded": {"id": "smllc_disregarded"},
    "multi_partnership": {"id": "multi_partnership"},
    "s_corp": {"id": "s_corp"},
    "c_corp": {"id": "c_corp"},
}
SALES_TAX_COMBINED_MAX = 0.0825
LOGO_MAX_BYTES = 750 * 1024
LOGO_MIME_OK = {"image/png", "image/jpeg", "image/jpg"}


def get_entity_profile(conn: sqlite3.Connection) -> dict:
    row = query_one(conn, "SELECT * FROM entity_profile WHERE id = 1") or {}
    ein = str(row.get("ein") or "").strip()
    return {
        **row,
        "dba_name": row.get("dba_name") or "",
        "contact_name": row.get("contact_name") or "",
        "phone": row.get("phone") or "",
        "email": row.get("email") or "",
        "website": row.get("website") or "",
        "address_line1": row.get("address_line1") or "",
        "address_line2": row.get("address_line2") or "",
        "city": row.get("city") or "",
        "state": row.get("state") or "TX",
        "postal_code": row.get("postal_code") or "",
        "country": row.get("country") or "US",
        "ein": ein,
        "texas_taxpayer_number": row.get("texas_taxpayer_number") or "",
        "logo_mime": row.get("logo_mime") or "",
        "logo_base64": row.get("logo_base64") or "",
        "has_logo": bool(row.get("logo_base64") and row.get("logo_mime")),
        "payment_terms": row.get("payment_terms") or "Net 30",
        "payment_instructions": row.get("payment_instructions") or "",
        "thank_you_message": row.get("thank_you_message") or "Thank you for your business.",
        "has_employees": int(row.get("has_employees") or 0) == 1,
        "sells_taxable_items": int(row.get("sells_taxable_items") or 0) == 1,
        "has_ein": int(row.get("has_ein") or 0) == 1 or bool(ein),
        "setup_complete": int(row.get("setup_complete") or 0) == 1,
        "default_sales_tax_rate": float(row.get("default_sales_tax_rate") or 0),
    }


def update_company_profile(conn: sqlite3.Connection, payload: dict | None = None) -> dict:
    payload = payload or {}
    existing = get_entity_profile(conn)
    entity_type = str(payload.get("entity_type") or existing.get("entity_type"))
    if entity_type not in ENTITY_TYPES:
        raise ValueError(f"Invalid entity type: {entity_type}")
    from .db import current_year

    tax_year = int(payload.get("tax_year") or existing.get("tax_year") or current_year())
    rate = float(
        payload["default_sales_tax_rate"]
        if payload.get("default_sales_tax_rate") is not None
        else existing.get("default_sales_tax_rate") or 0
    )
    if rate < 0 or rate > SALES_TAX_COMBINED_MAX + 0.0001:
        raise ValueError(f"Sales tax rate must be between 0 and {SALES_TAX_COMBINED_MAX}")
    legal_name = str(payload["legal_name"] if payload.get("legal_name") is not None else existing.get("legal_name") or "").strip()
    address_line1 = str(
        payload["address_line1"] if payload.get("address_line1") is not None else existing.get("address_line1") or ""
    ).strip()
    city = str(payload["city"] if payload.get("city") is not None else existing.get("city") or "").strip()
    state = str(payload["state"] if payload.get("state") is not None else existing.get("state") or "TX").strip().upper()
    ein = str(payload["ein"] if payload.get("ein") is not None else existing.get("ein") or "").strip()
    if payload.get("setup_complete") is False or payload.get("setup_complete") == 0:
        mark_complete = 0
    elif legal_name and address_line1 and city and state:
        mark_complete = 1
    elif int(existing.get("setup_complete") or 0) == 1 or existing.get("setup_complete") is True:
        mark_complete = 1
    else:
        mark_complete = 0
    if payload.get("require_complete") and not (legal_name and address_line1 and city and state):
        raise ValueError("Company name, street address, city, and state are required.")
    conn.execute(
        """UPDATE entity_profile SET
          legal_name=?, dba_name=?, contact_name=?, phone=?, email=?, website=?,
          address_line1=?, address_line2=?, city=?, state=?, postal_code=?, country=?,
          ein=?, texas_taxpayer_number=?, entity_type=?, tax_year=?,
          has_employees=?, sells_taxable_items=?, default_sales_tax_rate=?, has_ein=?,
          payment_terms=?, payment_instructions=?, thank_you_message=?,
          setup_complete=?, notes=?, updated_at=datetime('now')
         WHERE id=1""",
        (
            legal_name,
            str(payload["dba_name"] if payload.get("dba_name") is not None else existing.get("dba_name") or "").strip(),
            str(payload["contact_name"] if payload.get("contact_name") is not None else existing.get("contact_name") or "").strip(),
            str(payload["phone"] if payload.get("phone") is not None else existing.get("phone") or "").strip(),
            str(payload["email"] if payload.get("email") is not None else existing.get("email") or "").strip(),
            str(payload["website"] if payload.get("website") is not None else existing.get("website") or "").strip(),
            address_line1,
            str(payload["address_line2"] if payload.get("address_line2") is not None else existing.get("address_line2") or "").strip(),
            city,
            state,
            str(payload["postal_code"] if payload.get("postal_code") is not None else existing.get("postal_code") or "").strip(),
            str(payload["country"] if payload.get("country") is not None else existing.get("country") or "US").strip(),
            ein,
            str(
                payload["texas_taxpayer_number"]
                if payload.get("texas_taxpayer_number") is not None
                else existing.get("texas_taxpayer_number") or ""
            ).strip(),
            entity_type,
            tax_year,
            1 if payload.get("has_employees") else 0,
            1 if payload.get("sells_taxable_items") else 0,
            rate,
            1 if (ein or payload.get("has_ein")) else 0,
            str(payload["payment_terms"] if payload.get("payment_terms") is not None else existing.get("payment_terms") or "Net 30").strip()
            or "Net 30",
            str(
                payload["payment_instructions"]
                if payload.get("payment_instructions") is not None
                else existing.get("payment_instructions") or ""
            ).strip(),
            str(
                payload["thank_you_message"]
                if payload.get("thank_you_message") is not None
                else existing.get("thank_you_message") or "Thank you for your business."
            ).strip(),
            mark_complete,
            str(payload["notes"] if payload.get("notes") is not None else existing.get("notes") or "").strip(),
        ),
    )
    audit(conn, "entity_profile", 1, "company_profile_updated", legal_name)
    conn.commit()
    return get_entity_profile(conn)


def company_profile_complete(profile: dict | None = None) -> bool:
    profile = profile or {}
    return bool(
        str(profile.get("legal_name") or "").strip()
        and str(profile.get("address_line1") or "").strip()
        and str(profile.get("city") or "").strip()
        and str(profile.get("state") or "").strip()
        and (profile.get("setup_complete") is True or int(profile.get("setup_complete") or 0) == 1)
    )


def get_company_profile(conn: sqlite3.Connection) -> dict:
    profile = get_entity_profile(conn)
    display = str(profile.get("dba_name") or "").strip() or str(profile.get("legal_name") or "").strip() or "Versa"
    return {
        **profile,
        "needs_setup": not company_profile_complete(profile),
        "display_name": display,
    }


def set_company_logo(conn: sqlite3.Connection, payload: dict | None = None) -> dict:
    payload = payload or {}
    mime = str(payload.get("mimeType") or payload.get("mime") or payload.get("logo_mime") or "").lower().strip()
    data = str(payload.get("base64") or payload.get("logo_base64") or "").strip()
    if data.startswith("data:") and ";base64," in data:
        data = data.split(";base64,", 1)[1].strip()
    if mime not in LOGO_MIME_OK:
        raise ValueError("Logo must be PNG or JPEG (used on invoice PDFs).")
    if not data:
        raise ValueError("Logo file is empty.")
    approx_bytes = (len(data) * 3) // 4
    if approx_bytes > LOGO_MAX_BYTES:
        raise ValueError("Logo must be under 750 KB.")
    stored_mime = "image/jpeg" if mime == "image/jpg" else mime
    conn.execute(
        "UPDATE entity_profile SET logo_mime=?, logo_base64=?, updated_at=datetime('now') WHERE id=1",
        (stored_mime, data),
    )
    audit(conn, "entity_profile", 1, "logo_updated")
    conn.commit()
    return get_company_profile(conn)


def clear_company_logo(conn: sqlite3.Connection) -> dict:
    conn.execute(
        "UPDATE entity_profile SET logo_mime='', logo_base64='', updated_at=datetime('now') WHERE id=1"
    )
    audit(conn, "entity_profile", 1, "logo_cleared")
    conn.commit()
    return get_company_profile(conn)
