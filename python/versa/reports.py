"""Customer count, open invoices, and trial balance."""

from __future__ import annotations

import sqlite3

from sqlalchemy import func, select

from .db import current_year, money, query_all
from .invoices import list_invoices
from .journal import account_balances
from .models import Customer, Invoice


def customer_count(conn: sqlite3.Connection) -> int:
    session = getattr(conn, "session", None)
    if session is not None:
        value = session.scalar(
            select(func.count()).select_from(Customer).where(Customer.deleted_at.is_(None))
        )
        return int(value or 0)
    row = conn.execute("SELECT COUNT(*) AS c FROM customers WHERE deleted_at IS NULL").fetchone()
    return int(row["c"])


def open_invoices(conn: sqlite3.Connection) -> list[dict]:
    session = getattr(conn, "session", None)
    if session is not None:
        ids = [
            int(row)
            for row in session.scalars(
                select(Invoice.id).where(Invoice.deleted_at.is_(None), Invoice.status == "sent")
            ).all()
        ]
        listed = list_invoices(conn, status="sent")
        if {int(row["id"]) for row in listed} != set(ids):
            raise ValueError("Open invoices from the model and the ledger query do not match")
        return listed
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


def profit_and_loss(conn: sqlite3.Connection, year: int | None = None) -> dict:
    y = int(year or current_year())
    balances = account_balances(conn, f"{y}-01-01", f"{y}-12-31")
    income = [row for row in balances if row["account_type"] == "income"]
    cogs = [row for row in balances if row["account_type"] == "cogs"]
    expenses = [row for row in balances if row["account_type"] == "expense"]
    total_income = money(sum(row["balance"] for row in income))
    total_cogs = money(sum(row["balance"] for row in cogs))
    total_expenses = money(sum(row["balance"] for row in expenses))
    gross_profit = money(total_income - total_cogs)
    net_income = money(gross_profit - total_expenses)
    return {
        "year": y,
        "from": f"{y}-01-01",
        "to": f"{y}-12-31",
        "income": income,
        "cogs": cogs,
        "expenses": expenses,
        "totalIncome": total_income,
        "totalCogs": total_cogs,
        "totalExpenses": total_expenses,
        "grossProfit": gross_profit,
        "netIncome": net_income,
    }


def balance_sheet(conn: sqlite3.Connection, as_of: str = "") -> dict:
    from .db import today

    to = as_of or today()
    balances = account_balances(conn, "", to)
    assets = [row for row in balances if row["account_type"] == "asset"]
    liabilities = [row for row in balances if row["account_type"] == "liability"]
    equity = [row for row in balances if row["account_type"] == "equity"]
    pl = profit_and_loss(conn, int(to[:4]))
    total_assets = money(sum(row["balance"] for row in assets))
    total_liabilities = money(sum(row["balance"] for row in liabilities))
    equity_subtotal = money(sum(row["balance"] for row in equity))
    total_equity = money(equity_subtotal + pl["netIncome"])
    return {
        "asOf": to,
        "assets": assets,
        "liabilities": liabilities,
        "equity": equity,
        "retainedEarningsYtd": pl["netIncome"],
        "totalAssets": total_assets,
        "totalLiabilities": total_liabilities,
        "totalEquity": total_equity,
        "balanced": money(total_assets) == money(total_liabilities + total_equity),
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
