"""Chart of accounts. Codes stay unique."""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

from .db import audit, last_id, query_all, query_one

ACCOUNT_TYPES = {"asset", "liability", "equity", "income", "cogs", "expense"}


def account_by_code(conn: sqlite3.Connection, code: str) -> Optional[dict]:
    return query_one(conn, "SELECT * FROM accounts WHERE code = ?", (str(code),))


def list_accounts(conn: sqlite3.Connection, active_only: bool = True) -> list[dict]:
    sql = (
        "SELECT * FROM accounts WHERE is_active = 1 ORDER BY code"
        if active_only
        else "SELECT * FROM accounts ORDER BY code"
    )
    return query_all(conn, sql)


def create_account(conn: sqlite3.Connection, payload: dict) -> dict:
    account_type = payload.get("account_type")
    if account_type not in ACCOUNT_TYPES:
        raise ValueError(f"Invalid account type: {account_type}")
    code = str(payload.get("code") or "").strip()
    existing = account_by_code(conn, code)
    if existing:
        raise ValueError("Another account already uses this code")
    conn.execute(
        """INSERT INTO accounts (code, name, account_type, tax_mapping, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, datetime('now'), datetime('now'))""",
        (
            code,
            str(payload.get("name") or "").strip(),
            account_type,
            str(payload.get("tax_mapping") or "").strip(),
        ),
    )
    account_id = last_id(conn)
    audit(conn, "account", account_id, "created", f"{code} {payload.get('name') or ''}")
    conn.commit()
    return query_one(conn, "SELECT * FROM accounts WHERE id = ?", (account_id,))


def update_account(conn: sqlite3.Connection, account_id: int, payload: dict) -> dict:
    existing = query_one(conn, "SELECT * FROM accounts WHERE id = ?", (int(account_id),))
    if not existing:
        raise ValueError("Account not found")
    account_type = payload.get("account_type") or existing["account_type"]
    if account_type not in ACCOUNT_TYPES:
        raise ValueError(f"Invalid account type: {account_type}")
    code = str(payload["code"] if payload.get("code") is not None else existing["code"]).strip()
    clash = account_by_code(conn, code)
    if clash and int(clash["id"]) != int(account_id):
        raise ValueError("Another account already uses this code")
    is_active = 0 if payload.get("is_active") is False or payload.get("is_active") == 0 else 1
    if "is_active" not in payload:
        is_active = int(existing["is_active"])
    conn.execute(
        """UPDATE accounts SET code=?, name=?, account_type=?, tax_mapping=?, is_active=?, updated_at=datetime('now')
           WHERE id=?""",
        (
            code,
            str(payload["name"] if payload.get("name") is not None else existing["name"]).strip(),
            account_type,
            str(payload["tax_mapping"] if payload.get("tax_mapping") is not None else existing["tax_mapping"]).strip(),
            is_active,
            int(account_id),
        ),
    )
    audit(conn, "account", account_id, "updated")
    conn.commit()
    return query_one(conn, "SELECT * FROM accounts WHERE id = ?", (int(account_id),))


_ = Any
