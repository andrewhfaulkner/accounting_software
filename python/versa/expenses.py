"""Expenses post a balanced cash journal. Posted books fields stay locked."""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

from .accounts import account_by_code
from .customers import get_customer
from .db import audit, last_id, money, query_all, query_one, today
from .journal import create_journal_entry


def list_expenses(conn: sqlite3.Connection, search: str = "", account_id: Any = "") -> list[dict]:
    sql = """
    SELECT e.*, a.code AS account_code, a.name AS account_name, v.name AS vendor_name,
           c.name AS customer_name, d.name AS deal_name
    FROM expenses e
    LEFT JOIN accounts a ON a.id = e.account_id
    LEFT JOIN vendors v ON v.id = e.vendor_id
    LEFT JOIN customers c ON c.id = e.customer_id
    LEFT JOIN deals d ON d.id = e.deal_id
    WHERE e.deleted_at IS NULL"""
    params: list[Any] = []
    if account_id:
        sql += " AND e.account_id = ?"
        params.append(int(account_id))
    if search:
        like = f"%{str(search).lower()}%"
        sql += """ AND (lower(e.notes) LIKE ? OR lower(e.category) LIKE ? OR lower(COALESCE(v.name,'')) LIKE ?
          OR lower(COALESCE(c.name,'')) LIKE ? OR lower(COALESCE(d.name,'')) LIKE ?)"""
        params.extend([like, like, like, like, like])
    sql += " ORDER BY e.date DESC, e.id DESC"
    return query_all(conn, sql, params)


def get_expense(conn: sqlite3.Connection, expense_id: int) -> Optional[dict]:
    return query_one(
        conn,
        """SELECT e.*, a.code AS account_code, a.name AS account_name, v.name AS vendor_name,
                c.name AS customer_name, d.name AS deal_name
         FROM expenses e
         LEFT JOIN accounts a ON a.id = e.account_id
         LEFT JOIN vendors v ON v.id = e.vendor_id
         LEFT JOIN customers c ON c.id = e.customer_id
         LEFT JOIN deals d ON d.id = e.deal_id
         WHERE e.id = ? AND e.deleted_at IS NULL""",
        (int(expense_id),),
    )


def post_expense_journal(conn: sqlite3.Connection, expense: dict) -> dict:
    cash = (account_by_code(conn, "1000") or {}).get("id")
    account_id = expense.get("account_id") or (account_by_code(conn, "6900") or {}).get("id")
    if not cash or not account_id:
        raise ValueError("Cash/expense accounts missing")
    return create_journal_entry(
        conn,
        {
            "entry_date": expense["date"],
            "memo": expense.get("notes") or expense.get("category") or f"Expense #{expense['id']}",
            "source_type": "expense",
            "source_id": expense["id"],
            "lines": [
                {
                    "account_id": account_id,
                    "description": expense.get("notes") or expense.get("category"),
                    "debit": expense["amount"],
                    "credit": 0,
                },
                {
                    "account_id": cash,
                    "description": expense.get("notes") or expense.get("category"),
                    "debit": 0,
                    "credit": expense["amount"],
                },
            ],
        },
    )


def expense_links(conn: sqlite3.Connection, payload: dict, existing: Optional[dict] = None) -> dict:
    existing = existing or {}
    if "customer_id" in payload:
        customer_id = int(payload.get("customer_id") or 0) or None
    else:
        customer_id = int(existing["customer_id"]) if existing.get("customer_id") else None
    if "deal_id" in payload:
        deal_id = int(payload.get("deal_id") or 0) or None
    else:
        deal_id = int(existing["deal_id"]) if existing.get("deal_id") else None
    if customer_id and not get_customer(conn, customer_id):
        raise ValueError("Customer not found")
    if deal_id:
        deal = query_one(conn, "SELECT id, customer_id FROM deals WHERE id = ? AND deleted_at IS NULL", (int(deal_id),))
        if not deal:
            raise ValueError("Deal not found")
        if customer_id and int(deal["customer_id"]) != int(customer_id):
            raise ValueError("Deal belongs to a different customer")
    return {"customer_id": customer_id, "deal_id": deal_id}


def work_expense_fields(conn: sqlite3.Connection, payload: dict, existing: Optional[dict] = None) -> dict:
    existing = existing or {}
    if "engagement_id" in payload:
        engagement_id = int(payload.get("engagement_id") or 0) or None
    else:
        engagement_id = int(existing["engagement_id"]) if existing.get("engagement_id") else None
    if "pass_through" in payload:
        pass_through = 1 if payload.get("pass_through") else 0
    else:
        pass_through = 1 if int(existing.get("pass_through") or 0) else 0
    markup = money(payload["markup_percent"] if "markup_percent" in payload else existing.get("markup_percent") or 0)
    if markup < 0:
        raise ValueError("Markup cannot be negative")
    if engagement_id:
        engagement = query_one(
            conn,
            "SELECT id, customer_id FROM engagements WHERE id = ? AND deleted_at IS NULL",
            (int(engagement_id),),
        )
        if not engagement:
            raise ValueError("Project not found")
        customer_id = (
            int(payload.get("customer_id") or 0) or None
            if "customer_id" in payload
            else (int(existing["customer_id"]) if existing.get("customer_id") else None)
        )
        if customer_id and int(engagement["customer_id"]) != int(customer_id):
            raise ValueError("Project belongs to a different customer")
    return {"engagement_id": engagement_id, "pass_through": pass_through, "markup_percent": markup}


def create_expense(conn: sqlite3.Connection, payload: dict) -> dict:
    amount = money(payload.get("amount"))
    if not (amount > 0):
        raise ValueError("Amount must be positive")
    account_id = int(payload["account_id"]) if payload.get("account_id") else (account_by_code(conn, "6900") or {}).get("id")
    links = expense_links(conn, payload)
    work = work_expense_fields(conn, payload)
    conn.execute(
        """INSERT INTO expenses
          (amount, date, account_id, vendor_id, category, notes, customer_id, deal_id, engagement_id, pass_through, markup_percent, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            amount,
            payload.get("date") or today(),
            account_id or None,
            int(payload["vendor_id"]) if payload.get("vendor_id") else None,
            str(payload.get("category") or "General").strip(),
            str(payload.get("notes") or "").strip(),
            links["customer_id"],
            links["deal_id"],
            work["engagement_id"],
            work["pass_through"],
            work["markup_percent"],
        ),
    )
    expense_id = last_id(conn)
    expense = get_expense(conn, expense_id)
    entry = post_expense_journal(conn, expense)
    conn.execute("UPDATE expenses SET journal_entry_id=? WHERE id=?", (entry["id"], expense_id))
    audit(conn, "expense", expense_id, "created")
    conn.commit()
    return get_expense(conn, expense_id)


def update_expense(conn: sqlite3.Connection, expense_id: int, payload: dict) -> dict:
    existing = get_expense(conn, expense_id)
    if not existing:
        raise ValueError("Expense not found")
    links = expense_links(conn, payload, existing)
    work = work_expense_fields(conn, payload, existing)
    next_amount = money(payload["amount"] if payload.get("amount") is not None else existing["amount"])
    next_date = payload.get("date") or existing["date"]
    next_account = int(payload["account_id"]) if payload.get("account_id") else existing["account_id"]
    next_vendor = (
        int(payload["vendor_id"]) or None if payload.get("vendor_id") is not None else existing["vendor_id"]
    )
    next_category = str(payload["category"] if payload.get("category") is not None else existing["category"]).strip()
    next_notes = str(payload["notes"] if payload.get("notes") is not None else existing["notes"]).strip()
    books_changed = (
        next_amount != money(existing["amount"])
        or next_date != existing["date"]
        or int(next_account or 0) != int(existing["account_id"] or 0)
        or int(next_vendor or 0) != int(existing["vendor_id"] or 0)
        or next_category != str(existing.get("category") or "")
        or next_notes != str(existing.get("notes") or "")
    )
    if existing.get("journal_entry_id") and books_changed:
        raise ValueError(
            "Posted expenses cannot change amount or accounts. Customer and deal links can still be updated."
        )
    conn.execute(
        """UPDATE expenses SET amount=?, date=?, account_id=?, vendor_id=?, category=?, notes=?, customer_id=?, deal_id=?,
          engagement_id=?, pass_through=?, markup_percent=?, updated_at=datetime('now') WHERE id=?""",
        (
            next_amount,
            next_date,
            next_account,
            next_vendor,
            next_category,
            next_notes,
            links["customer_id"],
            links["deal_id"],
            work["engagement_id"],
            work["pass_through"],
            work["markup_percent"],
            int(expense_id),
        ),
    )
    audit(conn, "expense", expense_id, "updated")
    conn.commit()
    return get_expense(conn, expense_id)


def delete_expense(conn: sqlite3.Connection, expense_id: int) -> dict:
    conn.execute(
        "UPDATE expenses SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?",
        (int(expense_id),),
    )
    audit(conn, "expense", expense_id, "deleted")
    conn.commit()
    return {"ok": True}
