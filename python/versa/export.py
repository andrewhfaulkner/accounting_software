"""Excel export of the current books."""

from __future__ import annotations

import base64
import io
from datetime import datetime, timezone
from typing import Any

from openpyxl import Workbook

from .db import current_year, query_all
from .reports import balance_sheet, profit_and_loss


def _sheet(book: Workbook, title: str, rows: list[dict]) -> None:
    sheet = book.create_sheet(title[:31])
    payload = rows or [{"note": "No rows"}]
    headers: list[str] = []
    for row in payload:
        for key in row.keys():
            if key not in headers:
                headers.append(str(key))
    sheet.append(headers)
    for row in payload:
        sheet.append([_cell(row.get(key)) for key in headers])


def _cell(value: Any) -> Any:
    if value is None:
        return ""
    if isinstance(value, (str, int, float, bool)):
        return value
    return str(value)


def export_excel(books) -> dict:
    year = current_year()
    conn = books.conn
    book = Workbook()
    default = book.active
    book.remove(default)
    company = books.get_company_profile()
    _sheet(
        book,
        "Company Profile",
        [
            {
                key: company.get(key)
                for key in (
                    "legal_name",
                    "dba_name",
                    "contact_name",
                    "phone",
                    "email",
                    "website",
                    "address_line1",
                    "address_line2",
                    "city",
                    "state",
                    "postal_code",
                    "country",
                    "ein",
                    "texas_taxpayer_number",
                    "entity_type",
                    "tax_year",
                    "default_sales_tax_rate",
                    "payment_terms",
                    "payment_instructions",
                    "has_logo",
                )
            }
        ],
    )
    _sheet(book, "Accounts", books.list_accounts(active_only=False))
    customers = books.list_customers()
    customer_rows = []
    contacts = []
    accounts = []
    for customer in customers:
        full = books.get_customer(customer["id"]) or customer
        customer_rows.append(
            {
                **customer,
                "contact_count": len(full.get("contacts") or []),
                "account_count": len(full.get("accounts") or []),
            }
        )
        for contact in full.get("contacts") or []:
            contacts.append({"customer_id": customer["id"], "customer_name": customer.get("name"), **contact})
        for account in full.get("accounts") or []:
            accounts.append({"customer_id": customer["id"], "customer_name": customer.get("name"), **account})
    _sheet(book, "Customers", customer_rows)
    _sheet(book, "Customer Contacts", contacts)
    _sheet(book, "Customer Accounts", accounts)
    _sheet(book, "Vendors", books.list_vendors())
    _sheet(book, "Invoices", books.list_invoices())
    _sheet(book, "Expenses", books.list_expenses())
    journal_rows = []
    for entry in books.list_journal_entries():
        for line in entry.get("lines") or []:
            journal_rows.append(
                {
                    "entry_id": entry["id"],
                    "entry_date": entry.get("entry_date"),
                    "memo": entry.get("memo"),
                    "account": f"{line.get('account_code')} {line.get('account_name')}",
                    "debit": line.get("debit"),
                    "credit": line.get("credit"),
                }
            )
    _sheet(book, "Journal", journal_rows)
    pl = profit_and_loss(conn, year)
    tb = books.trial_balance(year)
    bs = balance_sheet(conn)
    tax = books.get_tax_accounting(year)
    _sheet(
        book,
        "PL Summary",
        [
            {"metric": "Revenue", "amount": pl["totalIncome"]},
            {"metric": "COGS", "amount": pl["totalCogs"]},
            {"metric": "Expenses", "amount": pl["totalExpenses"]},
            {"metric": "Net income", "amount": pl["netIncome"]},
        ],
    )
    _sheet(book, "Trial Balance", tb.get("rows") or [])
    _sheet(
        book,
        "Balance Sheet",
        [
            {"metric": "Total assets", "amount": bs["totalAssets"]},
            {"metric": "Total liabilities", "amount": bs["totalLiabilities"]},
            {"metric": "Total equity", "amount": bs["totalEquity"]},
        ],
    )
    _sheet(book, "Compliance", tax.get("calendar") or [])
    _sheet(book, "1099 Watch", tax.get("form1099") or [])
    _sheet(book, "Products", books.list_products())
    _sheet(book, "Deals", books.list_deals())
    _sheet(book, "Activities", books.list_activities())
    quotes = books.list_quotes()
    _sheet(book, "Quotes", [{key: value for key, value in quote.items() if key != "items"} for quote in quotes])
    quote_lines = []
    for quote in quotes:
        for item in quote.get("items") or []:
            quote_lines.append(
                {
                    "quote_id": quote["id"],
                    "customer_id": quote.get("customer_id"),
                    "deal_id": quote.get("deal_id"),
                    **item,
                }
            )
    _sheet(book, "Quote Lines", quote_lines)
    _sheet(book, "Engagements", books.list_engagements())
    _sheet(book, "Time Entries", books.list_time())
    _sheet(book, "Tasks", books.list_tasks())
    _sheet(book, "Team", books.list_members())
    delivery = books.work_profitability(year)
    _sheet(
        book,
        "Client Profit",
        [
            {
                "customer": row.get("customer_name"),
                "engagement": row.get("name"),
                "type": row.get("engagement_type"),
                "status": row.get("status"),
                "consumed_percent": row.get("consumed_percent"),
                "deferred_balance": row.get("deferred_balance"),
                "revenue": (row.get("economics") or {}).get("billed_revenue"),
                "labor_cost": (row.get("economics") or {}).get("labor_cost"),
                "passthrough_cost": (row.get("economics") or {}).get("passthrough_cost"),
                "estimated_margin": (row.get("economics") or {}).get("estimated_margin"),
                "unbilled": (row.get("economics") or {}).get("unbilled"),
                "invoiced": (row.get("economics") or {}).get("invoiced"),
                "paid": (row.get("economics") or {}).get("paid"),
                "outstanding": (row.get("economics") or {}).get("outstanding"),
            }
            for row in delivery.get("engagements") or []
        ],
    )
    _sheet(book, "Audit", query_all(conn, "SELECT * FROM audit_events ORDER BY id DESC LIMIT 500"))
    buffer = io.BytesIO()
    book.save(buffer)
    data = buffer.getvalue()
    stamp = datetime.now(timezone.utc).date().isoformat()
    return {
        "file_name": f"versa-export-{stamp}.xlsx",
        "byte_length": len(data),
        "accounts": len(books.list_accounts(active_only=False)),
        "invoices": len(books.list_invoices()),
        "expenses": len(books.list_expenses()),
        "base64": base64.b64encode(data).decode("ascii"),
    }
