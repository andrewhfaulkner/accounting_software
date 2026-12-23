"""Invoice rules: posted lines locked, paid is status-only, posting stays balanced."""

from __future__ import annotations

import json
import sqlite3
from datetime import date, timedelta
from typing import Any, Optional

from .accounts import account_by_code
from .company import get_entity_profile
from .customers import get_customer
from .db import audit, current_year, last_id, money, query_all, query_one, today
from .journal import create_journal_entry

INVOICE_STATUSES = {"draft", "sent", "paid", "void"}
SALES_TAX_COMBINED_MAX = 0.0825
INVOICE_DOC_PUBLIC = "id, invoice_id, kind, file_name, sha256, byte_length, journal_entry_id, generated_at"


def format_invoice_number(invoice_or_id: Any, issue_date: Optional[str] = None) -> str:
    if isinstance(invoice_or_id, dict):
        invoice_id = invoice_or_id.get("id")
        date_text = invoice_or_id.get("issue_date")
    else:
        invoice_id = invoice_or_id
        date_text = issue_date
    year = str(date_text)[:4] if date_text and str(date_text)[:4].isdigit() else str(current_year())
    return f"INV-{year}-{str(int(invoice_id) or 0).zfill(4)}"


def line_extension(item: Optional[dict]) -> float:
    item = item or {}
    return money(float(item.get("quantity") or 0) * float(item.get("unit_price") or 0))


def item_is_taxable(item: Optional[dict]) -> bool:
    if item is None:
        return True
    if item.get("taxable") is False or item.get("taxable") == 0 or item.get("taxable") == "0":
        return False
    return True


def add_days_iso(iso: str, days: int) -> str:
    try:
        year, month, day = [int(part) for part in str(iso or "").split("-")]
        value = date(year, month or 1, day or 1) + timedelta(days=int(days or 0))
        return value.isoformat()
    except (TypeError, ValueError):
        return str(iso or today())


def due_date_from_terms(issue_date: str, terms: str) -> str:
    issue = str(issue_date or today())[:10]
    text = str(terms or "").lower()
    if any(token in text for token in ("due on receipt", "due upon receipt", "upon receipt")) or " cod" in f" {text}":
        return issue
    import re

    net = re.search(r"net\s*(\d+)", text)
    if net:
        return add_days_iso(issue, int(net.group(1)))
    return add_days_iso(issue, 30)


def resolve_due_date(issue_date: str, due_date: Any, terms: str) -> str:
    explicit = str(due_date or "").strip()
    if explicit:
        return explicit[:10]
    return due_date_from_terms(issue_date, terms)


def summarize_invoice(invoice: dict) -> dict:
    return {
        **invoice,
        "taxable": int(invoice.get("taxable") or 0) == 1,
        "discount_amount": money(invoice.get("discount_amount") or 0),
        "taxable_subtotal": money(invoice.get("taxable_subtotal") or 0),
        "nontaxable_subtotal": money(invoice.get("nontaxable_subtotal") or 0),
        "po_number": invoice.get("po_number") or "",
        "payment_terms": invoice.get("payment_terms") or "",
        "exemption_note": invoice.get("exemption_note") or "",
        "late_fee_terms": invoice.get("late_fee_terms") or "",
        "service_date": invoice.get("service_date") or "",
        "invoice_number": format_invoice_number(invoice),
    }


def issued_invoice_document(conn: sqlite3.Connection, invoice_id: int) -> Optional[dict]:
    return query_one(
        conn,
        f"""SELECT {INVOICE_DOC_PUBLIC} FROM invoice_documents
           WHERE invoice_id = ? AND kind = 'issued'
           ORDER BY id ASC LIMIT 1""",
        (int(invoice_id),),
    )


def latest_invoice_document(conn: sqlite3.Connection, invoice_id: int, kind: Optional[str] = None) -> Optional[dict]:
    params: list[Any] = [int(invoice_id)]
    sql = f"SELECT {INVOICE_DOC_PUBLIC} FROM invoice_documents WHERE invoice_id = ?"
    if kind:
        sql += " AND kind = ?"
        params.append(str(kind))
    sql += " ORDER BY id DESC LIMIT 1"
    return query_one(conn, sql, params)


def get_invoice(conn: sqlite3.Connection, invoice_id: int) -> Optional[dict]:
    invoice = query_one(conn, "SELECT * FROM invoices WHERE id = ? AND deleted_at IS NULL", (int(invoice_id),))
    if not invoice:
        return None
    invoice["items"] = [
        {
            **item,
            "taxable": int(item.get("taxable") or 0) != 0,
            "line_total": line_extension(item),
        }
        for item in query_all(conn, "SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY id", (int(invoice_id),))
    ]
    invoice.update(summarize_invoice(invoice))
    if invoice.get("customer_id"):
        invoice["customer"] = get_customer(conn, invoice["customer_id"])
    invoice["issued_pdf"] = issued_invoice_document(conn, invoice["id"])
    invoice["latest_pdf"] = invoice["issued_pdf"] or latest_invoice_document(conn, invoice["id"])
    if invoice.get("deal_id"):
        invoice["deal"] = query_one(
            conn,
            "SELECT id, name, stage, accounting_status FROM deals WHERE id = ?",
            (int(invoice["deal_id"]),),
        )
    else:
        invoice["deal"] = None
    return invoice


def list_invoices(conn: sqlite3.Connection, status: str = "", search: str = "") -> list[dict]:
    params: list[Any] = []
    sql = "SELECT * FROM invoices WHERE deleted_at IS NULL"
    if status:
        sql += " AND status = ?"
        params.append(str(status))
    if search:
        raw = str(search).strip()
        import re

        match = re.match(r"^inv-\d{4}-(\d+)$", raw, re.I)
        if match:
            sql += " AND id = ?"
            params.append(int(match.group(1)))
        else:
            like = f"%{raw.lower()}%"
            sql += " AND (lower(customer_name) LIKE ? OR lower(notes) LIKE ? OR lower(po_number) LIKE ?)"
            params.extend([like, like, like])
    sql += " ORDER BY issue_date DESC, id DESC"
    return [summarize_invoice(row) for row in query_all(conn, sql, params)]


def replace_invoice_items(conn: sqlite3.Connection, invoice_id: int, items: list) -> None:
    conn.execute("DELETE FROM invoice_items WHERE invoice_id = ?", (int(invoice_id),))
    for item in items or []:
        conn.execute(
            """INSERT INTO invoice_items (invoice_id, description, quantity, unit_price, product_id, taxable)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (
                int(invoice_id),
                str(item.get("description") or "").strip(),
                float(item.get("quantity") or 0),
                float(item.get("unit_price") or 0),
                int(item["product_id"]) if item.get("product_id") else None,
                1 if item_is_taxable(item) else 0,
            ),
        )


def compute_invoice_totals(items: list, taxable: bool, rate: Any, discount_amount: Any) -> dict:
    rows = items or []
    subtotal = money(sum(line_extension(item) for item in rows))
    discount = money(discount_amount)
    if discount < 0:
        raise ValueError("Discount cannot be negative")
    if discount > subtotal:
        raise ValueError("Discount cannot exceed the subtotal")
    net = money(subtotal - discount)
    taxable_gross = (
        money(sum(line_extension(item) for item in rows if item_is_taxable(item))) if taxable else 0
    )
    share = taxable_gross / subtotal if subtotal > 0 else 0
    taxable_subtotal = money(taxable_gross - discount * share)
    nontaxable_subtotal = money(net - taxable_subtotal)
    sales_tax_rate = 0
    if taxable:
        sales_tax_rate = round(float(rate or 0) * 10000) / 10000
        if sales_tax_rate < 0 or sales_tax_rate > SALES_TAX_COMBINED_MAX + 0.0000001:
            raise ValueError(f"Sales tax rate must be between 0 and {SALES_TAX_COMBINED_MAX}")
    sales_tax_amount = money(taxable_subtotal * sales_tax_rate) if taxable else 0
    return {
        "subtotal": subtotal,
        "discount_amount": discount,
        "taxable_subtotal": taxable_subtotal,
        "nontaxable_subtotal": nontaxable_subtotal,
        "sales_tax_rate": sales_tax_rate,
        "sales_tax_amount": sales_tax_amount,
        "total": money(net + sales_tax_amount),
    }


def post_invoice_journal(conn: sqlite3.Connection, invoice: dict) -> dict:
    revenue = invoice.get("revenue_account_id") or (account_by_code(conn, "4000") or {}).get("id")
    ar = (account_by_code(conn, "1100") or {}).get("id")
    tax_payable = (account_by_code(conn, "2100") or {}).get("id")
    if not revenue or not ar:
        raise ValueError("Required AR/Revenue accounts missing")
    label = invoice.get("invoice_number") or format_invoice_number(invoice)
    net_revenue = money(float(invoice.get("subtotal") or 0) - float(invoice.get("discount_amount") or 0))
    lines = [{"account_id": ar, "description": label, "debit": invoice["total"], "credit": 0}]
    items = invoice.get("items") or []
    gross = money(sum(line_extension(item) for item in items))
    buckets: dict[int, float] = {}
    if gross > 0 and items:
        for item in items:
            amount = line_extension(item)
            if not amount:
                continue
            account_id = revenue
            if item.get("product_id"):
                product = query_one(
                    conn,
                    "SELECT income_account_id FROM products WHERE id = ? AND deleted_at IS NULL",
                    (int(item["product_id"]),),
                )
                if product and product.get("income_account_id"):
                    account_id = product["income_account_id"]
            buckets[account_id] = money((buckets.get(account_id) or 0) + net_revenue * (amount / gross))
    if not buckets:
        buckets[revenue] = net_revenue
    entries = list(buckets.items())
    allocated = 0
    for index, (account_id, amount) in enumerate(entries):
        credit = money(net_revenue - allocated) if index == len(entries) - 1 else money(amount)
        allocated = money(allocated + credit)
        if not credit:
            continue
        lines.append({"account_id": account_id, "description": f"{label} revenue", "debit": 0, "credit": credit})
    if float(invoice.get("sales_tax_amount") or 0) > 0:
        if not tax_payable:
            raise ValueError("Sales Tax Payable account missing")
        lines.append(
            {
                "account_id": tax_payable,
                "description": f"{label} Texas sales and use tax",
                "debit": 0,
                "credit": invoice["sales_tax_amount"],
            }
        )
    return create_journal_entry(
        conn,
        {
            "entry_date": invoice["issue_date"],
            "memo": f"{label} {invoice['customer_name']}",
            "source_type": "invoice",
            "source_id": invoice["id"],
            "lines": lines,
        },
    )


def post_invoice_payment(conn: sqlite3.Connection, invoice: dict) -> dict:
    ar = (account_by_code(conn, "1100") or {}).get("id")
    cash = (account_by_code(conn, "1000") or {}).get("id")
    if not ar or not cash:
        raise ValueError("Required Cash/AR accounts missing")
    label = invoice.get("invoice_number") or format_invoice_number(invoice)
    return create_journal_entry(
        conn,
        {
            "entry_date": today(),
            "memo": f"Payment {label}",
            "source_type": "invoice_payment",
            "source_id": invoice["id"],
            "lines": [
                {"account_id": cash, "description": f"Payment {label}", "debit": invoice["total"], "credit": 0},
                {"account_id": ar, "description": f"Payment {label}", "debit": 0, "credit": invoice["total"]},
            ],
        },
    )


def post_deferred_invoice(conn: sqlite3.Connection, invoice: dict) -> dict:
    deferred = account_by_code(conn, "2300")
    ar = account_by_code(conn, "1100")
    tax = account_by_code(conn, "2100")
    if not deferred or not ar:
        raise ValueError("Deferred revenue or accounts receivable is missing")
    tax_amount = money(invoice.get("sales_tax_amount") or 0)
    deferred_amount = money(float(invoice.get("total") or 0) - tax_amount)
    label = f"Retainer invoice {invoice['id']}"
    lines = [{"account_id": ar["id"], "description": label, "debit": money(invoice["total"]), "credit": 0}]
    if deferred_amount > 0:
        lines.append({"account_id": deferred["id"], "description": label, "debit": 0, "credit": deferred_amount})
    if tax_amount > 0:
        if not tax:
            raise ValueError("Sales tax payable account is missing")
        lines.append({"account_id": tax["id"], "description": label, "debit": 0, "credit": tax_amount})
    return create_journal_entry(
        conn,
        {
            "entry_date": invoice.get("issue_date") or today(),
            "memo": invoice.get("notes") or label,
            "source_type": "invoice_deferred",
            "source_id": invoice["id"],
            "lines": lines,
        },
    )


def post_issued_invoice(conn: sqlite3.Connection, invoice: dict, status: str) -> dict:
    if not invoice or invoice.get("journal_entry_id"):
        return get_invoice(conn, invoice.get("id") if invoice else 0)
    if status not in ("sent", "paid"):
        return invoice
    if int(invoice.get("suppress_journal") or 0) == 1:
        return invoice
    if int(invoice.get("defer_on_post") or 0) == 1:
        entry = post_deferred_invoice(conn, invoice)
        conn.execute("UPDATE invoices SET journal_entry_id=? WHERE id=?", (entry["id"], invoice["id"]))
        conn.commit()
        return get_invoice(conn, invoice["id"])
    entry = post_invoice_journal(conn, invoice)
    conn.execute("UPDATE invoices SET journal_entry_id=? WHERE id=?", (entry["id"], invoice["id"]))
    conn.commit()
    return get_invoice(conn, invoice["id"])


def invoice_content_same(existing: dict, payload: dict) -> bool:
    if not payload or payload.get("items") is None:
        return True
    customer_id = (
        int(payload.get("customer_id") or 0) or None
        if payload.get("customer_id") is not None
        else existing.get("customer_id")
    )
    if int(customer_id or 0) != int(existing.get("customer_id") or 0):
        return False
    if payload.get("issue_date") and payload.get("issue_date") != existing.get("issue_date"):
        return False
    if "due_date" in payload and (payload.get("due_date") or None) != (existing.get("due_date") or None):
        return False
    if payload.get("notes") is not None and str(payload.get("notes") or "").strip() != str(existing.get("notes") or "").strip():
        return False
    if payload.get("po_number") is not None and str(payload.get("po_number") or "").strip() != str(existing.get("po_number") or "").strip():
        return False
    if payload.get("payment_terms") is not None and str(payload.get("payment_terms") or "").strip() != str(
        existing.get("payment_terms") or ""
    ).strip():
        return False
    if payload.get("taxable") is not None and bool(payload.get("taxable")) != bool(existing.get("taxable")):
        return False
    nxt = payload.get("items") or []
    prev = existing.get("items") or []
    if len(nxt) != len(prev):
        return False
    for item, was in zip(nxt, prev):
        if not (
            str(item.get("description") or "").strip() == str(was.get("description") or "").strip()
            and money(item.get("quantity")) == money(was.get("quantity"))
            and money(item.get("unit_price")) == money(was.get("unit_price"))
        ):
            return False
    return True


def create_invoice(conn: sqlite3.Connection, payload: dict) -> dict:
    status = str(payload.get("status") or "draft").lower()
    if status not in INVOICE_STATUSES:
        raise ValueError(f"Invalid status: {status}")
    customer_name = str(payload.get("customer_name") or "").strip()
    customer_id = int(payload["customer_id"]) if payload.get("customer_id") else None
    customer = None
    if customer_id:
        customer = get_customer(conn, customer_id)
        if not customer:
            raise ValueError("Customer not found")
        customer_name = customer["name"]
    if not customer_name:
        raise ValueError("Customer is required")
    profile = get_entity_profile(conn)
    items = payload.get("items") or []
    taxable = False if customer and customer.get("tax_exempt") else bool(payload.get("taxable"))
    if customer and customer.get("tax_exempt"):
        items = [{**item, "taxable": False} for item in items]
    rate = (
        float(payload["sales_tax_rate"] if payload.get("sales_tax_rate") is not None else profile.get("default_sales_tax_rate") or 0)
        if taxable
        else 0
    )
    totals = compute_invoice_totals(items, taxable, rate, payload.get("discount_amount"))
    revenue = account_by_code(conn, "4000")
    payment_terms = (
        str(
            payload.get("payment_terms")
            or (customer or {}).get("payment_terms")
            or profile.get("payment_terms")
            or "Net 30"
        ).strip()
        or "Net 30"
    )
    issue_date = payload.get("issue_date") or today()
    due_date = resolve_due_date(issue_date, payload.get("due_date"), payment_terms)
    conn.execute(
        """INSERT INTO invoices
          (customer_id, customer_name, status, issue_date, due_date, service_date, notes, taxable, sales_tax_rate,
           sales_tax_amount, subtotal, discount_amount, taxable_subtotal, nontaxable_subtotal, total,
           revenue_account_id, po_number, payment_terms, exemption_note, late_fee_terms, deal_id, quote_id,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            customer_id,
            customer_name,
            status,
            issue_date,
            due_date,
            str(payload.get("service_date") or "").strip(),
            str(payload.get("notes") or "").strip(),
            1 if taxable else 0,
            totals["sales_tax_rate"],
            totals["sales_tax_amount"],
            totals["subtotal"],
            totals["discount_amount"],
            totals["taxable_subtotal"],
            totals["nontaxable_subtotal"],
            totals["total"],
            (revenue or {}).get("id"),
            str(payload.get("po_number") or "").strip(),
            payment_terms,
            str(payload.get("exemption_note") or "").strip(),
            str(payload.get("late_fee_terms") or "").strip(),
            int(payload["deal_id"]) if payload.get("deal_id") else None,
            int(payload["quote_id"]) if payload.get("quote_id") else None,
        ),
    )
    invoice_id = last_id(conn)
    replace_invoice_items(conn, invoice_id, items)
    invoice = get_invoice(conn, invoice_id)
    if status in ("sent", "paid"):
        post_issued_invoice(conn, invoice, status)
    if status == "paid":
        invoice = get_invoice(conn, invoice_id)
        if not invoice.get("payment_journal_entry_id") and not int(invoice.get("suppress_journal") or 0):
            pay = post_invoice_payment(conn, invoice)
            conn.execute("UPDATE invoices SET payment_journal_entry_id=? WHERE id=?", (pay["id"], invoice_id))
    audit(conn, "invoice", invoice_id, "created", status)
    saved = get_invoice(conn, invoice_id)
    from .crm import on_invoice_saved

    on_invoice_saved(conn, saved, None)
    conn.commit()
    return get_invoice(conn, invoice_id)


def update_invoice(conn: sqlite3.Connection, invoice_id: int, payload: dict) -> dict:
    existing = get_invoice(conn, invoice_id)
    if not existing:
        raise ValueError("Invoice not found")
    next_status = str(payload.get("status") or existing["status"]).lower()
    if existing.get("journal_entry_id"):
        if (
            existing["status"] == "sent"
            and next_status == "paid"
            and not existing.get("payment_journal_entry_id")
            and invoice_content_same(existing, payload)
        ):
            pay = post_invoice_payment(conn, existing)
            conn.execute(
                "UPDATE invoices SET status='paid', payment_journal_entry_id=?, updated_at=datetime('now') WHERE id=?",
                (pay["id"], int(invoice_id)),
            )
            audit(conn, "invoice", invoice_id, "updated", "paid")
            saved = get_invoice(conn, invoice_id)
            from .crm import on_invoice_saved

            on_invoice_saved(conn, saved, existing["status"])
            conn.commit()
            return get_invoice(conn, invoice_id)
        raise ValueError(
            "Posted invoices cannot be edited. A sent invoice can be marked paid without changing its lines."
        )
    status = next_status
    if status not in INVOICE_STATUSES:
        raise ValueError(f"Invalid status: {status}")
    customer_name = str(
        payload["customer_name"] if payload.get("customer_name") is not None else existing["customer_name"]
    ).strip()
    customer_id = (
        int(payload.get("customer_id") or 0) or None
        if payload.get("customer_id") is not None
        else existing.get("customer_id")
    )
    customer = None
    if customer_id:
        customer = get_customer(conn, customer_id)
        if not customer:
            raise ValueError("Customer not found")
        customer_name = customer["name"]
    profile = get_entity_profile(conn)
    items = payload.get("items") or existing.get("items") or []
    if customer and customer.get("tax_exempt"):
        taxable = False
    elif payload.get("taxable") is not None:
        taxable = bool(payload.get("taxable"))
    else:
        taxable = bool(existing.get("taxable"))
    if customer and customer.get("tax_exempt"):
        items = [{**item, "taxable": False} for item in items]
    rate = (
        float(
            payload["sales_tax_rate"]
            if payload.get("sales_tax_rate") is not None
            else existing.get("sales_tax_rate") or profile.get("default_sales_tax_rate") or 0
        )
        if taxable
        else 0
    )
    totals = compute_invoice_totals(
        items,
        taxable,
        rate,
        payload["discount_amount"] if payload.get("discount_amount") is not None else existing.get("discount_amount"),
    )
    payment_terms = (
        str(
            payload["payment_terms"]
            if payload.get("payment_terms") is not None
            else existing.get("payment_terms")
            or (customer or {}).get("payment_terms")
            or profile.get("payment_terms")
            or "Net 30"
        ).strip()
        or "Net 30"
    )
    issue_date = payload.get("issue_date") or existing["issue_date"]
    due_date = resolve_due_date(
        issue_date,
        payload["due_date"] if payload.get("due_date") is not None else existing.get("due_date"),
        payment_terms,
    )
    conn.execute(
        """UPDATE invoices SET customer_id=?, customer_name=?, status=?, issue_date=?, due_date=?, service_date=?, notes=?,
          taxable=?, sales_tax_rate=?, sales_tax_amount=?, subtotal=?, discount_amount=?, taxable_subtotal=?,
          nontaxable_subtotal=?, total=?, po_number=?, payment_terms=?, exemption_note=?, late_fee_terms=?,
          updated_at=datetime('now')
         WHERE id=?""",
        (
            customer_id,
            customer_name,
            status,
            issue_date,
            due_date,
            str(
                payload["service_date"] if payload.get("service_date") is not None else existing.get("service_date") or ""
            ).strip(),
            str(payload["notes"] if payload.get("notes") is not None else existing.get("notes") or "").strip(),
            1 if taxable else 0,
            totals["sales_tax_rate"],
            totals["sales_tax_amount"],
            totals["subtotal"],
            totals["discount_amount"],
            totals["taxable_subtotal"],
            totals["nontaxable_subtotal"],
            totals["total"],
            str(payload["po_number"] if payload.get("po_number") is not None else existing.get("po_number") or "").strip(),
            payment_terms,
            str(
                payload["exemption_note"] if payload.get("exemption_note") is not None else existing.get("exemption_note") or ""
            ).strip(),
            str(
                payload["late_fee_terms"] if payload.get("late_fee_terms") is not None else existing.get("late_fee_terms") or ""
            ).strip(),
            int(invoice_id),
        ),
    )
    replace_invoice_items(conn, invoice_id, items)
    invoice = get_invoice(conn, invoice_id)
    if status in ("sent", "paid") and not invoice.get("journal_entry_id"):
        post_issued_invoice(conn, invoice, status)
    if status == "paid":
        invoice = get_invoice(conn, invoice_id)
        if not invoice.get("payment_journal_entry_id") and not int(invoice.get("suppress_journal") or 0):
            pay = post_invoice_payment(conn, invoice)
            conn.execute("UPDATE invoices SET payment_journal_entry_id=? WHERE id=?", (pay["id"], invoice_id))
    audit(conn, "invoice", invoice_id, "updated", status)
    saved = get_invoice(conn, invoice_id)
    from .crm import on_invoice_saved

    on_invoice_saved(conn, saved, existing["status"])
    conn.commit()
    return get_invoice(conn, invoice_id)


def delete_invoice(conn: sqlite3.Connection, invoice_id: int) -> dict:
    conn.execute(
        "UPDATE invoices SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?",
        (int(invoice_id),),
    )
    audit(conn, "invoice", invoice_id, "deleted")
    conn.commit()
    return {"ok": True}


_ = json
