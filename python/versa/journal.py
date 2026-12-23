"""Balanced journal entries."""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

from .accounts import list_accounts
from .db import audit, last_id, money, query_all, query_one, today


def create_journal_entry(conn: sqlite3.Connection, payload: dict) -> dict:
    lines = payload.get("lines")
    if not isinstance(lines, list) or len(lines) < 2:
        raise ValueError("Journal entry needs at least two lines")
    normalized = []
    for line in lines:
        normalized.append(
            {
                "account_id": int(line.get("account_id")),
                "description": str(line.get("description") or "").strip(),
                "debit": money(line.get("debit")),
                "credit": money(line.get("credit")),
            }
        )
    debits = money(sum(line["debit"] for line in normalized))
    credits = money(sum(line["credit"] for line in normalized))
    if debits != credits:
        raise ValueError(f"Entry unbalanced: debits {debits} != credits {credits}")
    if debits == 0:
        raise ValueError("Entry amount cannot be zero")
    conn.execute(
        """INSERT INTO journal_entries (entry_date, memo, source_type, source_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            payload.get("entry_date") or today(),
            str(payload.get("memo") or ""),
            payload.get("source_type") or "manual",
            payload.get("source_id"),
        ),
    )
    entry_id = last_id(conn)
    for line in normalized:
        conn.execute(
            """INSERT INTO journal_lines (entry_id, account_id, description, debit, credit)
               VALUES (?, ?, ?, ?, ?)""",
            (entry_id, line["account_id"], line["description"], line["debit"], line["credit"]),
        )
    audit(conn, "journal", entry_id, "created", payload.get("memo") or "")
    conn.commit()
    return get_journal_entry(conn, entry_id)


def get_journal_entry(conn: sqlite3.Connection, entry_id: int) -> Optional[dict]:
    entry = query_one(
        conn,
        "SELECT * FROM journal_entries WHERE id = ? AND deleted_at IS NULL",
        (int(entry_id),),
    )
    if not entry:
        return None
    entry["lines"] = query_all(
        conn,
        """SELECT jl.*, a.code AS account_code, a.name AS account_name
           FROM journal_lines jl
           JOIN accounts a ON a.id = jl.account_id
           WHERE jl.entry_id = ?
           ORDER BY jl.id""",
        (int(entry_id),),
    )
    return entry


def list_journal_entries(conn: sqlite3.Connection, from_date: str = "", to_date: str = "") -> list[dict]:
    params: list[Any] = []
    sql = "SELECT * FROM journal_entries WHERE deleted_at IS NULL"
    if from_date:
        sql += " AND entry_date >= ?"
        params.append(str(from_date))
    if to_date:
        sql += " AND entry_date <= ?"
        params.append(str(to_date))
    sql += " ORDER BY entry_date DESC, id DESC"
    entries = query_all(conn, sql, params)
    for entry in entries:
        entry["lines"] = query_all(
            conn,
            """SELECT jl.*, a.code AS account_code, a.name AS account_name
               FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
               WHERE jl.entry_id = ? ORDER BY jl.id""",
            (entry["id"],),
        )
        entry["total"] = money(sum(float(line.get("debit") or 0) for line in entry["lines"]))
    return entries


def account_balances(conn: sqlite3.Connection, from_date: str = "", to_date: str = "") -> list[dict]:
    accounts = list_accounts(conn, active_only=False)
    result = []
    for account in accounts:
        params: list[Any] = [account["id"]]
        sql = """
          SELECT COALESCE(SUM(jl.debit),0) AS debits, COALESCE(SUM(jl.credit),0) AS credits
          FROM journal_lines jl
          JOIN journal_entries je ON je.id = jl.entry_id
          WHERE je.deleted_at IS NULL AND jl.account_id = ?"""
        if from_date:
            sql += " AND je.entry_date >= ?"
            params.append(str(from_date))
        if to_date:
            sql += " AND je.entry_date <= ?"
            params.append(str(to_date))
        row = query_one(conn, sql, params) or {"debits": 0, "credits": 0}
        debits = money(row["debits"])
        credits = money(row["credits"])
        if account["account_type"] in ("asset", "expense", "cogs"):
            balance = money(debits - credits)
        else:
            balance = money(credits - debits)
        result.append({**account, "debits": debits, "credits": credits, "balance": balance})
    return result
