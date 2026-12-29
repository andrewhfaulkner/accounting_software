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


def cash_flow_simple(conn: sqlite3.Connection, year: int | None = None) -> dict:
    from .accounts import account_by_code

    pl = profit_and_loss(conn, year)
    cash = account_by_code(conn, "1000")
    cash_bal = None
    if cash:
        cash_bal = next(
            (
                row
                for row in account_balances(conn, f"{pl['year']}-01-01", f"{pl['year']}-12-31")
                if row["id"] == cash["id"]
            ),
            None,
        )
    return {
        "year": pl["year"],
        "netIncome": pl["netIncome"],
        "cashChange": money(cash_bal["debits"] - cash_bal["credits"]) if cash_bal else 0,
        "note": "Simplified cash view from Cash account activity and net income (not a full SCF).",
    }


def list_audit_events(conn: sqlite3.Connection, limit: int = 100) -> list[dict]:
    cap = min(int(limit or 100), 500)
    return query_all(conn, "SELECT * FROM audit_events ORDER BY id DESC LIMIT ?", (cap,))


def monthly_results(conn: sqlite3.Connection, year: int | None = None) -> list[dict]:
    y = str(int(year or current_year()))
    rows = query_all(
        conn,
        """SELECT substr(je.entry_date, 1, 7) AS ym, a.account_type AS account_type,
                  COALESCE(SUM(jl.credit), 0) AS credits, COALESCE(SUM(jl.debit), 0) AS debits
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.entry_id
           JOIN accounts a ON a.id = jl.account_id
           WHERE je.deleted_at IS NULL
             AND substr(je.entry_date, 1, 4) = ?
             AND a.account_type IN ('income', 'expense', 'cogs')
           GROUP BY ym, a.account_type""",
        (y,),
    )
    cash_rows = query_all(
        conn,
        """SELECT substr(je.entry_date, 1, 7) AS ym,
                  COALESCE(SUM(jl.debit), 0) AS debits, COALESCE(SUM(jl.credit), 0) AS credits
           FROM journal_lines jl
           JOIN journal_entries je ON je.id = jl.entry_id
           JOIN accounts a ON a.id = jl.account_id
           WHERE je.deleted_at IS NULL
             AND substr(je.entry_date, 1, 4) = ?
             AND a.code = '1000'
           GROUP BY ym""",
        (y,),
    )
    labels = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    months = []
    for index, label in enumerate(labels):
        ym = f"{y}-{index + 1:02d}"
        income = sum(
            float(row.get("credits") or 0) - float(row.get("debits") or 0)
            for row in rows
            if row.get("ym") == ym and row.get("account_type") == "income"
        )
        expenses = sum(
            float(row.get("debits") or 0) - float(row.get("credits") or 0)
            for row in rows
            if row.get("ym") == ym and row.get("account_type") in ("expense", "cogs")
        )
        cash = next((row for row in cash_rows if row.get("ym") == ym), None)
        cash_in = float((cash or {}).get("debits") or 0)
        cash_out = float((cash or {}).get("credits") or 0)
        months.append(
            {
                "month": ym,
                "label": label,
                "income": money(income),
                "expenses": money(expenses),
                "net": money(income - expenses),
                "cashIn": money(cash_in),
                "cashOut": money(cash_out),
                "cash": money(cash_in - cash_out),
            }
        )
    return months


def dashboard(conn: sqlite3.Connection, year: int | None = None) -> dict:
    from .crm import crm_summary
    from .invoices import list_invoices
    from .tax import get_tax_accounting, sales_tax_summary

    y = int(year or current_year())
    pl = profit_and_loss(conn, y)
    sales_tax = sales_tax_summary(conn, y)
    open_invoices = list_invoices(conn, status="sent")
    ar = money(sum(float(item.get("total") or 0) for item in open_invoices))
    tax = get_tax_accounting(conn, y)
    franchise = tax.get("franchise") or {}
    calendar = tax.get("calendar") or []
    return {
        "year": y,
        "profitAndLoss": pl,
        "months": monthly_results(conn, y),
        "openInvoiceCount": len(open_invoices),
        "accountsReceivable": ar,
        "salesTax": sales_tax,
        "franchiseUnder": franchise.get("underThreshold"),
        "upcomingCompliance": [item for item in calendar if item.get("status") == "open"][:6],
        "crm": crm_summary(conn, y),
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
