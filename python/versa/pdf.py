"""Invoice PDF generation. Issued PDFs stay frozen as first written."""

from __future__ import annotations

import base64
import hashlib
import io
import json
import sqlite3
from datetime import datetime, timezone
from typing import Any, Optional

from .company import get_company_profile
from .db import audit, last_id, money, query_one
from .invoices import format_invoice_number, get_invoice, issued_invoice_document, latest_invoice_document


def _address_lines(parts: dict) -> list[str]:
    lines = []
    street = ", ".join(part for part in [parts.get("line1"), parts.get("line2")] if part)
    if street:
        lines.append(street)
    city = ", ".join(part for part in [parts.get("city"), parts.get("state"), parts.get("postal")] if part)
    if city:
        lines.append(city)
    return lines


def build_model(invoice: dict, company: dict) -> dict:
    customer = invoice.get("customer") or {}
    contacts = [
        {
            "name": contact.get("name") or "",
            "email": contact.get("email") or "",
            "is_billing": bool(contact.get("is_billing")),
            "is_primary": bool(contact.get("is_primary")),
        }
        for contact in (customer.get("contacts") or [])
    ]
    return {
        "id": invoice["id"],
        "invoiceNumber": invoice.get("invoice_number") or format_invoice_number(invoice),
        "status": invoice.get("status") or "draft",
        "issue_date": invoice.get("issue_date") or "",
        "due_date": invoice.get("due_date") or "",
        "service_date": invoice.get("service_date") or "",
        "po_number": invoice.get("po_number") or "",
        "payment_terms": invoice.get("payment_terms") or company.get("payment_terms") or "Net 30",
        "notes": invoice.get("notes") or "",
        "exemption_note": invoice.get("exemption_note") or "",
        "late_fee_terms": invoice.get("late_fee_terms") or "",
        "taxable": bool(invoice.get("taxable")),
        "sales_tax_rate": float(invoice.get("sales_tax_rate") or 0),
        "sales_tax_amount": float(invoice.get("sales_tax_amount") or 0),
        "subtotal": float(invoice.get("subtotal") or 0),
        "discount_amount": float(invoice.get("discount_amount") or 0),
        "taxable_subtotal": float(invoice.get("taxable_subtotal") or 0),
        "nontaxable_subtotal": float(invoice.get("nontaxable_subtotal") or 0),
        "total": float(invoice.get("total") or 0),
        "journal_entry_id": invoice.get("journal_entry_id"),
        "customer_name": invoice.get("customer_name") or "",
        "items": [
            {
                "description": item.get("description") or "",
                "quantity": float(item.get("quantity") or 0),
                "unit_price": float(item.get("unit_price") or 0),
                "taxable": item.get("taxable") is not False and int(item.get("taxable") or 0) != 0,
                "line_total": float(
                    item["line_total"]
                    if item.get("line_total") is not None
                    else float(item.get("quantity") or 0) * float(item.get("unit_price") or 0)
                ),
            }
            for item in invoice.get("items") or []
        ],
        "customer": {
            "name": customer.get("name") or "",
            "email": customer.get("email") or "",
            "address": customer.get("address") or "",
            "billing_email": customer.get("billing_email") or "",
            "billing_address_line1": customer.get("billing_address_line1") or "",
            "billing_address_line2": customer.get("billing_address_line2") or "",
            "billing_city": customer.get("billing_city") or "",
            "billing_state": customer.get("billing_state") or "",
            "billing_postal_code": customer.get("billing_postal_code") or "",
            "account_number": customer.get("account_number") or "",
            "tax_id": customer.get("tax_id") or "",
            "tax_exempt": bool(customer.get("tax_exempt")),
            "contacts": contacts,
        }
        if customer
        else None,
        "company": {
            "legal_name": company.get("legal_name") or "",
            "dba_name": company.get("dba_name") or "",
            "display_name": company.get("display_name") or company.get("legal_name") or "Versa",
            "phone": company.get("phone") or "",
            "email": company.get("email") or "",
            "website": company.get("website") or "",
            "address_line1": company.get("address_line1") or "",
            "address_line2": company.get("address_line2") or "",
            "city": company.get("city") or "",
            "state": company.get("state") or "",
            "postal_code": company.get("postal_code") or "",
            "ein": company.get("ein") or "",
            "texas_taxpayer_number": company.get("texas_taxpayer_number") or "",
            "payment_terms": company.get("payment_terms") or "Net 30",
            "payment_instructions": company.get("payment_instructions") or "",
            "thank_you_message": company.get("thank_you_message") or "Thank you for your business.",
            "logo_mime": company.get("logo_mime") or "",
            "logo_base64": company.get("logo_base64") or "",
            "has_logo": bool(company.get("has_logo")),
        },
    }


def get_issued_invoice_model(conn: sqlite3.Connection, invoice_id: int) -> Optional[dict]:
    row = query_one(
        conn,
        """SELECT render_json FROM invoice_documents
           WHERE invoice_id = ? AND kind = 'issued'
           ORDER BY id ASC LIMIT 1""",
        (int(invoice_id),),
    )
    if not row or not row.get("render_json"):
        return None
    try:
        return json.loads(row["render_json"])
    except json.JSONDecodeError:
        return None


def record_invoice_pdf(
    conn: sqlite3.Connection,
    invoice_id: int,
    *,
    kind: str,
    file_name: str,
    sha256: str,
    byte_length: int,
    journal_entry_id: Any,
    render_model: Optional[dict],
) -> dict:
    doc_kind = "issued" if kind == "issued" else "preview"
    if doc_kind == "issued":
        existing = issued_invoice_document(conn, invoice_id)
        if existing:
            return existing
    else:
        latest = latest_invoice_document(conn, invoice_id, "preview")
        if latest and latest.get("sha256") == sha256:
            return latest
    render_json = json.dumps(render_model) if doc_kind == "issued" and render_model else ""
    conn.execute(
        """INSERT INTO invoice_documents
            (invoice_id, kind, file_name, sha256, byte_length, journal_entry_id, render_json, generated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))""",
        (
            int(invoice_id),
            doc_kind,
            str(file_name or "invoice.pdf"),
            str(sha256 or ""),
            int(byte_length or 0),
            None if journal_entry_id is None else int(journal_entry_id),
            render_json,
        ),
    )
    audit(
        conn,
        "invoice",
        invoice_id,
        "pdf_issued" if doc_kind == "issued" else "pdf_preview",
        f"{file_name or ''} {sha256 or ''}",
    )
    conn.commit()
    return issued_invoice_document(conn, invoice_id) if doc_kind == "issued" else latest_invoice_document(conn, invoice_id, "preview")


def suggested_pdf_name(model: dict) -> str:
    safe = "".join(ch if ch.isalnum() or ch in "._- " else "-" for ch in str(model.get("customer_name") or "customer")).strip()[:40] or "customer"
    return f"{model.get('invoiceNumber') or ('INV-' + str(model.get('id')))}_{safe}.pdf"


def render_invoice_pdf(model: dict) -> bytes:
    from reportlab.lib.pagesizes import letter
    from reportlab.pdfgen import canvas

    buffer = io.BytesIO()
    doc = canvas.Canvas(buffer, pagesize=letter, invariant=1)
    company = model.get("company") or {}
    customer = model.get("customer") or {}
    y = 750
    doc.setFont("Helvetica-Bold", 16)
    doc.drawString(50, y, str(company.get("display_name") or "Versa"))
    y -= 18
    doc.setFont("Helvetica", 10)
    for line in _address_lines(
        {
            "line1": company.get("address_line1"),
            "line2": company.get("address_line2"),
            "city": company.get("city"),
            "state": company.get("state"),
            "postal": company.get("postal_code"),
        }
    ):
        doc.drawString(50, y, line)
        y -= 12
    if company.get("phone"):
        doc.drawString(50, y, company["phone"])
        y -= 12
    if company.get("email"):
        doc.drawString(50, y, company["email"])
        y -= 12
    doc.setFont("Helvetica-Bold", 14)
    doc.drawRightString(560, 750, "INVOICE")
    doc.setFont("Helvetica", 10)
    doc.drawRightString(560, 732, str(model.get("invoiceNumber") or ""))
    doc.drawRightString(560, 718, f"Status: {model.get('status') or ''}")
    doc.drawRightString(560, 704, f"Issue: {model.get('issue_date') or '—'}")
    doc.drawRightString(560, 690, f"Due: {model.get('due_date') or '—'}")
    y = min(y, 670)
    doc.setFont("Helvetica-Bold", 11)
    doc.drawString(50, y, "Bill to")
    y -= 14
    doc.setFont("Helvetica", 10)
    doc.drawString(50, y, str(model.get("customer_name") or customer.get("name") or "—"))
    y -= 12
    for line in _address_lines(
        {
            "line1": customer.get("billing_address_line1") or customer.get("address"),
            "line2": customer.get("billing_address_line2"),
            "city": customer.get("billing_city"),
            "state": customer.get("billing_state"),
            "postal": customer.get("billing_postal_code"),
        }
    ):
        doc.drawString(50, y, line)
        y -= 12
    if customer.get("account_number"):
        doc.drawString(50, y, f"Account #: {customer['account_number']}")
        y -= 12
    y -= 10
    doc.setFont("Helvetica-Bold", 10)
    doc.drawString(50, y, "Description")
    doc.drawRightString(400, y, "Qty")
    doc.drawRightString(480, y, "Price")
    doc.drawRightString(560, y, "Amount")
    y -= 14
    doc.setFont("Helvetica", 10)
    for item in model.get("items") or []:
        doc.drawString(50, y, str(item.get("description") or "")[:60])
        doc.drawRightString(400, y, f"{float(item.get('quantity') or 0):.2f}")
        doc.drawRightString(480, y, f"${money(item.get('unit_price')):.2f}")
        doc.drawRightString(560, y, f"${money(item.get('line_total')):.2f}")
        y -= 14
        if y < 120:
            doc.showPage()
            y = 750
    y -= 8
    doc.drawRightString(480, y, "Subtotal")
    doc.drawRightString(560, y, f"${money(model.get('subtotal')):.2f}")
    y -= 14
    if float(model.get("discount_amount") or 0):
        doc.drawRightString(480, y, "Discount")
        doc.drawRightString(560, y, f"${money(model.get('discount_amount')):.2f}")
        y -= 14
    if float(model.get("sales_tax_amount") or 0):
        doc.drawRightString(480, y, "Sales tax")
        doc.drawRightString(560, y, f"${money(model.get('sales_tax_amount')):.2f}")
        y -= 14
    doc.setFont("Helvetica-Bold", 11)
    doc.drawRightString(480, y, "Total")
    doc.drawRightString(560, y, f"${money(model.get('total')):.2f}")
    y -= 24
    doc.setFont("Helvetica", 9)
    if model.get("notes"):
        doc.drawString(50, y, f"Notes: {str(model['notes'])[:90]}")
        y -= 12
    doc.drawString(50, y, str(company.get("thank_you_message") or "Thank you for your business."))
    doc.save()
    return buffer.getvalue()


def generate_invoice_pdf(conn: sqlite3.Connection, invoice_id: int) -> dict:
    invoice = get_invoice(conn, invoice_id)
    if not invoice:
        raise ValueError("Invoice not found")
    posted = invoice.get("status") in ("sent", "paid")
    issued = get_issued_invoice_model(conn, invoice_id) if posted else None
    model = issued
    stamp = (issued or {}).get("frozen_at") or ""
    if not model:
        model = json.loads(json.dumps(build_model(invoice, get_company_profile(conn))))
        stamp = datetime.now(timezone.utc).isoformat() if posted else str(invoice.get("updated_at") or "")
        model["frozen_at"] = stamp
    data = render_invoice_pdf(model)
    file_name = suggested_pdf_name(model)
    digest = hashlib.sha256(data).hexdigest()
    if posted:
        existing = issued_invoice_document(conn, invoice["id"])
        if existing and existing.get("sha256") == digest:
            return {
                "invoice_id": invoice["id"],
                "invoice_number": model.get("invoiceNumber"),
                "file_name": existing.get("file_name") or file_name,
                "sha256": existing["sha256"],
                "byte_length": existing.get("byte_length") or len(data),
                "kind": "issued",
                "document": existing,
                "base64": base64.b64encode(data).decode("ascii"),
            }
    document = record_invoice_pdf(
        conn,
        invoice["id"],
        kind="issued" if posted else "preview",
        file_name=file_name,
        sha256=digest,
        byte_length=len(data),
        journal_entry_id=model.get("journal_entry_id"),
        render_model=model if posted else None,
    )
    return {
        "invoice_id": invoice["id"],
        "invoice_number": model.get("invoiceNumber"),
        "file_name": file_name,
        "sha256": digest,
        "byte_length": len(data),
        "kind": "issued" if posted else "preview",
        "document": document,
        "base64": base64.b64encode(data).decode("ascii"),
    }
