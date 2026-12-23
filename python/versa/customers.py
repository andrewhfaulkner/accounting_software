"""Customer records. customers.id is the row id; account_number is the customer key."""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

from .db import audit, last_id, money, normalize_customer_name, query_all, query_one, today


def map_customer_row(row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    return {
        **row,
        "phone": row.get("phone") or "",
        "website": row.get("website") or "",
        "billing_email": row.get("billing_email") or "",
        "billing_address_line1": row.get("billing_address_line1") or "",
        "billing_address_line2": row.get("billing_address_line2") or "",
        "billing_city": row.get("billing_city") or "",
        "billing_state": row.get("billing_state") or "",
        "billing_postal_code": row.get("billing_postal_code") or "",
        "shipping_address_line1": row.get("shipping_address_line1") or "",
        "shipping_address_line2": row.get("shipping_address_line2") or "",
        "shipping_city": row.get("shipping_city") or "",
        "shipping_state": row.get("shipping_state") or "",
        "shipping_postal_code": row.get("shipping_postal_code") or "",
        "account_number": row.get("account_number") or "",
        "payment_terms": row.get("payment_terms") or "",
        "credit_limit": float(row.get("credit_limit") or 0),
        "tax_id": row.get("tax_id") or "",
        "tax_exempt": int(row.get("tax_exempt") or 0) == 1,
        "industry": row.get("industry") or "",
        "source": row.get("source") or "",
        "owner": row.get("owner") or "",
        "external_crm_id": row.get("external_crm_id") or "",
        "tags": row.get("tags") or "",
        "normalized_name": row.get("normalized_name") or normalize_customer_name(row.get("name")),
    }


def list_customer_contacts(conn: sqlite3.Connection, customer_id: int) -> list[dict]:
    rows = query_all(
        conn,
        """SELECT * FROM customer_contacts
           WHERE customer_id = ? AND deleted_at IS NULL
           ORDER BY is_primary DESC, name COLLATE NOCASE, id""",
        (int(customer_id),),
    )
    return [
        {
            **row,
            "is_primary": int(row.get("is_primary") or 0) == 1,
            "is_billing": int(row.get("is_billing") or 0) == 1,
            "source": row.get("source") or "",
            "owner": row.get("owner") or "",
            "external_crm_id": row.get("external_crm_id") or "",
        }
        for row in rows
    ]


def list_customer_accounts(conn: sqlite3.Connection, customer_id: int) -> list[dict]:
    rows = query_all(
        conn,
        """SELECT * FROM customer_accounts
           WHERE customer_id = ? AND deleted_at IS NULL
           ORDER BY is_default DESC, label COLLATE NOCASE, id""",
        (int(customer_id),),
    )
    return [{**row, "is_default": int(row.get("is_default") or 0) == 1} for row in rows]


def replace_customer_contacts(conn: sqlite3.Connection, customer_id: int, contacts: list) -> None:
    existing = list_customer_contacts(conn, customer_id)
    keep: set[int] = set()
    for contact in contacts or []:
        if not (
            str(contact.get("name") or "").strip()
            or str(contact.get("email") or "").strip()
            or str(contact.get("phone") or "").strip()
        ):
            continue
        fields = (
            str(contact.get("name") or "").strip(),
            str(contact.get("title") or "").strip(),
            str(contact.get("email") or "").strip(),
            str(contact.get("phone") or "").strip(),
            1 if contact.get("is_primary") else 0,
            1 if contact.get("is_billing") else 0,
            str(contact.get("notes") or "").strip(),
            str(contact.get("source") or "").strip(),
            str(contact.get("owner") or "").strip(),
            str(contact.get("external_crm_id") or "").strip(),
        )
        existing_id = int(contact.get("id") or 0)
        if existing_id and any(int(row["id"]) == existing_id for row in existing):
            conn.execute(
                """UPDATE customer_contacts SET name=?, title=?, email=?, phone=?, is_primary=?, is_billing=?, notes=?,
                    source=?, owner=?, external_crm_id=?, deleted_at=NULL, updated_at=datetime('now')
                   WHERE id=? AND customer_id=?""",
                (*fields, existing_id, int(customer_id)),
            )
            keep.add(existing_id)
        else:
            conn.execute(
                """INSERT INTO customer_contacts
                    (customer_id, name, title, email, phone, is_primary, is_billing, notes, source, owner, external_crm_id, created_at, updated_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
                (int(customer_id), *fields),
            )
            keep.add(last_id(conn))
    for row in existing:
        if int(row["id"]) not in keep:
            conn.execute(
                "UPDATE customer_contacts SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?",
                (int(row["id"]),),
            )


def replace_customer_accounts(conn: sqlite3.Connection, customer_id: int, accounts: list) -> None:
    conn.execute(
        "UPDATE customer_accounts SET deleted_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL",
        (int(customer_id),),
    )
    for account in accounts or []:
        if not (str(account.get("label") or "").strip() or str(account.get("account_number") or "").strip()):
            continue
        conn.execute(
            """INSERT INTO customer_accounts
                (customer_id, label, account_number, account_type, payment_method, notes, is_default, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
            (
                int(customer_id),
                str(account.get("label") or "").strip(),
                str(account.get("account_number") or "").strip(),
                str(account.get("account_type") or "billing").strip() or "billing",
                str(account.get("payment_method") or "").strip(),
                str(account.get("notes") or "").strip(),
                1 if account.get("is_default") else 0,
            ),
        )


def customer_payload_fields(payload: dict, existing: Optional[dict] = None) -> dict:
    existing = existing or {}
    name = str(payload["name"] if payload.get("name") is not None else existing.get("name") or "").strip()
    if not name:
        raise ValueError("Customer name is required")
    address_fallback = str(
        payload["address"] if payload.get("address") is not None else existing.get("address") or ""
    ).strip()
    billing1 = (
        str(
            payload["billing_address_line1"]
            if payload.get("billing_address_line1") is not None
            else existing.get("billing_address_line1") or ""
        ).strip()
        or address_fallback
    )
    return {
        "name": name,
        "contact": str(payload["contact"] if payload.get("contact") is not None else existing.get("contact") or "").strip(),
        "email": str(payload["email"] if payload.get("email") is not None else existing.get("email") or "").strip(),
        "address": address_fallback or billing1,
        "phone": str(payload["phone"] if payload.get("phone") is not None else existing.get("phone") or "").strip(),
        "website": str(payload["website"] if payload.get("website") is not None else existing.get("website") or "").strip(),
        "billing_email": str(
            payload["billing_email"] if payload.get("billing_email") is not None else existing.get("billing_email") or ""
        ).strip(),
        "billing_address_line1": billing1,
        "billing_address_line2": str(
            payload["billing_address_line2"]
            if payload.get("billing_address_line2") is not None
            else existing.get("billing_address_line2") or ""
        ).strip(),
        "billing_city": str(
            payload["billing_city"] if payload.get("billing_city") is not None else existing.get("billing_city") or ""
        ).strip(),
        "billing_state": str(
            payload["billing_state"] if payload.get("billing_state") is not None else existing.get("billing_state") or ""
        )
        .strip()
        .upper(),
        "billing_postal_code": str(
            payload["billing_postal_code"]
            if payload.get("billing_postal_code") is not None
            else existing.get("billing_postal_code") or ""
        ).strip(),
        "shipping_address_line1": str(
            payload["shipping_address_line1"]
            if payload.get("shipping_address_line1") is not None
            else existing.get("shipping_address_line1") or ""
        ).strip(),
        "shipping_address_line2": str(
            payload["shipping_address_line2"]
            if payload.get("shipping_address_line2") is not None
            else existing.get("shipping_address_line2") or ""
        ).strip(),
        "shipping_city": str(
            payload["shipping_city"] if payload.get("shipping_city") is not None else existing.get("shipping_city") or ""
        ).strip(),
        "shipping_state": str(
            payload["shipping_state"]
            if payload.get("shipping_state") is not None
            else existing.get("shipping_state") or ""
        )
        .strip()
        .upper(),
        "shipping_postal_code": str(
            payload["shipping_postal_code"]
            if payload.get("shipping_postal_code") is not None
            else existing.get("shipping_postal_code") or ""
        ).strip(),
        "account_number": str(
            payload["account_number"] if payload.get("account_number") is not None else existing.get("account_number") or ""
        ).strip(),
        "payment_terms": str(
            payload["payment_terms"] if payload.get("payment_terms") is not None else existing.get("payment_terms") or ""
        ).strip(),
        "credit_limit": float(
            payload["credit_limit"] if payload.get("credit_limit") is not None else existing.get("credit_limit") or 0
        )
        or 0,
        "tax_id": str(payload["tax_id"] if payload.get("tax_id") is not None else existing.get("tax_id") or "").strip(),
        "tax_exempt": (
            1 if payload.get("tax_exempt") else 0
            if payload.get("tax_exempt") is not None
            else 1
            if int(existing.get("tax_exempt") or 0) == 1 or existing.get("tax_exempt") is True
            else 0
        ),
        "industry": str(payload["industry"] if payload.get("industry") is not None else existing.get("industry") or "").strip(),
        "source": str(payload["source"] if payload.get("source") is not None else existing.get("source") or "").strip(),
        "owner": str(payload["owner"] if payload.get("owner") is not None else existing.get("owner") or "").strip(),
        "external_crm_id": str(
            payload["external_crm_id"] if payload.get("external_crm_id") is not None else existing.get("external_crm_id") or ""
        ).strip(),
        "tags": str(payload["tags"] if payload.get("tags") is not None else existing.get("tags") or "").strip(),
        "normalized_name": normalize_customer_name(name),
        "notes": str(payload["notes"] if payload.get("notes") is not None else existing.get("notes") or "").strip(),
    }


def assert_external_crm_id(conn: sqlite3.Connection, external_id: str, except_id: Optional[int] = None) -> None:
    value = str(external_id or "").strip()
    if not value:
        return
    row = query_one(
        conn,
        "SELECT id FROM customers WHERE deleted_at IS NULL AND external_crm_id = ? LIMIT 1",
        (value,),
    )
    if row and int(row["id"]) != int(except_id or 0):
        raise ValueError("Another customer already uses this external CRM id")


def live_account_numbers(conn: sqlite3.Connection, except_id: Optional[int] = None) -> list[str]:
    rows = query_all(
        conn,
        "SELECT id, account_number FROM customers WHERE deleted_at IS NULL AND account_number <> ''",
    )
    values = []
    for row in rows:
        if except_id is not None and int(row["id"]) == int(except_id):
            continue
        value = str(row.get("account_number") or "").strip()
        if value:
            values.append(value)
    return values


def next_customer_account_number(conn: sqlite3.Connection, except_id: Optional[int] = None) -> str:
    used = set(live_account_numbers(conn, except_id))
    numeric = [int(value) for value in used if value.isdigit()]
    candidate = (max(numeric) + 1) if numeric else 1001
    while str(candidate) in used:
        candidate += 1
    return str(candidate)


def account_number_from_accounts(conn: sqlite3.Connection, accounts: list, except_id: Optional[int] = None) -> str:
    rows = list(accounts or [])
    rows.sort(key=lambda item: 0 if item.get("is_default") else 1)
    used = set(live_account_numbers(conn, except_id))
    for account in rows:
        value = str((account or {}).get("account_number") or "").strip()
        if value and value not in used:
            return value
    return ""


def assert_customer_account_number(conn: sqlite3.Connection, account_number: str, except_id: Optional[int] = None) -> None:
    value = str(account_number or "").strip()
    if not value:
        raise ValueError("Customer account number is required")
    row = query_one(
        conn,
        "SELECT id FROM customers WHERE deleted_at IS NULL AND account_number = ? LIMIT 1",
        (value,),
    )
    if row and int(row["id"]) != int(except_id or 0):
        raise ValueError("Another customer already uses this account number")


def resolve_customer_account_number(
    conn: sqlite3.Connection,
    requested: str,
    accounts: Optional[list],
    customer_id: Optional[int],
    keep_existing: bool,
) -> str:
    value = str(requested or "").strip()
    if value:
        assert_customer_account_number(conn, value, customer_id)
        return value
    if keep_existing and customer_id:
        stored = query_one(
            conn,
            "SELECT account_number FROM customers WHERE id = ? AND deleted_at IS NULL",
            (int(customer_id),),
        )
        existing = str((stored or {}).get("account_number") or "").strip()
        if existing:
            return existing
    from_list = account_number_from_accounts(
        conn,
        accounts if accounts is not None else (list_customer_accounts(conn, customer_id) if customer_id else []),
        customer_id,
    )
    if from_list:
        return from_list
    return next_customer_account_number(conn, customer_id)


def persist_customer_account_number(conn: sqlite3.Connection, customer_id: int, account_number: str) -> None:
    conn.execute(
        "UPDATE customers SET account_number=?, updated_at=datetime('now') WHERE id=? AND deleted_at IS NULL",
        (str(account_number or "").strip(), int(customer_id)),
    )


def ensure_customer_account_number(conn: sqlite3.Connection, customer_id: int) -> str:
    row = query_one(
        conn,
        "SELECT id, account_number FROM customers WHERE id = ? AND deleted_at IS NULL",
        (int(customer_id),),
    )
    if not row:
        return ""
    current = str(row.get("account_number") or "").strip()
    if current:
        return current
    assigned = resolve_customer_account_number(conn, "", list_customer_accounts(conn, customer_id), customer_id, False)
    persist_customer_account_number(conn, customer_id, assigned)
    conn.commit()
    return assigned


def get_customer_by_account_number(conn: sqlite3.Connection, account_number: str) -> Optional[dict]:
    value = str(account_number or "").strip()
    if not value:
        return None
    row = query_one(
        conn,
        "SELECT id FROM customers WHERE account_number = ? AND deleted_at IS NULL LIMIT 1",
        (value,),
    )
    return get_customer(conn, row["id"]) if row else None


def list_customers(conn: sqlite3.Connection, search: str = "") -> list[dict]:
    params: list[Any] = []
    sql = "SELECT * FROM customers WHERE deleted_at IS NULL"
    if search:
        like = f"%{str(search).lower()}%"
        sql += """ AND (lower(name) LIKE ? OR lower(contact) LIKE ? OR lower(email) LIKE ?
          OR lower(account_number) LIKE ? OR lower(phone) LIKE ? OR lower(billing_email) LIKE ?
          OR lower(industry) LIKE ? OR lower(owner) LIKE ? OR lower(tags) LIKE ?
          OR lower(external_crm_id) LIKE ?)"""
        params.extend([like] * 10)
    sql += " ORDER BY name COLLATE NOCASE"
    return [map_customer_row(row) for row in query_all(conn, sql, params)]


def get_customer(conn: sqlite3.Connection, customer_id: int) -> Optional[dict]:
    ensure_customer_account_number(conn, customer_id)
    row = map_customer_row(
        query_one(conn, "SELECT * FROM customers WHERE id = ? AND deleted_at IS NULL", (int(customer_id),))
    )
    if not row:
        return None
    return {
        **row,
        "contacts": list_customer_contacts(conn, customer_id),
        "accounts": list_customer_accounts(conn, customer_id),
    }


def create_customer(conn: sqlite3.Connection, payload: dict) -> dict:
    fields = customer_payload_fields(payload)
    fields["account_number"] = resolve_customer_account_number(
        conn, fields["account_number"], payload.get("accounts"), None, False
    )
    assert_external_crm_id(conn, fields["external_crm_id"])
    assert_customer_account_number(conn, fields["account_number"])
    conn.execute(
        """INSERT INTO customers
          (name, contact, email, address, phone, website, billing_email,
           billing_address_line1, billing_address_line2, billing_city, billing_state, billing_postal_code,
           shipping_address_line1, shipping_address_line2, shipping_city, shipping_state, shipping_postal_code,
           account_number, payment_terms, credit_limit, tax_id, tax_exempt,
           industry, source, owner, external_crm_id, tags, normalized_name, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            fields["name"],
            fields["contact"],
            fields["email"],
            fields["address"],
            fields["phone"],
            fields["website"],
            fields["billing_email"],
            fields["billing_address_line1"],
            fields["billing_address_line2"],
            fields["billing_city"],
            fields["billing_state"],
            fields["billing_postal_code"],
            fields["shipping_address_line1"],
            fields["shipping_address_line2"],
            fields["shipping_city"],
            fields["shipping_state"],
            fields["shipping_postal_code"],
            fields["account_number"],
            fields["payment_terms"],
            fields["credit_limit"],
            fields["tax_id"],
            fields["tax_exempt"],
            fields["industry"],
            fields["source"],
            fields["owner"],
            fields["external_crm_id"],
            fields["tags"],
            fields["normalized_name"],
            fields["notes"],
        ),
    )
    customer_id = last_id(conn)
    if isinstance(payload.get("contacts"), list):
        replace_customer_contacts(conn, customer_id, payload["contacts"])
    if isinstance(payload.get("accounts"), list):
        replace_customer_accounts(conn, customer_id, payload["accounts"])
    audit(conn, "customer", customer_id, "created")
    from .crm import create_deal

    create_deal(
        conn,
        {
            "customer_id": customer_id,
            "name": fields["name"],
            "stage": "lead",
            "owner": fields["owner"],
        },
    )
    return get_customer(conn, customer_id)


def create_customer_with_note(conn: sqlite3.Connection, payload: dict, note: Optional[dict] = None) -> dict:
    """Keep a note typed before a new customer is saved."""
    saved = create_customer(conn, payload)
    note = note or {}
    subject = str(note.get("subject") or "").strip()
    body = str(note.get("body") or "").strip()
    if subject or body:
        from .crm import create_activity

        create_activity(
            conn,
            {
                "customer_id": saved["id"],
                "activity_type": note.get("activity_type") or "note",
                "due_date": note.get("due_date"),
                "subject": subject,
                "body": body,
            },
        )
    return get_customer(conn, saved["id"])


def update_customer(conn: sqlite3.Connection, customer_id: int, payload: dict) -> dict:
    existing = get_customer(conn, customer_id)
    if not existing:
        raise ValueError("Customer not found")
    fields = customer_payload_fields(payload, existing)
    requested = payload["account_number"] if payload.get("account_number") is not None else existing["account_number"]
    fields["account_number"] = resolve_customer_account_number(
        conn,
        requested,
        payload["accounts"] if isinstance(payload.get("accounts"), list) else existing["accounts"],
        customer_id,
        payload.get("account_number") is None,
    )
    assert_external_crm_id(conn, fields["external_crm_id"], customer_id)
    assert_customer_account_number(conn, fields["account_number"], customer_id)
    conn.execute(
        """UPDATE customers SET
          name=?, contact=?, email=?, address=?, phone=?, website=?, billing_email=?,
          billing_address_line1=?, billing_address_line2=?, billing_city=?, billing_state=?, billing_postal_code=?,
          shipping_address_line1=?, shipping_address_line2=?, shipping_city=?, shipping_state=?, shipping_postal_code=?,
          account_number=?, payment_terms=?, credit_limit=?, tax_id=?, tax_exempt=?,
          industry=?, source=?, owner=?, external_crm_id=?, tags=?, normalized_name=?, notes=?, updated_at=datetime('now')
         WHERE id=?""",
        (
            fields["name"],
            fields["contact"],
            fields["email"],
            fields["address"],
            fields["phone"],
            fields["website"],
            fields["billing_email"],
            fields["billing_address_line1"],
            fields["billing_address_line2"],
            fields["billing_city"],
            fields["billing_state"],
            fields["billing_postal_code"],
            fields["shipping_address_line1"],
            fields["shipping_address_line2"],
            fields["shipping_city"],
            fields["shipping_state"],
            fields["shipping_postal_code"],
            fields["account_number"],
            fields["payment_terms"],
            fields["credit_limit"],
            fields["tax_id"],
            fields["tax_exempt"],
            fields["industry"],
            fields["source"],
            fields["owner"],
            fields["external_crm_id"],
            fields["tags"],
            fields["normalized_name"],
            fields["notes"],
            int(customer_id),
        ),
    )
    if isinstance(payload.get("contacts"), list):
        replace_customer_contacts(conn, customer_id, payload["contacts"])
    if isinstance(payload.get("accounts"), list):
        replace_customer_accounts(conn, customer_id, payload["accounts"])
    audit(conn, "customer", customer_id, "updated")
    conn.commit()
    return get_customer(conn, customer_id)


def delete_customer(conn: sqlite3.Connection, customer_id: int) -> dict:
    cid = int(customer_id)
    conn.execute("UPDATE customers SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?", (cid,))
    conn.execute("UPDATE customer_contacts SET deleted_at=datetime('now') WHERE customer_id=?", (cid,))
    conn.execute("UPDATE customer_accounts SET deleted_at=datetime('now') WHERE customer_id=?", (cid,))
    for table in ("deals", "activities", "quotes", "engagements", "engagement_tasks", "time_entries"):
        exists = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name=?", (table,)
        ).fetchone()
        if exists:
            conn.execute(
                f"UPDATE {table} SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE customer_id=? AND deleted_at IS NULL",
                (cid,),
            )
    audit(conn, "customer", customer_id, "deleted")
    conn.commit()
    return {"ok": True}


def map_work_log(row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    return {
        "id": int(row["id"]),
        "customer_id": int(row["customer_id"]),
        "account_id": None if row.get("account_id") is None else int(row["account_id"]),
        "account_code": row.get("account_code") or "",
        "account_name": row.get("account_name") or "",
        "work_date": row.get("work_date") or "",
        "description": row.get("description") or "",
        "hours": None if row.get("hours") in (None, "") else float(row["hours"]),
        "amount": None if row.get("amount") in (None, "") else money(row["amount"]),
    }


def list_work_logs(conn: sqlite3.Connection, customer_id: int) -> list[dict]:
    if not int(customer_id or 0):
        return []
    return [
        map_work_log(row)
        for row in query_all(
            conn,
            """SELECT w.*, a.code AS account_code, a.name AS account_name
               FROM work_logs w
               LEFT JOIN accounts a ON a.id = w.account_id
               WHERE w.deleted_at IS NULL AND w.customer_id = ?
               ORDER BY w.work_date DESC, w.id DESC""",
            (int(customer_id),),
        )
    ]


def create_work_log(conn: sqlite3.Connection, payload: Optional[dict] = None) -> dict:
    payload = payload or {}
    customer_id = int(payload.get("customer_id") or 0)
    customer = query_one(conn, "SELECT id FROM customers WHERE id = ? AND deleted_at IS NULL", (customer_id,))
    if not customer:
        raise ValueError("Customer not found")
    description = str(payload.get("description") or "").strip()
    if not description:
        raise ValueError("Description is required")
    work_date = str(payload.get("work_date") or today()).strip()
    if len(work_date) != 10:
        raise ValueError("Use a date in YYYY-MM-DD form")
    hours_given = payload.get("hours") not in ("", None) and str(payload.get("hours")).replace(".", "", 1).lstrip("-").isdigit()
    try:
        hours_given = payload.get("hours") not in ("", None) and payload.get("hours") == payload.get("hours") and float(payload.get("hours")) == float(payload.get("hours"))
    except (TypeError, ValueError):
        hours_given = False
    try:
        amount_given = payload.get("amount") not in ("", None)
        if amount_given:
            float(payload.get("amount"))
    except (TypeError, ValueError):
        amount_given = False
    if not hours_given and not amount_given:
        raise ValueError("Enter hours or an amount")
    hours = round(float(payload["hours"]) * 100) / 100 if hours_given else None
    amount = money(payload["amount"]) if amount_given else None
    if hours_given and hours < 0:
        raise ValueError("Hours cannot be negative")
    if amount_given and amount < 0:
        raise ValueError("Amount cannot be negative")
    account_id = None
    if payload.get("account_id"):
        account_id = int(payload["account_id"])
        account = query_one(conn, "SELECT id FROM accounts WHERE id = ? AND is_active = 1", (account_id,))
        if not account:
            raise ValueError("Account not found")
    conn.execute(
        """INSERT INTO work_logs (customer_id, account_id, work_date, description, hours, amount, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (customer_id, account_id, work_date, description, hours, amount),
    )
    log_id = last_id(conn)
    audit(conn, "work_log", log_id, "created", description)
    conn.commit()
    return map_work_log(
        query_one(
            conn,
            """SELECT w.*, a.code AS account_code, a.name AS account_name
               FROM work_logs w LEFT JOIN accounts a ON a.id = w.account_id WHERE w.id = ?""",
            (log_id,),
        )
    )


def delete_work_log(conn: sqlite3.Connection, log_id: int) -> dict:
    row = query_one(conn, "SELECT * FROM work_logs WHERE id = ? AND deleted_at IS NULL", (int(log_id),))
    if not row:
        raise ValueError("Work log not found")
    conn.execute(
        "UPDATE work_logs SET deleted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?",
        (int(log_id),),
    )
    audit(conn, "work_log", int(log_id), "deleted", row.get("description") or "")
    conn.commit()
    return {"ok": True}
