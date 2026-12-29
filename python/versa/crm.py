"""CRM products, deals, activities, and quotes. Won deals create a draft invoice."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from typing import Any, Optional

from .company import get_entity_profile
from .customers import create_customer, get_customer, list_customers, update_customer
from .db import audit, last_id, money, normalize_customer_name, query_all, query_one, today
from .invoices import create_invoice, get_invoice

DEAL_STAGES = [
    {"id": "lead", "label": "Lead", "probability": 10},
    {"id": "qualified", "label": "Qualified", "probability": 30},
    {"id": "proposal", "label": "Proposal", "probability": 50},
    {"id": "negotiation", "label": "Negotiation", "probability": 70},
    {"id": "won", "label": "Won", "probability": 100},
    {"id": "lost", "label": "Lost", "probability": 0},
]
STAGE_IDS = {stage["id"] for stage in DEAL_STAGES}
ACTIVITY_TYPES = {"call", "email", "meeting", "task", "note"}
QUOTE_STATUSES = {"draft", "sent", "accepted", "declined"}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def stage_def(stage_id: str) -> dict:
    return next((stage for stage in DEAL_STAGES if stage["id"] == stage_id), DEAL_STAGES[0])


def clamp_probability(value: Any, fallback: int) -> int:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return fallback
    return max(0, min(100, int(round(number))))


def map_product(row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    return {
        **row,
        "default_price": money(row.get("default_price")),
        "taxable": int(row.get("taxable") or 0) == 1,
        "is_active": int(row.get("is_active") or 0) == 1,
    }


def list_products(conn: sqlite3.Connection, search: str = "", active_only: bool = False) -> list[dict]:
    sql = """SELECT p.*, a.code AS income_account_code, a.name AS income_account_name
      FROM products p
      LEFT JOIN accounts a ON a.id = p.income_account_id
      WHERE p.deleted_at IS NULL"""
    params: list[Any] = []
    if active_only:
        sql += " AND p.is_active = 1"
    if search:
        like = f"%{str(search).lower()}%"
        sql += " AND (lower(p.name) LIKE ? OR lower(p.description) LIKE ?)"
        params.extend([like, like])
    sql += " ORDER BY p.name COLLATE NOCASE"
    return [map_product(row) for row in query_all(conn, sql, params)]


def get_product(conn: sqlite3.Connection, product_id: int) -> Optional[dict]:
    return map_product(
        query_one(
            conn,
            """SELECT p.*, a.code AS income_account_code, a.name AS income_account_name
               FROM products p LEFT JOIN accounts a ON a.id = p.income_account_id
               WHERE p.id = ? AND p.deleted_at IS NULL""",
            (int(product_id),),
        )
    )


def save_product(conn: sqlite3.Connection, existing: Optional[dict], payload: dict) -> dict:
    name = str(payload["name"] if payload.get("name") is not None else (existing or {}).get("name") or "").strip()
    if not name:
        raise ValueError("Product name is required")
    description = str(
        payload["description"] if payload.get("description") is not None else (existing or {}).get("description") or ""
    ).strip()
    default_price = money(
        payload["default_price"] if payload.get("default_price") is not None else (existing or {}).get("default_price") or 0
    )
    if default_price < 0:
        raise ValueError("Price cannot be negative")
    if payload.get("taxable") is not None:
        taxable = 1 if payload.get("taxable") else 0
    else:
        taxable = 1 if (existing or {}).get("taxable") else 0
    if payload.get("is_active") is not None:
        is_active = 1 if payload.get("is_active") else 0
    elif existing:
        is_active = 1 if existing.get("is_active") else 0
    else:
        is_active = 1
    if payload.get("income_account_id") is not None:
        income_account_id = int(payload.get("income_account_id") or 0) or None
    else:
        income_account_id = (existing or {}).get("income_account_id")
    if income_account_id:
        account = query_one(conn, "SELECT id, account_type FROM accounts WHERE id = ?", (int(income_account_id),))
        if not account:
            raise ValueError("Income account not found")
        if account["account_type"] != "income":
            raise ValueError("Product income account must be an income account")
    return {
        "name": name,
        "description": description,
        "default_price": default_price,
        "taxable": taxable,
        "is_active": is_active,
        "income_account_id": income_account_id,
    }


def create_product(conn: sqlite3.Connection, payload: dict) -> dict:
    fields = save_product(conn, None, payload or {})
    conn.execute(
        """INSERT INTO products (name, description, default_price, taxable, income_account_id, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            fields["name"],
            fields["description"],
            fields["default_price"],
            fields["taxable"],
            fields["income_account_id"],
            fields["is_active"],
        ),
    )
    product_id = last_id(conn)
    audit(conn, "product", product_id, "created")
    conn.commit()
    return get_product(conn, product_id)


def update_product(conn: sqlite3.Connection, product_id: int, payload: dict) -> dict:
    existing = get_product(conn, product_id)
    if not existing:
        raise ValueError("Product not found")
    fields = save_product(conn, existing, payload or {})
    conn.execute(
        """UPDATE products SET name=?, description=?, default_price=?, taxable=?, income_account_id=?, is_active=?,
           updated_at=datetime('now') WHERE id=?""",
        (
            fields["name"],
            fields["description"],
            fields["default_price"],
            fields["taxable"],
            fields["income_account_id"],
            fields["is_active"],
            int(product_id),
        ),
    )
    audit(conn, "product", product_id, "updated")
    conn.commit()
    return get_product(conn, product_id)


def delete_product(conn: sqlite3.Connection, product_id: int) -> dict:
    existing = get_product(conn, product_id)
    if not existing:
        raise ValueError("Product not found")
    conn.execute("UPDATE products SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?", (int(product_id),))
    audit(conn, "product", product_id, "deleted")
    conn.commit()
    return {"ok": True}


def map_deal(row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    return {
        **row,
        "estimated_value": money(row.get("estimated_value")),
        "probability": int(row.get("probability") or 0),
        "weighted_value": money((float(row.get("estimated_value") or 0) * float(row.get("probability") or 0)) / 100),
    }


def list_deals(conn: sqlite3.Connection, search: str = "", stage: str = "", customer_id: Any = "") -> list[dict]:
    params: list[Any] = []
    sql = """SELECT d.*, c.name AS customer_name
      FROM deals d
      JOIN customers c ON c.id = d.customer_id
      WHERE d.deleted_at IS NULL"""
    if stage:
        sql += " AND d.stage = ?"
        params.append(str(stage))
    if customer_id:
        sql += " AND d.customer_id = ?"
        params.append(int(customer_id))
    if search:
        like = f"%{str(search).lower()}%"
        sql += """ AND (lower(d.name) LIKE ? OR lower(c.name) LIKE ?
          OR lower(d.owner) LIKE ? OR lower(d.tags) LIKE ?
          OR lower(d.external_crm_id) LIKE ?)"""
        params.extend([like, like, like, like, like])
    sql += """ ORDER BY CASE d.stage WHEN 'lead' THEN 1 WHEN 'qualified' THEN 2 WHEN 'proposal' THEN 3
      WHEN 'negotiation' THEN 4 WHEN 'won' THEN 5 ELSE 6 END, d.expected_close, d.id DESC"""
    return [map_deal(row) for row in query_all(conn, sql, params)]


def list_activities(
    conn: sqlite3.Connection,
    customer_id: Any = "",
    deal_id: Any = "",
    open_only: bool = False,
    task_only: bool = False,
) -> list[dict]:
    params: list[Any] = []
    sql = "SELECT * FROM activities WHERE deleted_at IS NULL"
    if customer_id:
        sql += " AND customer_id = ?"
        params.append(int(customer_id))
    if deal_id:
        sql += " AND deal_id = ?"
        params.append(int(deal_id))
    if open_only:
        sql += " AND status = 'open'"
    if task_only:
        sql += " AND activity_type = 'task'"
    sql += " ORDER BY COALESCE(due_date, '9999-12-31'), id DESC"
    rows = []
    for row in query_all(conn, sql, params):
        rows.append(
            {
                **row,
                "overdue": row.get("activity_type") == "task"
                and row.get("status") == "open"
                and bool(row.get("due_date"))
                and str(row.get("due_date")) < today(),
            }
        )
    return rows


def list_quotes(conn: sqlite3.Connection, deal_id: Any = "", customer_id: Any = "") -> list[dict]:
    params: list[Any] = []
    sql = "SELECT * FROM quotes WHERE deleted_at IS NULL"
    if deal_id:
        sql += " AND deal_id = ?"
        params.append(int(deal_id))
    if customer_id:
        sql += " AND customer_id = ?"
        params.append(int(customer_id))
    sql += " ORDER BY id DESC"
    return [map_quote(conn, row) for row in query_all(conn, sql, params)]


def get_deal(conn: sqlite3.Connection, deal_id: int) -> Optional[dict]:
    deal = next((item for item in list_deals(conn) if int(item["id"]) == int(deal_id)), None)
    if not deal:
        return None
    invoice = get_invoice(conn, deal["invoice_id"]) if deal.get("invoice_id") else None
    quotes = list_quotes(conn, deal_id=deal["id"])
    expenses = query_all(
        conn,
        """SELECT e.id, e.amount, e.date, e.category, e.notes, e.journal_entry_id
           FROM expenses e
           WHERE e.deleted_at IS NULL AND e.deal_id = ?
           ORDER BY e.date DESC, e.id DESC""",
        (int(deal["id"]),),
    )
    return {
        **deal,
        "quotes": quotes,
        "activities": list_activities(conn, deal_id=deal["id"]),
        "invoice": (
            {
                "id": invoice["id"],
                "status": invoice["status"],
                "total": invoice["total"],
                "issue_date": invoice["issue_date"],
                "journal_entry_id": invoice.get("journal_entry_id"),
                "payment_journal_entry_id": invoice.get("payment_journal_entry_id"),
                "invoice_number": invoice.get("invoice_number"),
            }
            if invoice
            else None
        ),
        "expenses": [{**row, "amount": money(row.get("amount"))} for row in expenses],
        "expense_total": money(sum(float(row.get("amount") or 0) for row in expenses)),
    }


def assert_customer(conn: sqlite3.Connection, customer_id: int) -> dict:
    customer = get_customer(conn, customer_id)
    if not customer:
        raise ValueError("Customer not found")
    return customer


def log_activity(conn: sqlite3.Connection, payload: dict, write_audit: bool = False) -> int:
    activity_type = str(payload.get("activity_type") or "note").lower()
    if activity_type not in ACTIVITY_TYPES:
        raise ValueError("Invalid activity type")
    subject = str(payload.get("subject") or "").strip()
    body = str(payload.get("body") or "").strip()
    if not subject and not body:
        raise ValueError("Activity needs a subject or notes")
    status = "done" if activity_type != "task" else ("done" if payload.get("status") == "done" else "open")
    conn.execute(
        """INSERT INTO activities
            (customer_id, contact_id, deal_id, activity_type, subject, body, due_date, status, owner, completed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            int(payload["customer_id"]) if payload.get("customer_id") else None,
            int(payload["contact_id"]) if payload.get("contact_id") else None,
            int(payload["deal_id"]) if payload.get("deal_id") else None,
            activity_type,
            subject or activity_type,
            body,
            payload.get("due_date") or None,
            status,
            str(payload.get("owner") or "").strip(),
            _now_iso() if status == "done" else None,
        ),
    )
    activity_id = last_id(conn)
    if write_audit:
        audit(conn, "activity", activity_id, "created", activity_type)
    return activity_id


def create_activity(conn: sqlite3.Connection, payload: dict) -> dict:
    if not payload.get("customer_id") and not payload.get("deal_id"):
        raise ValueError("Link the activity to a customer or deal")
    customer_id = int(payload["customer_id"]) if payload.get("customer_id") else None
    if payload.get("deal_id"):
        deal = query_one(conn, "SELECT * FROM deals WHERE id = ? AND deleted_at IS NULL", (int(payload["deal_id"]),))
        if not deal:
            raise ValueError("Deal not found")
        customer_id = customer_id or deal["customer_id"]
    if customer_id:
        assert_customer(conn, customer_id)
    activity_id = log_activity(conn, {**payload, "customer_id": customer_id}, write_audit=True)
    conn.commit()
    return next(item for item in list_activities(conn) if int(item["id"]) == int(activity_id))


def update_activity(conn: sqlite3.Connection, activity_id: int, payload: dict) -> dict:
    existing = next((item for item in list_activities(conn) if int(item["id"]) == int(activity_id)), None)
    if not existing:
        raise ValueError("Activity not found")
    activity_type = str(payload.get("activity_type") or existing["activity_type"]).lower()
    if activity_type not in ACTIVITY_TYPES:
        raise ValueError("Invalid activity type")
    status = str(payload.get("status") or existing["status"]).lower()
    if status not in ("open", "done"):
        raise ValueError("Invalid activity status")
    conn.execute(
        """UPDATE activities SET activity_type=?, subject=?, body=?, due_date=?, status=?, owner=?,
            completed_at=?, updated_at=datetime('now') WHERE id=?""",
        (
            activity_type,
            str(payload["subject"] if payload.get("subject") is not None else existing["subject"]).strip(),
            str(payload["body"] if payload.get("body") is not None else existing["body"]).strip(),
            payload["due_date"] if "due_date" in payload else existing.get("due_date"),
            status,
            str(payload["owner"] if payload.get("owner") is not None else existing.get("owner") or "").strip(),
            (existing.get("completed_at") or _now_iso()) if status == "done" else None,
            int(activity_id),
        ),
    )
    audit(conn, "activity", activity_id, "updated", status)
    conn.commit()
    return next(item for item in list_activities(conn) if int(item["id"]) == int(activity_id))


def complete_activity(conn: sqlite3.Connection, activity_id: int) -> dict:
    return update_activity(conn, activity_id, {"status": "done"})


def delete_activity(conn: sqlite3.Connection, activity_id: int) -> dict:
    existing = next((item for item in list_activities(conn) if int(item["id"]) == int(activity_id)), None)
    if not existing:
        raise ValueError("Activity not found")
    conn.execute("UPDATE activities SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?", (int(activity_id),))
    audit(conn, "activity", activity_id, "deleted")
    conn.commit()
    return {"ok": True}


def create_deal(conn: sqlite3.Connection, payload: dict) -> dict:
    customer = assert_customer(conn, payload.get("customer_id"))
    name = str(payload.get("name") or "").strip()
    if not name:
        raise ValueError("Deal name is required")
    stage = str(payload.get("stage") or "lead").lower()
    if stage not in STAGE_IDS:
        raise ValueError("Invalid pipeline stage")
    if stage == "lost" and not str(payload.get("loss_reason") or "").strip():
        raise ValueError("Loss reason is required")
    probability = clamp_probability(payload.get("probability"), stage_def(stage)["probability"])
    conn.execute(
        """INSERT INTO deals
            (customer_id, contact_id, name, stage, estimated_value, probability, expected_close, owner,
             loss_reason, next_action, next_action_date, notes, tags, external_crm_id, won_at, lost_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            customer["id"],
            int(payload["contact_id"]) if payload.get("contact_id") else None,
            name,
            stage,
            money(payload.get("estimated_value") or 0),
            probability,
            payload.get("expected_close") or None,
            str(payload.get("owner") or "").strip(),
            str(payload.get("loss_reason") or "").strip(),
            str(payload.get("next_action") or "").strip(),
            payload.get("next_action_date") or None,
            str(payload.get("notes") or "").strip(),
            str(payload.get("tags") or "").strip(),
            str(payload.get("external_crm_id") or "").strip(),
            _now_iso() if stage == "won" else None,
            _now_iso() if stage == "lost" else None,
        ),
    )
    deal_id = last_id(conn)
    audit(conn, "deal", deal_id, "created", stage)
    log_activity(
        conn,
        {
            "customer_id": customer["id"],
            "contact_id": payload.get("contact_id") or None,
            "deal_id": deal_id,
            "activity_type": "note",
            "subject": f"Deal opened in {stage_def(stage)['label']}",
            "body": name,
            "status": "done",
        },
    )
    conn.commit()
    if stage == "won":
        try:
            return convert_deal_to_invoice(conn, deal_id)["deal"]
        except Exception:
            conn.execute(
                "UPDATE deals SET stage='lead', probability=?, won_at=NULL, updated_at=datetime('now') WHERE id=?",
                (stage_def("lead")["probability"], deal_id),
            )
            conn.commit()
            raise
    return get_deal(conn, deal_id)


def update_deal(conn: sqlite3.Connection, deal_id: int, payload: dict) -> dict:
    existing = get_deal(conn, deal_id)
    if not existing:
        raise ValueError("Deal not found")
    customer = assert_customer(conn, payload["customer_id"] if payload.get("customer_id") is not None else existing["customer_id"])
    name = str(payload["name"] if payload.get("name") is not None else existing["name"]).strip()
    if not name:
        raise ValueError("Deal name is required")
    stage = str(payload["stage"] if payload.get("stage") is not None else existing["stage"]).lower()
    if stage not in STAGE_IDS:
        raise ValueError("Invalid pipeline stage")
    loss_reason = str(payload["loss_reason"] if payload.get("loss_reason") is not None else existing.get("loss_reason") or "").strip()
    if stage == "lost" and not loss_reason:
        raise ValueError("Loss reason is required")
    probability = existing["probability"]
    if payload.get("probability") is not None:
        probability = clamp_probability(payload.get("probability"), probability)
    elif stage != existing["stage"]:
        probability = stage_def(stage)["probability"]
    became_won = stage == "won" and existing["stage"] != "won"
    became_lost = stage == "lost" and existing["stage"] != "lost"
    conn.execute(
        """UPDATE deals SET customer_id=?, contact_id=?, name=?, stage=?, estimated_value=?, probability=?,
            expected_close=?, owner=?, loss_reason=?, next_action=?, next_action_date=?, notes=?, tags=?,
            external_crm_id=?, won_at=?, lost_at=?, updated_at=datetime('now')
           WHERE id=?""",
        (
            customer["id"],
            int(payload.get("contact_id") or 0) or None if payload.get("contact_id") is not None else existing.get("contact_id"),
            name,
            stage,
            money(payload["estimated_value"] if payload.get("estimated_value") is not None else existing["estimated_value"]),
            probability,
            (payload.get("expected_close") or None) if "expected_close" in payload else existing.get("expected_close"),
            str(payload["owner"] if payload.get("owner") is not None else existing.get("owner") or "").strip(),
            loss_reason,
            str(payload["next_action"] if payload.get("next_action") is not None else existing.get("next_action") or "").strip(),
            (payload.get("next_action_date") or None) if "next_action_date" in payload else existing.get("next_action_date"),
            str(payload["notes"] if payload.get("notes") is not None else existing.get("notes") or "").strip(),
            str(payload["tags"] if payload.get("tags") is not None else existing.get("tags") or "").strip(),
            str(
                payload["external_crm_id"] if payload.get("external_crm_id") is not None else existing.get("external_crm_id") or ""
            ).strip(),
            _now_iso() if became_won else existing.get("won_at") if stage == "won" else None,
            _now_iso() if became_lost else existing.get("lost_at") if stage == "lost" else None,
            int(deal_id),
        ),
    )
    if stage != existing["stage"]:
        audit(conn, "deal", deal_id, "stage", f"{existing['stage']}->{stage}")
        log_activity(
            conn,
            {
                "customer_id": customer["id"],
                "deal_id": int(deal_id),
                "activity_type": "note",
                "subject": f"Stage changed to {stage_def(stage)['label']}",
                "body": loss_reason if stage == "lost" else name,
                "status": "done",
            },
        )
    else:
        audit(conn, "deal", deal_id, "updated")
    conn.commit()
    if became_won and not existing.get("invoice_id"):
        try:
            return convert_deal_to_invoice(conn, deal_id)["deal"]
        except Exception:
            conn.execute(
                "UPDATE deals SET stage=?, probability=?, won_at=?, updated_at=datetime('now') WHERE id=?",
                (existing["stage"], existing["probability"], existing.get("won_at"), int(deal_id)),
            )
            conn.commit()
            raise
    return get_deal(conn, deal_id)


def delete_deal(conn: sqlite3.Connection, deal_id: int) -> dict:
    existing = get_deal(conn, deal_id)
    if not existing:
        raise ValueError("Deal not found")
    conn.execute("UPDATE deals SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?", (int(deal_id),))
    audit(conn, "deal", deal_id, "deleted")
    conn.commit()
    return {"ok": True}


def quote_tax(conn: sqlite3.Connection, customer: dict, items: list) -> dict:
    profile = get_entity_profile(conn)
    rate = 0 if customer.get("tax_exempt") else float(profile.get("default_sales_tax_rate") or 0)
    prepared = []
    for item in items or []:
        taxable = False if customer.get("tax_exempt") else item.get("taxable") in (True, 1, "1")
        prepared.append({**item, "taxable": taxable})
    subtotal = money(sum(float(item.get("quantity") or 0) * float(item.get("unit_price") or 0) for item in prepared))
    taxable_base = money(
        sum(
            float(item.get("quantity") or 0) * float(item.get("unit_price") or 0)
            for item in prepared
            if item.get("taxable")
        )
    )
    sales_tax_rate = round(rate * 10000) / 10000 if taxable_base > 0 else 0
    sales_tax_amount = money(taxable_base * sales_tax_rate) if taxable_base > 0 else 0
    return {
        "items": prepared,
        "subtotal": subtotal,
        "taxable": taxable_base > 0,
        "sales_tax_rate": sales_tax_rate,
        "sales_tax_amount": sales_tax_amount,
        "total": money(subtotal + sales_tax_amount),
    }


def normalize_quote_items(conn: sqlite3.Connection, items: list) -> list[dict]:
    rows = []
    for item in items or []:
        description = str(item.get("description") or "").strip()
        unit_price = item.get("unit_price")
        taxable = item.get("taxable")
        product_id = int(item["product_id"]) if item.get("product_id") else None
        if product_id:
            product = get_product(conn, product_id)
            if not product:
                raise ValueError("Product not found")
            if not description:
                description = product["name"]
            if unit_price is None or unit_price == "":
                unit_price = product["default_price"]
            if taxable is None:
                taxable = product["taxable"]
        if not description:
            continue
        rows.append(
            {
                "product_id": product_id,
                "description": description,
                "quantity": float(item.get("quantity") or 0),
                "unit_price": money(unit_price or 0),
                "taxable": 1 if taxable else 0,
            }
        )
    return rows


def replace_quote_items(conn: sqlite3.Connection, quote_id: int, items: list) -> None:
    conn.execute("DELETE FROM quote_items WHERE quote_id = ?", (int(quote_id),))
    for item in items:
        conn.execute(
            """INSERT INTO quote_items (quote_id, product_id, description, quantity, unit_price, taxable)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (
                int(quote_id),
                item.get("product_id"),
                item["description"],
                item["quantity"],
                item["unit_price"],
                1 if item.get("taxable") else 0,
            ),
        )


def map_quote(conn: sqlite3.Connection, row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    items = [
        {
            **item,
            "quantity": float(item.get("quantity") or 0),
            "unit_price": money(item.get("unit_price")),
            "taxable": int(item.get("taxable") or 0) == 1,
        }
        for item in query_all(conn, "SELECT * FROM quote_items WHERE quote_id = ? ORDER BY id", (int(row["id"]),))
    ]
    return {
        **row,
        "taxable": int(row.get("taxable") or 0) == 1,
        "subtotal": money(row.get("subtotal")),
        "sales_tax_amount": money(row.get("sales_tax_amount")),
        "total": money(row.get("total")),
        "items": items,
    }


def get_quote(conn: sqlite3.Connection, quote_id: int) -> Optional[dict]:
    return map_quote(conn, query_one(conn, "SELECT * FROM quotes WHERE id = ? AND deleted_at IS NULL", (int(quote_id),)))


def write_quote(conn: sqlite3.Connection, existing: Optional[dict], payload: dict) -> dict:
    deal_id = (
        int(payload.get("deal_id") or 0) or None
        if payload.get("deal_id") is not None
        else (existing or {}).get("deal_id")
    )
    customer_id = (
        int(payload.get("customer_id") or 0) or None
        if payload.get("customer_id") is not None
        else (existing or {}).get("customer_id")
    )
    if deal_id:
        deal = query_one(conn, "SELECT * FROM deals WHERE id = ? AND deleted_at IS NULL", (int(deal_id),))
        if not deal:
            raise ValueError("Deal not found")
        if customer_id and int(deal["customer_id"]) != int(customer_id):
            raise ValueError("Quote customer must match the deal")
        customer_id = deal["customer_id"]
    customer = assert_customer(conn, customer_id)
    items = normalize_quote_items(conn, payload.get("items") or (existing or {}).get("items") or [])
    if not items:
        raise ValueError("Add at least one quote line")
    totals = quote_tax(conn, customer, items)
    status = str(payload.get("status") or (existing or {}).get("status") or "draft").lower()
    if status not in QUOTE_STATUSES:
        raise ValueError("Invalid quote status")
    return {
        "deal_id": deal_id,
        "customer_id": customer["id"],
        "status": status,
        "issue_date": payload.get("issue_date") or (existing or {}).get("issue_date") or today(),
        "valid_until": (payload.get("valid_until") or None) if "valid_until" in payload else (existing or {}).get("valid_until"),
        "notes": str(payload["notes"] if payload.get("notes") is not None else (existing or {}).get("notes") or "").strip(),
        "totals": totals,
    }


def create_quote(conn: sqlite3.Connection, payload: dict) -> dict:
    fields = write_quote(conn, None, payload or {})
    if fields["status"] in ("accepted", "declined"):
        raise ValueError("Create the quote as draft or sent, then accept or decline it")
    conn.execute(
        """INSERT INTO quotes
            (deal_id, customer_id, status, issue_date, valid_until, notes, taxable, sales_tax_rate, sales_tax_amount, subtotal, total, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            fields["deal_id"],
            fields["customer_id"],
            fields["status"],
            fields["issue_date"],
            fields["valid_until"],
            fields["notes"],
            1 if fields["totals"]["taxable"] else 0,
            fields["totals"]["sales_tax_rate"],
            fields["totals"]["sales_tax_amount"],
            fields["totals"]["subtotal"],
            fields["totals"]["total"],
        ),
    )
    quote_id = last_id(conn)
    replace_quote_items(conn, quote_id, fields["totals"]["items"])
    if fields["deal_id"]:
        conn.execute(
            "UPDATE deals SET quote_id=?, updated_at=datetime('now') WHERE id=? AND quote_id IS NULL",
            (quote_id, fields["deal_id"]),
        )
    audit(conn, "quote", quote_id, "created", fields["status"])
    conn.commit()
    return get_quote(conn, quote_id)


def update_quote(conn: sqlite3.Connection, quote_id: int, payload: dict) -> dict:
    existing = get_quote(conn, quote_id)
    if not existing:
        raise ValueError("Quote not found")
    if existing.get("invoice_id"):
        raise ValueError("This quote already created an invoice and cannot be edited")
    fields = write_quote(conn, existing, payload or {})
    if fields["status"] == "accepted":
        return accept_quote(conn, quote_id)
    conn.execute(
        """UPDATE quotes SET deal_id=?, customer_id=?, status=?, issue_date=?, valid_until=?, notes=?,
            taxable=?, sales_tax_rate=?, sales_tax_amount=?, subtotal=?, total=?, updated_at=datetime('now')
           WHERE id=?""",
        (
            fields["deal_id"],
            fields["customer_id"],
            fields["status"],
            fields["issue_date"],
            fields["valid_until"],
            fields["notes"],
            1 if fields["totals"]["taxable"] else 0,
            fields["totals"]["sales_tax_rate"],
            fields["totals"]["sales_tax_amount"],
            fields["totals"]["subtotal"],
            fields["totals"]["total"],
            int(quote_id),
        ),
    )
    replace_quote_items(conn, quote_id, fields["totals"]["items"])
    audit(conn, "quote", quote_id, "updated", fields["status"])
    conn.commit()
    return get_quote(conn, quote_id)


def decline_quote(conn: sqlite3.Connection, quote_id: int) -> dict:
    existing = get_quote(conn, quote_id)
    if not existing:
        raise ValueError("Quote not found")
    if existing.get("invoice_id"):
        raise ValueError("This quote already created an invoice")
    conn.execute("UPDATE quotes SET status='declined', updated_at=datetime('now') WHERE id=?", (int(quote_id),))
    log_activity(
        conn,
        {
            "customer_id": existing["customer_id"],
            "deal_id": existing.get("deal_id"),
            "activity_type": "note",
            "subject": f"Quote #{quote_id} declined",
            "status": "done",
        },
    )
    audit(conn, "quote", quote_id, "declined")
    conn.commit()
    return get_quote(conn, quote_id)


def convert_deal_to_invoice(conn: sqlite3.Connection, deal_id: int) -> dict:
    deal = get_deal(conn, deal_id)
    if not deal:
        raise ValueError("Deal not found")
    if deal.get("invoice_id"):
        invoice = get_invoice(conn, deal["invoice_id"])
        if invoice:
            return {"deal": get_deal(conn, deal_id), "invoice": invoice, "created": False}
    quotes = [quote for quote in list_quotes(conn, deal_id=deal["id"]) if quote["status"] != "declined"]
    quote = next((item for item in quotes if item["status"] == "accepted"), quotes[0] if quotes else None)
    customer = assert_customer(conn, deal["customer_id"])
    items = []
    if quote and quote.get("items"):
        items = [
            {
                "product_id": item.get("product_id"),
                "description": item["description"],
                "quantity": item["quantity"],
                "unit_price": item["unit_price"],
                "taxable": False if customer.get("tax_exempt") else item.get("taxable"),
            }
            for item in quote["items"]
        ]
    elif money(deal.get("estimated_value")) > 0:
        items = [{"description": deal["name"], "quantity": 1, "unit_price": deal["estimated_value"], "taxable": False}]
    else:
        raise ValueError("Add a quote or an estimated value before creating an invoice")
    profile = get_entity_profile(conn)
    invoice = create_invoice(
        conn,
        {
            "customer_id": customer["id"],
            "status": "draft",
            "issue_date": today(),
            "due_date": deal.get("expected_close") or None,
            "notes": f"Draft from deal #{deal['id']}{', quote #' + str(quote['id']) if quote else ''}. Review before sending.",
            "taxable": any(item.get("taxable") for item in items),
            "sales_tax_rate": profile.get("default_sales_tax_rate"),
            "payment_terms": customer.get("payment_terms") or "",
            "items": items,
            "deal_id": deal["id"],
            "quote_id": quote["id"] if quote else None,
        },
    )
    conn.execute(
        """UPDATE deals SET invoice_id=?, quote_id=COALESCE(?, quote_id), stage='won', probability=100,
            won_at=COALESCE(won_at, datetime('now')), accounting_status=?, lost_at=NULL, updated_at=datetime('now')
           WHERE id=?""",
        (invoice["id"], quote["id"] if quote else None, invoice["status"], int(deal["id"])),
    )
    if quote:
        conn.execute(
            "UPDATE quotes SET status='accepted', invoice_id=?, updated_at=datetime('now') WHERE id=?",
            (invoice["id"], quote["id"]),
        )
    link = (
        f"invoice:{invoice['id']};quote:{quote['id'] if quote else ''};"
        f"journal:{invoice.get('journal_entry_id') or ''};payment:{invoice.get('payment_journal_entry_id') or ''}"
    )
    audit(conn, "deal", deal["id"], "invoiced", link)
    audit(conn, "invoice", invoice["id"], "from_deal", f"deal:{deal['id']};quote:{quote['id'] if quote else ''}")
    log_activity(
        conn,
        {
            "customer_id": customer["id"],
            "deal_id": deal["id"],
            "activity_type": "note",
            "subject": f"Draft invoice #{invoice['id']} created",
            "body": link,
            "status": "done",
        },
    )
    conn.commit()
    return {"deal": get_deal(conn, deal["id"]), "invoice": get_invoice(conn, invoice["id"]), "created": True}


def accept_quote(conn: sqlite3.Connection, quote_id: int) -> dict:
    quote = get_quote(conn, quote_id)
    if not quote:
        raise ValueError("Quote not found")
    if quote["status"] == "declined":
        raise ValueError("Declined quotes cannot be accepted")
    if quote.get("invoice_id"):
        return {"quote": get_quote(conn, quote_id), "invoice": get_invoice(conn, quote["invoice_id"]), "created": False}
    if not quote.get("deal_id"):
        conn.execute("UPDATE quotes SET status='accepted', updated_at=datetime('now') WHERE id=?", (int(quote_id),))
        customer = assert_customer(conn, quote["customer_id"])
        invoice = create_invoice(
            conn,
            {
                "customer_id": customer["id"],
                "status": "draft",
                "issue_date": today(),
                "notes": f"Draft from quote #{quote['id']}. Review before sending.",
                "taxable": quote.get("taxable"),
                "sales_tax_rate": quote.get("sales_tax_rate"),
                "items": [
                    {
                        "product_id": item.get("product_id"),
                        "description": item["description"],
                        "quantity": item["quantity"],
                        "unit_price": item["unit_price"],
                        "taxable": False if customer.get("tax_exempt") else item.get("taxable"),
                    }
                    for item in quote.get("items") or []
                ],
                "quote_id": quote["id"],
            },
        )
        conn.execute("UPDATE quotes SET invoice_id=?, updated_at=datetime('now') WHERE id=?", (invoice["id"], int(quote_id)))
        audit(conn, "quote", quote_id, "accepted", f"invoice:{invoice['id']}")
        audit(conn, "invoice", invoice["id"], "from_quote", f"quote:{quote_id}")
        conn.commit()
        return {"quote": get_quote(conn, quote_id), "invoice": get_invoice(conn, invoice["id"]), "created": True}
    deal = get_deal(conn, quote["deal_id"])
    if deal and deal.get("invoice_id"):
        conn.execute(
            "UPDATE quotes SET status='accepted', invoice_id=?, updated_at=datetime('now') WHERE id=?",
            (deal["invoice_id"], int(quote_id)),
        )
        conn.commit()
        return {
            "quote": get_quote(conn, quote_id),
            "invoice": get_invoice(conn, deal["invoice_id"]),
            "deal": get_deal(conn, deal["id"]),
            "created": False,
        }
    conn.execute("UPDATE quotes SET status='accepted', updated_at=datetime('now') WHERE id=?", (int(quote_id),))
    conn.execute(
        """UPDATE deals SET stage='won', probability=100, quote_id=?, won_at=COALESCE(won_at, datetime('now')),
           updated_at=datetime('now') WHERE id=?""",
        (int(quote_id), int(quote["deal_id"])),
    )
    conn.commit()
    converted = convert_deal_to_invoice(conn, quote["deal_id"])
    return {
        "quote": get_quote(conn, quote_id),
        "invoice": converted["invoice"],
        "deal": converted["deal"],
        "created": converted["created"],
    }


def on_invoice_saved(conn: sqlite3.Connection, invoice: Optional[dict], previous_status: Optional[str]) -> None:
    if not invoice:
        return
    deal_id = int(invoice.get("deal_id") or 0)
    deals = query_all(
        conn,
        "SELECT * FROM deals WHERE deleted_at IS NULL AND (invoice_id = ? OR id = ?)",
        (int(invoice["id"]), deal_id),
    )
    for deal in deals:
        status_changed = previous_status is not None and previous_status != invoice["status"]
        conn.execute(
            "UPDATE deals SET invoice_id=?, accounting_status=?, updated_at=datetime('now') WHERE id=?",
            (invoice["id"], invoice["status"], deal["id"]),
        )
        if not status_changed:
            continue
        body = (
            f"Invoice #{invoice['id']} is {invoice['status']}. Journal {invoice.get('journal_entry_id') or 'not posted'}. "
            f"Payment journal {invoice.get('payment_journal_entry_id') or 'none'}."
        )
        log_activity(
            conn,
            {
                "customer_id": deal["customer_id"],
                "deal_id": deal["id"],
                "activity_type": "note",
                "subject": f"Invoice #{invoice['id']} {invoice['status']}",
                "body": body,
                "status": "done",
            },
        )
        audit(conn, "deal", deal["id"], "invoice_status", body)
    if invoice.get("quote_id"):
        conn.execute(
            "UPDATE quotes SET invoice_id=?, updated_at=datetime('now') WHERE id=? AND invoice_id IS NULL",
            (invoice["id"], int(invoice["quote_id"])),
        )
    conn.commit()


def match_customer(conn: sqlite3.Connection, external_crm_id: str = "", email: str = "", name: str = "") -> Optional[dict]:
    external = str(external_crm_id or "").strip()
    if external:
        row = query_one(
            conn,
            "SELECT id FROM customers WHERE deleted_at IS NULL AND external_crm_id = ? LIMIT 1",
            (external,),
        )
        if row:
            return {"customer": get_customer(conn, row["id"]), "matchedOn": "external_crm_id"}
    email_norm = str(email or "").strip().lower()
    if email_norm:
        row = query_one(
            conn,
            """SELECT c.id FROM customers c
               LEFT JOIN customer_contacts cc ON cc.customer_id = c.id AND cc.deleted_at IS NULL
               WHERE c.deleted_at IS NULL AND (
                 lower(c.email) = ? OR lower(c.billing_email) = ? OR lower(cc.email) = ?
               )
               LIMIT 1""",
            (email_norm, email_norm, email_norm),
        )
        if row:
            return {"customer": get_customer(conn, row["id"]), "matchedOn": "email"}
    name_norm = normalize_customer_name(name)
    if name_norm:
        row = query_one(
            conn,
            "SELECT id FROM customers WHERE deleted_at IS NULL AND normalized_name = ? LIMIT 1",
            (name_norm,),
        )
        if row:
            return {"customer": get_customer(conn, row["id"]), "matchedOn": "name"}
    return None


def _normalize_email(value: Any) -> str:
    return str(value or "").strip().lower()


def crm_summary(conn: sqlite3.Connection, year: Any = None) -> dict:
    from .db import current_year

    y = str(int(year or current_year()))
    deals = list_deals(conn)
    stages = []
    for stage in DEAL_STAGES:
        rows = [deal for deal in deals if deal.get("stage") == stage["id"]]
        stages.append(
            {
                "stage": stage["id"],
                "label": stage["label"],
                "count": len(rows),
                "value": money(sum(float(deal.get("estimated_value") or 0) for deal in rows)),
                "weighted": money(sum(float(deal.get("weighted_value") or 0) for deal in rows)),
            }
        )
    open_deals = [deal for deal in deals if deal.get("stage") not in ("won", "lost")]
    won = [
        deal
        for deal in deals
        if deal.get("stage") == "won" and str(deal.get("won_at") or deal.get("updated_at") or "")[:4] == y
    ]
    lost = [
        deal
        for deal in deals
        if deal.get("stage") == "lost" and str(deal.get("lost_at") or deal.get("updated_at") or "")[:4] == y
    ]
    closed = len(won) + len(lost)
    linked = query_all(
        conn,
        """SELECT DISTINCT i.id, i.status, i.total, i.subtotal, i.sales_tax_amount, i.journal_entry_id, i.payment_journal_entry_id
           FROM invoices i
           LEFT JOIN deals d ON d.invoice_id = i.id AND d.deleted_at IS NULL
           WHERE i.deleted_at IS NULL
             AND i.status IN ('sent', 'paid')
             AND substr(i.issue_date, 1, 4) = ?
             AND (i.deal_id IS NOT NULL OR d.id IS NOT NULL)""",
        (y,),
    )
    expense_rows = query_all(
        conn,
        """SELECT amount FROM expenses
           WHERE deleted_at IS NULL AND (customer_id IS NOT NULL OR deal_id IS NOT NULL)
             AND substr(date, 1, 4) = ?""",
        (y,),
    )
    tasks = list_activities(conn, open_only=True, task_only=True)
    return {
        "year": int(y),
        "stages": stages,
        "openDealCount": len(open_deals),
        "openPipelineValue": money(sum(float(deal.get("estimated_value") or 0) for deal in open_deals)),
        "weightedPipeline": money(sum(float(deal.get("weighted_value") or 0) for deal in open_deals)),
        "wonCount": len(won),
        "wonValue": money(sum(float(deal.get("estimated_value") or 0) for deal in won)),
        "lostCount": len(lost),
        "lostValue": money(sum(float(deal.get("estimated_value") or 0) for deal in lost)),
        "winRate": round((len(won) / closed) * 1000) / 10 if closed else None,
        "invoicedFromDeals": money(sum(float(row.get("total") or 0) for row in linked)),
        "collectedFromDeals": money(
            sum(float(row.get("total") or 0) for row in linked if row.get("status") == "paid")
        ),
        "linkedExpenseTotal": money(sum(float(row.get("amount") or 0) for row in expense_rows)),
        "openTaskCount": len(tasks),
        "overdueTaskCount": len([task for task in tasks if task.get("overdue")]),
        "openTasks": tasks[:8],
        "ownership": "CRM keeps relationship data (contacts, deals, activities, quotes). Accounting keeps customers as billing entities, invoices, payments, expenses, and the ledger. External CRM ids are stored for a later connector; this build does not sync to HubSpot or another service.",
    }


def find_duplicate_customers(conn: sqlite3.Connection) -> list[dict]:
    customers = list_customers(conn)
    groups: list[dict] = []

    def push_group(match: str, key: str, ids: list) -> None:
        unique = list(dict.fromkeys(ids))
        if len(unique) < 2:
            return
        if any(group["match"] == match and group["key"] == key for group in groups):
            return
        groups.append(
            {
                "match": match,
                "key": key,
                "customers": [
                    {
                        "id": customer_id,
                        "name": next((item.get("name") for item in customers if int(item["id"]) == int(customer_id)), "")
                        or "",
                        "email": next(
                            (
                                item.get("email") or item.get("billing_email") or ""
                                for item in customers
                                if int(item["id"]) == int(customer_id)
                            ),
                            "",
                        ),
                    }
                    for customer_id in unique
                ],
            }
        )

    by_email: dict[str, list] = {}
    by_name: dict[str, list] = {}
    for customer in customers:
        for email in (customer.get("email"), customer.get("billing_email")):
            key = _normalize_email(email)
            if not key:
                continue
            by_email.setdefault(key, []).append(customer["id"])
        name_key = customer.get("normalized_name") or normalize_customer_name(customer.get("name"))
        if name_key:
            by_name.setdefault(name_key, []).append(customer["id"])
    for contact in query_all(conn, "SELECT customer_id, email FROM customer_contacts WHERE deleted_at IS NULL AND email <> ''"):
        key = _normalize_email(contact.get("email"))
        if not key:
            continue
        by_email.setdefault(key, []).append(contact["customer_id"])
    for key, ids in by_email.items():
        push_group("email", key, ids)
    for key, ids in by_name.items():
        push_group("name", key, ids)
    return groups


def _canon_key(key: Any) -> str:
    return "".join(ch for ch in str(key or "").lower() if ch.isalnum())


def _pick(mapped: dict, keys: list[str]) -> str:
    for key in keys:
        if mapped.get(key) is not None and str(mapped.get(key)).strip():
            return str(mapped.get(key)).strip()
    return ""


def import_customers(conn: sqlite3.Connection, rows: list) -> dict:
    created = 0
    updated = 0
    skipped = 0
    details = []
    for index, raw in enumerate(rows or []):
        mapped = {_canon_key(key): value for key, value in (raw or {}).items()}
        company = _pick(mapped, ["company", "customer", "account", "companyname", "legalname", "accountname"])
        person_name = _pick(mapped, ["name", "fullname"])
        first = _pick(mapped, ["firstname", "first"])
        last = _pick(mapped, ["lastname", "last"])
        contact_name = (
            _pick(mapped, ["contact", "contactname", "person"])
            or " ".join(part for part in (first, last) if part)
            or ("" if company else person_name)
        )
        name = company or person_name or contact_name
        if not name:
            skipped += 1
            continue
        email = _pick(mapped, ["email", "emailaddress", "billingemail"])
        phone = _pick(mapped, ["phone", "telephone", "mobile"])
        payload = {
            "name": name,
            "email": email,
            "phone": phone,
            "contact": contact_name if contact_name and contact_name != name else _pick(mapped, ["contact", "contactname", "person"]),
            "industry": _pick(mapped, ["industry"]),
            "source": _pick(mapped, ["source", "leadsource"]),
            "owner": _pick(mapped, ["owner"]),
            "external_crm_id": _pick(mapped, ["externalcrmid", "externalid", "crmid"]),
            "tags": _pick(mapped, ["tags", "tag"]),
            "notes": _pick(mapped, ["notes", "note"]),
            "billing_email": _pick(mapped, ["billingemail"]),
        }
        match = match_customer(
            conn,
            external_crm_id=payload["external_crm_id"],
            email=payload["email"] or payload["billing_email"],
            name=payload["name"],
        )
        compact = {key: value for key, value in payload.items() if str(value or "").strip()}
        if match:
            existing = match["customer"]
            contacts = [dict(contact) for contact in (existing.get("contacts") or [])]
            if contact_name or email:
                email_key = _normalize_email(email)
                idx = next(
                    (
                        i
                        for i, contact in enumerate(contacts)
                        if email_key and _normalize_email(contact.get("email")) == email_key
                    ),
                    -1,
                )
                contact_payload = {
                    "name": contact_name or person_name or name,
                    "email": email,
                    "phone": phone,
                    "title": _pick(mapped, ["title", "jobtitle"]),
                    "source": payload["source"],
                    "owner": payload["owner"],
                    "external_crm_id": payload["external_crm_id"],
                    "is_primary": len(contacts) == 0,
                    "is_billing": len(contacts) == 0,
                }
                if idx >= 0:
                    contacts[idx] = {**contacts[idx], **contact_payload, "id": contacts[idx].get("id")}
                else:
                    contacts.append(contact_payload)
            customer = update_customer(conn, existing["id"], {**compact, "contacts": contacts})
            action = "updated"
            updated += 1
        else:
            contacts = []
            if contact_name or email or phone:
                contacts.append(
                    {
                        "name": contact_name or name,
                        "email": email,
                        "phone": phone,
                        "title": _pick(mapped, ["title", "jobtitle"]),
                        "source": payload["source"],
                        "owner": payload["owner"],
                        "external_crm_id": payload["external_crm_id"],
                        "is_primary": True,
                        "is_billing": True,
                    }
                )
            customer = create_customer(conn, {**compact, "contacts": contacts})
            action = "created"
            created += 1
        if len(details) < 40:
            details.append(
                {
                    "row": index + 2,
                    "action": action,
                    "matchedOn": (match or {}).get("matchedOn") or "",
                    "id": customer["id"],
                    "name": customer["name"],
                }
            )
    return {"created": created, "updated": updated, "skipped": skipped, "details": details}


_ = (create_customer, list_customers, update_customer)
