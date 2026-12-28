"""Contract records and reminder windows."""

from __future__ import annotations

import io
import re
import sqlite3
from datetime import datetime
from typing import Any, Optional

from .customers import get_customer
from .db import audit, last_id, money, query_all, query_one, today

CONTRACT_TYPES = {"msa", "sow", "retainer", "nda", "amendment"}
CONTRACT_STATUSES = {"draft", "sent", "negotiating", "signed", "active", "expired", "terminated"}
TRANSITIONS = {
    "draft": ["sent", "negotiating", "signed"],
    "sent": ["negotiating", "signed", "draft"],
    "negotiating": ["sent", "signed"],
    "signed": ["active", "terminated"],
    "active": ["expired", "terminated"],
    "expired": ["active"],
    "terminated": [],
}
REMINDER_WINDOWS = [90, 60, 30]
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _map(row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    return {
        **row,
        "value": money(row.get("value")),
        "auto_renew": int(row.get("auto_renew") or 0) == 1,
        "notice_period_days": int(row.get("notice_period_days") or 0),
    }


def _date_or_empty(value: Any) -> Optional[str]:
    text = str(value or "").strip()
    if not text:
        return None
    if not DATE_RE.match(text):
        raise ValueError("Dates must use YYYY-MM-DD")
    return text


def list_contracts(
    conn: sqlite3.Connection,
    customer_id: Any = "",
    deal_id: Any = "",
    include_deleted: bool = False,
) -> list[dict]:
    params: list[Any] = []
    sql = """SELECT c.*, cu.name AS customer_name
      FROM contracts c
      JOIN customers cu ON cu.id = c.customer_id
      WHERE 1 = 1"""
    if not include_deleted:
        sql += " AND c.deleted_at IS NULL"
    if customer_id:
        sql += " AND c.customer_id = ?"
        params.append(int(customer_id))
    if deal_id:
        sql += " AND c.deal_id = ?"
        params.append(int(deal_id))
    sql += " ORDER BY CASE c.status WHEN 'active' THEN 0 WHEN 'signed' THEN 1 ELSE 2 END, c.renewal_date, c.id DESC"
    return [_map(row) for row in query_all(conn, sql, params)]


def get_contract(conn: sqlite3.Connection, contract_id: int) -> Optional[dict]:
    return _map(
        query_one(
            conn,
            """SELECT c.*, cu.name AS customer_name
               FROM contracts c
               JOIN customers cu ON cu.id = c.customer_id
               WHERE c.id = ? AND c.deleted_at IS NULL""",
            (int(contract_id),),
        )
    )


def _days_until(date_text: Any) -> Optional[int]:
    if not date_text:
        return None
    target = datetime.strptime(str(date_text)[:10], "%Y-%m-%d").date()
    start = datetime.strptime(today(), "%Y-%m-%d").date()
    return (target - start).days


def sync_reminders(conn: sqlite3.Connection) -> None:
    for contract in list_contracts(conn):
        if contract["status"] not in ("signed", "active"):
            continue
        remaining = _days_until(contract.get("renewal_date") or contract.get("end_date"))
        if remaining is None or remaining < 0:
            continue
        for window_days in REMINDER_WINDOWS:
            if remaining > window_days:
                continue
            conn.execute(
                "INSERT OR IGNORE INTO contract_reminders (contract_id, window_days, fired_on) VALUES (?, ?, ?)",
                (contract["id"], window_days, today()),
            )
    conn.commit()


def create_contract(conn: sqlite3.Connection, payload: dict) -> dict:
    customer = get_customer(conn, int(payload.get("customer_id") or 0))
    if not customer:
        raise ValueError("Customer not found")
    kind = str(payload.get("type") or "msa").lower()
    if kind not in CONTRACT_TYPES:
        raise ValueError("Contract type must be MSA, SOW, retainer, NDA, or amendment")
    status = str(payload.get("status") or "draft").lower()
    if status not in CONTRACT_STATUSES:
        raise ValueError("Invalid contract status")
    conn.execute(
        """INSERT INTO contracts
            (customer_id, deal_id, type, status, effective_date, end_date, renewal_date, notice_period_days,
             auto_renew, value, payment_terms, document_path, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            customer["id"],
            int(payload["deal_id"]) if payload.get("deal_id") else None,
            kind,
            status,
            _date_or_empty(payload.get("effective_date")),
            _date_or_empty(payload.get("end_date")),
            _date_or_empty(payload.get("renewal_date")),
            max(0, int(payload.get("notice_period_days") or 30)),
            1 if payload.get("auto_renew") else 0,
            money(payload.get("value") or 0),
            str(payload.get("payment_terms") or "").strip(),
            str(payload.get("document_path") or "").strip(),
            str(payload.get("notes") or "").strip(),
        ),
    )
    contract_id = last_id(conn)
    audit(conn, "contract", contract_id, "created", kind)
    conn.commit()
    sync_reminders(conn)
    return get_contract(conn, contract_id)


def update_contract(conn: sqlite3.Connection, contract_id: int, payload: dict) -> dict:
    existing = get_contract(conn, contract_id)
    if not existing:
        raise ValueError("Contract not found")
    kind = str(payload.get("type") or existing["type"]).lower()
    if kind not in CONTRACT_TYPES:
        raise ValueError("Contract type must be MSA, SOW, retainer, NDA, or amendment")
    conn.execute(
        """UPDATE contracts SET type=?, effective_date=?, end_date=?, renewal_date=?, notice_period_days=?,
             auto_renew=?, value=?, payment_terms=?, document_path=?, notes=?, updated_at=datetime('now')
           WHERE id=?""",
        (
            kind,
            _date_or_empty(payload["effective_date"]) if "effective_date" in payload else existing.get("effective_date"),
            _date_or_empty(payload["end_date"]) if "end_date" in payload else existing.get("end_date"),
            _date_or_empty(payload["renewal_date"]) if "renewal_date" in payload else existing.get("renewal_date"),
            max(0, int(payload["notice_period_days"] or 0))
            if payload.get("notice_period_days") is not None
            else existing["notice_period_days"],
            (1 if payload.get("auto_renew") else 0) if payload.get("auto_renew") is not None else (1 if existing.get("auto_renew") else 0),
            money(payload["value"]) if payload.get("value") is not None else existing["value"],
            str(payload["payment_terms"]).strip() if payload.get("payment_terms") is not None else existing.get("payment_terms") or "",
            str(payload["document_path"]).strip() if payload.get("document_path") is not None else existing.get("document_path") or "",
            str(payload["notes"]).strip() if payload.get("notes") is not None else existing.get("notes") or "",
            existing["id"],
        ),
    )
    audit(conn, "contract", existing["id"], "updated", kind)
    conn.commit()
    sync_reminders(conn)
    return get_contract(conn, existing["id"])


def set_contract_status(conn: sqlite3.Connection, contract_id: int, status: str) -> dict:
    existing = get_contract(conn, contract_id)
    if not existing:
        raise ValueError("Contract not found")
    next_status = str(status or "").lower()
    if next_status not in CONTRACT_STATUSES:
        raise ValueError("Invalid contract status")
    allowed = TRANSITIONS.get(existing["status"], [])
    if next_status != existing["status"] and next_status not in allowed:
        raise ValueError(f"A {existing['status']} contract cannot move to {next_status}")
    conn.execute(
        "UPDATE contracts SET status=?, updated_at=datetime('now') WHERE id=?",
        (next_status, existing["id"]),
    )
    audit(conn, "contract", existing["id"], "status", f"{existing['status']}->{next_status}")
    conn.commit()
    sync_reminders(conn)
    return get_contract(conn, existing["id"])


def delete_contract(conn: sqlite3.Connection, contract_id: int) -> dict:
    existing = get_contract(conn, contract_id)
    if not existing:
        raise ValueError("Contract not found")
    conn.execute(
        "UPDATE contracts SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?",
        (existing["id"],),
    )
    audit(conn, "contract", existing["id"], "deleted", existing["type"])
    conn.commit()
    return {"ok": True}


def list_reminders(conn: sqlite3.Connection) -> list[dict]:
    sync_reminders(conn)
    return query_all(
        conn,
        """SELECT r.id, r.contract_id, r.window_days, r.fired_on, c.type, c.status, c.renewal_date, c.end_date,
                  c.customer_id, cu.name AS customer_name
           FROM contract_reminders r
           JOIN contracts c ON c.id = r.contract_id
           JOIN customers cu ON cu.id = c.customer_id
           WHERE r.acknowledged_at IS NULL AND c.deleted_at IS NULL
           ORDER BY r.window_days, c.renewal_date, r.id""",
    )


def dismiss_reminder(conn: sqlite3.Connection, reminder_id: int) -> dict:
    conn.execute("UPDATE contract_reminders SET acknowledged_at=datetime('now') WHERE id=?", (int(reminder_id),))
    conn.commit()
    return {"ok": True}


def summary_pdf(conn: sqlite3.Connection, contract_id: int) -> dict:
    contract = get_contract(conn, contract_id)
    if not contract:
        raise ValueError("Contract not found")
    from reportlab.lib.pagesizes import letter
    from reportlab.pdfgen import canvas

    buffer = io.BytesIO()
    doc = canvas.Canvas(buffer, pagesize=letter, invariant=1)
    doc.setFont("Helvetica-Bold", 18)
    doc.drawString(54, 740, "Versa contract record")
    doc.setFont("Helvetica", 11)
    lines = [
        f"Type: {str(contract['type']).upper()}",
        f"Status: {contract['status']}",
        f"Customer: {contract.get('customer_name') or ''}",
        f"Effective: {contract.get('effective_date') or '—'}",
        f"End: {contract.get('end_date') or '—'}",
        f"Renewal: {contract.get('renewal_date') or '—'}",
        f"Notice: {contract.get('notice_period_days')} days",
        f"Auto renew: {'yes' if contract.get('auto_renew') else 'no'}",
        f"Value: {money(contract.get('value')):.2f}",
        f"Payment terms: {contract.get('payment_terms') or '—'}",
    ]
    if contract.get("notes"):
        lines.append(f"Notes: {contract['notes']}")
    y = 710
    for line in lines:
        doc.drawString(54, y, line[:110])
        y -= 16
    doc.setFont("Helvetica", 9)
    doc.drawString(54, y - 12, "Structured record plus this summary. This is not a redlined agreement.")
    doc.save()
    data = buffer.getvalue()
    import base64
    import hashlib

    return {
        "contract": contract,
        "file_name": f"{contract['type']}-{contract['id']}.pdf",
        "sha256": hashlib.sha256(data).hexdigest(),
        "byte_length": len(data),
        "base64": base64.b64encode(data).decode("ascii"),
    }
