"""Vendor records. No journal by themselves."""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

from .db import audit, current_year, last_id, money, query_all, query_one

FORM_1099_NEC_THRESHOLD = 600


def _map_vendor(row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    return {
        **row,
        "tin_on_file": int(row.get("tin_on_file") or 0) == 1,
        "is_1099": int(row.get("is_1099") or 0) == 1,
    }


def list_vendors(conn: sqlite3.Connection, search: str = "") -> list[dict]:
    params: list[Any] = []
    sql = "SELECT * FROM vendors WHERE deleted_at IS NULL"
    if search:
        like = f"%{str(search).lower()}%"
        sql += " AND (lower(name) LIKE ? OR lower(contact) LIKE ?)"
        params.extend([like, like])
    sql += " ORDER BY name COLLATE NOCASE"
    return [_map_vendor(row) for row in query_all(conn, sql, params)]


def get_vendor(conn: sqlite3.Connection, vendor_id: int) -> Optional[dict]:
    return _map_vendor(
        query_one(conn, "SELECT * FROM vendors WHERE id = ? AND deleted_at IS NULL", (int(vendor_id),))
    )


def create_vendor(conn: sqlite3.Connection, payload: dict) -> dict:
    conn.execute(
        """INSERT INTO vendors (name, contact, email, address, tin_on_file, is_1099, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            str(payload.get("name") or "").strip(),
            str(payload.get("contact") or "").strip(),
            str(payload.get("email") or "").strip(),
            str(payload.get("address") or "").strip(),
            1 if payload.get("tin_on_file") else 0,
            0 if payload.get("is_1099") is False else 1,
            str(payload.get("notes") or "").strip(),
        ),
    )
    vendor_id = last_id(conn)
    audit(conn, "vendor", vendor_id, "created")
    conn.commit()
    return get_vendor(conn, vendor_id)


def update_vendor(conn: sqlite3.Connection, vendor_id: int, payload: dict) -> dict:
    existing = get_vendor(conn, vendor_id)
    if not existing:
        raise ValueError("Vendor not found")
    conn.execute(
        """UPDATE vendors SET name=?, contact=?, email=?, address=?, tin_on_file=?, is_1099=?, notes=?,
           updated_at=datetime('now') WHERE id=?""",
        (
            str(payload["name"] if payload.get("name") is not None else existing["name"]).strip(),
            str(payload["contact"] if payload.get("contact") is not None else existing["contact"]).strip(),
            str(payload["email"] if payload.get("email") is not None else existing["email"]).strip(),
            str(payload["address"] if payload.get("address") is not None else existing["address"]).strip(),
            1 if payload.get("tin_on_file") else 0,
            0 if payload.get("is_1099") is False else 1,
            str(payload["notes"] if payload.get("notes") is not None else existing["notes"]).strip(),
            int(vendor_id),
        ),
    )
    audit(conn, "vendor", vendor_id, "updated")
    conn.commit()
    return get_vendor(conn, vendor_id)


def delete_vendor(conn: sqlite3.Connection, vendor_id: int) -> dict:
    conn.execute(
        "UPDATE vendors SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?",
        (int(vendor_id),),
    )
    audit(conn, "vendor", vendor_id, "deleted")
    conn.commit()
    return {"ok": True}


def vendor_pay_totals(conn: sqlite3.Connection, year: Any = None) -> list[dict]:
    y = int(year or current_year())
    rows = query_all(
        conn,
        """SELECT v.id, v.name, v.is_1099, v.tin_on_file,
                  COALESCE(SUM(e.amount),0) AS paid
           FROM vendors v
           LEFT JOIN expenses e ON e.vendor_id = v.id AND e.deleted_at IS NULL
             AND substr(e.date,1,4) = ?
           WHERE v.deleted_at IS NULL
           GROUP BY v.id
           ORDER BY paid DESC, v.name COLLATE NOCASE""",
        (str(y),),
    )
    return [
        {
            **row,
            "is_1099": int(row.get("is_1099") or 0) == 1,
            "tin_on_file": int(row.get("tin_on_file") or 0) == 1,
            "paid": money(row.get("paid")),
            "over1099Threshold": int(row.get("is_1099") or 0) == 1
            and money(row.get("paid")) >= FORM_1099_NEC_THRESHOLD,
        }
        for row in rows
    ]
