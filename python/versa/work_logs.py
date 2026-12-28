"""Customer work logs. They do not post a journal."""

from __future__ import annotations

import re
import sqlite3
from typing import Any, Optional

from .db import audit, last_id, money, query_all, query_one, today

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _map(row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    hours = row.get("hours")
    amount = row.get("amount")
    return {
        "id": int(row["id"]),
        "customer_id": int(row["customer_id"]),
        "account_id": None if row.get("account_id") is None else int(row["account_id"]),
        "account_code": row.get("account_code") or "",
        "account_name": row.get("account_name") or "",
        "work_date": row.get("work_date") or "",
        "description": row.get("description") or "",
        "hours": None if hours is None or hours == "" else float(hours),
        "amount": None if amount is None or amount == "" else money(amount),
    }


def list_work_logs(conn: sqlite3.Connection, customer_id: Any = "") -> list[dict]:
    customer = int(customer_id or 0)
    if not customer:
        return []
    return [
        _map(row)
        for row in query_all(
            conn,
            """SELECT w.*, a.code AS account_code, a.name AS account_name
               FROM work_logs w
               LEFT JOIN accounts a ON a.id = w.account_id
               WHERE w.deleted_at IS NULL AND w.customer_id = ?
               ORDER BY w.work_date DESC, w.id DESC""",
            (customer,),
        )
    ]


def create_work_log(conn: sqlite3.Connection, payload: dict) -> dict:
    customer_id = int(payload.get("customer_id") or 0)
    customer = query_one(conn, "SELECT id FROM customers WHERE id = ? AND deleted_at IS NULL", (customer_id,))
    if not customer:
        raise ValueError("Customer not found")
    description = str(payload.get("description") or "").strip()
    if not description:
        raise ValueError("Description is required")
    work_date = str(payload.get("work_date") or today()).strip()
    if not DATE_RE.match(work_date):
        raise ValueError("Use a date in YYYY-MM-DD form")
    hours_given = payload.get("hours") not in (None, "") and str(payload.get("hours")).replace(".", "", 1).lstrip("-").isdigit()
    amount_given = payload.get("amount") not in (None, "")
    try:
        if hours_given:
            float(payload.get("hours"))
        else:
            hours_given = False
    except (TypeError, ValueError):
        hours_given = False
    try:
        if amount_given:
            float(payload.get("amount"))
        else:
            amount_given = False
    except (TypeError, ValueError):
        amount_given = False
    if not hours_given and not amount_given:
        raise ValueError("Enter hours or an amount")
    hours = round(float(payload.get("hours")) * 100) / 100 if hours_given else None
    amount = money(payload.get("amount")) if amount_given else None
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
    work_log_id = last_id(conn)
    audit(conn, "work_log", work_log_id, "created", description)
    conn.commit()
    return _map(
        query_one(
            conn,
            """SELECT w.*, a.code AS account_code, a.name AS account_name
               FROM work_logs w LEFT JOIN accounts a ON a.id = w.account_id
               WHERE w.id = ?""",
            (work_log_id,),
        )
    )


def delete_work_log(conn: sqlite3.Connection, work_log_id: int) -> dict:
    row = query_one(conn, "SELECT * FROM work_logs WHERE id = ? AND deleted_at IS NULL", (int(work_log_id),))
    if not row:
        raise ValueError("Work log not found")
    conn.execute(
        "UPDATE work_logs SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?",
        (int(work_log_id),),
    )
    audit(conn, "work_log", work_log_id, "deleted", row.get("description") or "")
    conn.commit()
    return {"ok": True}
