"""Customer count, open invoices, and trial balance."""

from __future__ import annotations

import sqlite3

from .db import current_year, money, query_all
from .invoices import list_invoices
from .journal import account_balances


def customer_count(conn: sqlite3.Connection) -> int:
    row = conn.execute("SELECT COUNT(*) AS c FROM customers WHERE deleted_at IS NULL").fetchone()
    return int(row["c"])


def open_invoices(conn: sqlite3.Connection) -> list[dict]:
    return list_invoices(conn, status="sent")


def trial_balance(conn: sqlite3.Connection, year: int | None = None) -> dict:
    y = int(year or current_year())
    rows = [
        account
        for account in account_balances(conn, f"{y}-01-01", f"{y}-12-31")
        if account["debits"] or account["credits"]
    ]
    return {
        "year": y,
        "rows": rows,
        "totalDebits": money(sum(account["debits"] for account in rows)),
        "totalCredits": money(sum(account["credits"] for account in rows)),
    }


def journals_balanced(conn: sqlite3.Connection) -> bool:
    rows = query_all(
        conn,
        """SELECT je.id,
                  COALESCE(SUM(jl.debit),0) AS debits,
                  COALESCE(SUM(jl.credit),0) AS credits
           FROM journal_entries je
           LEFT JOIN journal_lines jl ON jl.entry_id = je.id
           WHERE je.deleted_at IS NULL
           GROUP BY je.id""",
    )
    return all(money(row["debits"]) == money(row["credits"]) and money(row["debits"]) != 0 for row in rows)
