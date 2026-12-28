"""Client work: engagements, time, retainers, and draft work invoices."""

from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from typing import Any, Optional

from .accounts import account_by_code
from .customers import get_customer
from .db import audit, last_id, money, query_all, query_one, today
from .expenses import create_expense
from .invoices import create_invoice, get_invoice
from .journal import create_journal_entry

ENGAGEMENT_TYPES = {"retainer", "fixed_fee", "time_materials"}
ENGAGEMENT_STATUSES = {"active", "paused", "closed"}
TASK_STATUSES = {"open", "in_progress", "done"}
CADENCES = {"monthly", "quarterly", "annual", "milestone"}


def _date_or_null(value: Any, label: str) -> Optional[str]:
    if value is None or str(value).strip() == "":
        return None
    text = str(value).strip()
    if len(text) != 10 or text[4] != "-" or text[7] != "-":
        raise ValueError(f"{label} must use YYYY-MM-DD")
    return text


def _require_customer(conn: sqlite3.Connection, customer_id: Any) -> dict:
    customer = get_customer(conn, int(customer_id or 0))
    if not customer:
        raise ValueError("Customer not found")
    return customer


def _ensure_deferred(conn: sqlite3.Connection) -> dict:
    existing = account_by_code(conn, "2300")
    if existing:
        return existing
    conn.execute(
        """INSERT INTO accounts (code, name, account_type, tax_mapping, parent_id, is_active, created_at, updated_at)
           VALUES ('2300', 'Deferred Revenue', 'liability', 'balance_sheet', NULL, 1, datetime('now'), datetime('now'))"""
    )
    conn.commit()
    return account_by_code(conn, "2300")


def _flag(value: Any, fallback: bool) -> int:
    if value is None or value == "":
        return 1 if fallback else 0
    if value is True or value == 1 or value == "1" or value == "true":
        return 1
    if value is False or value == 0 or value == "0" or value == "false":
        return 0
    raise ValueError("Billable status is required")


def map_member(row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    return {
        "id": int(row["id"]),
        "name": row.get("name") or "",
        "role": row.get("role") or "",
        "bill_rate": money(row.get("bill_rate")),
        "cost_rate": money(row.get("cost_rate")),
        "is_active": int(row.get("is_active") or 0) != 0,
    }


def list_members(conn: sqlite3.Connection, active_only: bool = False) -> list[dict]:
    sql = "SELECT * FROM team_members WHERE deleted_at IS NULL"
    if active_only:
        sql += " AND is_active = 1"
    sql += " ORDER BY name, id"
    return [map_member(row) for row in query_all(conn, sql)]


def get_member(conn: sqlite3.Connection, member_id: int) -> Optional[dict]:
    return map_member(query_one(conn, "SELECT * FROM team_members WHERE id = ? AND deleted_at IS NULL", (int(member_id),)))


def _member_fields(payload: dict, existing: Optional[dict]) -> dict:
    name = str(payload.get("name") if payload.get("name") is not None else (existing or {}).get("name") or "").strip()
    if not name:
        raise ValueError("Team member name is required")
    bill_rate = money(payload["bill_rate"] if payload.get("bill_rate") is not None else (existing or {}).get("bill_rate") or 0)
    cost_rate = money(payload["cost_rate"] if payload.get("cost_rate") is not None else (existing or {}).get("cost_rate") or 0)
    if bill_rate < 0 or cost_rate < 0:
        raise ValueError("Rates cannot be negative")
    if payload.get("is_active") is None:
        is_active = (existing or {}).get("is_active", True)
    else:
        is_active = payload.get("is_active") is not False and payload.get("is_active") != 0
    return {
        "name": name,
        "role": str(payload.get("role") if payload.get("role") is not None else (existing or {}).get("role") or "").strip(),
        "bill_rate": bill_rate,
        "cost_rate": cost_rate,
        "is_active": 1 if is_active else 0,
    }


def create_member(conn: sqlite3.Connection, payload: dict) -> dict:
    row = _member_fields(payload or {}, None)
    conn.execute(
        """INSERT INTO team_members (name, role, bill_rate, cost_rate, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (row["name"], row["role"], row["bill_rate"], row["cost_rate"], row["is_active"]),
    )
    member_id = last_id(conn)
    audit(conn, "team_member", member_id, "created", row["name"])
    conn.commit()
    return get_member(conn, member_id)


def update_member(conn: sqlite3.Connection, member_id: int, payload: dict) -> dict:
    existing = get_member(conn, member_id)
    if not existing:
        raise ValueError("Team member not found")
    row = _member_fields(payload or {}, existing)
    conn.execute(
        """UPDATE team_members SET name=?, role=?, bill_rate=?, cost_rate=?, is_active=?, updated_at=datetime('now')
           WHERE id=?""",
        (row["name"], row["role"], row["bill_rate"], row["cost_rate"], row["is_active"], int(member_id)),
    )
    audit(conn, "team_member", member_id, "updated", row["name"])
    conn.commit()
    return get_member(conn, member_id)


def delete_member(conn: sqlite3.Connection, member_id: int) -> dict:
    existing = get_member(conn, member_id)
    if not existing:
        raise ValueError("Team member not found")
    conn.execute(
        "UPDATE team_members SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?",
        (int(member_id),),
    )
    audit(conn, "team_member", member_id, "deleted", existing["name"])
    conn.commit()
    return {"ok": True}


def deferred_balance(conn: sqlite3.Connection, engagement_id: int) -> float:
    receipts = query_one(conn, "SELECT COALESCE(SUM(amount),0) AS amount FROM retainer_receipts WHERE engagement_id = ?", (int(engagement_id),))
    recognized = query_one(
        conn,
        "SELECT COALESCE(SUM(amount),0) AS amount FROM retainer_recognitions WHERE engagement_id = ?",
        (int(engagement_id),),
    )
    deferred_invoices = query_one(
        conn,
        """SELECT COALESCE(SUM(total - sales_tax_amount),0) AS amount
           FROM invoices
           WHERE deleted_at IS NULL AND engagement_id = ?
             AND defer_on_post = 1 AND journal_entry_id IS NOT NULL AND status != 'void'""",
        (int(engagement_id),),
    )
    return money(
        float((receipts or {}).get("amount") or 0)
        + float((deferred_invoices or {}).get("amount") or 0)
        - float((recognized or {}).get("amount") or 0)
    )


def _map_engagement(conn: sqlite3.Connection, row: Optional[dict], with_burn: bool = True) -> Optional[dict]:
    if not row:
        return None
    mapped = {
        "id": int(row["id"]),
        "customer_id": int(row["customer_id"]),
        "customer_name": row.get("customer_name") or "",
        "deal_id": None if row.get("deal_id") is None else int(row["deal_id"]),
        "quote_id": None if row.get("quote_id") is None else int(row["quote_id"]),
        "name": row.get("name") or "",
        "engagement_type": row.get("engagement_type"),
        "status": row.get("status"),
        "start_date": row.get("start_date") or "",
        "end_date": row.get("end_date") or "",
        "budget_hours": money(row.get("budget_hours")),
        "budget_amount": money(row.get("budget_amount")),
        "sow_reference": row.get("sow_reference") or "",
        "bill_rate": money(row.get("bill_rate")),
        "next_action": row.get("next_action") or "",
        "notes": row.get("notes") or "",
        "monthly_amount": money(row.get("monthly_amount")),
        "included_hours": money(row.get("included_hours")),
        "scope_description": row.get("scope_description") or "",
        "billing_cadence": row.get("billing_cadence") or "monthly",
        "renewal_date": row.get("renewal_date") or "",
        "alert_warn_pct": float(row.get("alert_warn_pct") or 75),
        "alert_high_pct": float(row.get("alert_high_pct") or 90),
        "deferred_balance": deferred_balance(conn, int(row["id"])) if with_burn else 0,
    }
    return mapped


def list_engagements(
    conn: sqlite3.Connection,
    search: str = "",
    customer_id: Any = "",
    status: str = "",
    engagement_type: str = "",
) -> list[dict]:
    params: list[Any] = []
    sql = """SELECT e.*, c.name AS customer_name
      FROM engagements e
      JOIN customers c ON c.id = e.customer_id
      WHERE e.deleted_at IS NULL"""
    if customer_id:
        sql += " AND e.customer_id = ?"
        params.append(int(customer_id))
    if status:
        sql += " AND e.status = ?"
        params.append(str(status).lower())
    if engagement_type:
        sql += " AND e.engagement_type = ?"
        params.append(str(engagement_type).lower())
    if search:
        like = f"%{str(search).strip().lower()}%"
        sql += " AND (lower(e.name) LIKE ? OR lower(c.name) LIKE ?)"
        params.extend([like, like])
    sql += " ORDER BY CASE e.status WHEN 'active' THEN 0 WHEN 'paused' THEN 1 ELSE 2 END, c.name, e.name"
    return [_map_engagement(conn, row) for row in query_all(conn, sql, params)]


def get_engagement(conn: sqlite3.Connection, engagement_id: int) -> Optional[dict]:
    row = query_one(
        conn,
        """SELECT e.*, c.name AS customer_name
           FROM engagements e JOIN customers c ON c.id = e.customer_id
           WHERE e.deleted_at IS NULL AND e.id = ?""",
        (int(engagement_id),),
    )
    if not row:
        return None
    engagement = _map_engagement(conn, row)
    engagement["tasks"] = list_tasks(conn, engagement_id=engagement_id)
    engagement["time_entries"] = list_time(conn, engagement_id=engagement_id)[:30]
    engagement["economics"] = economics(conn, engagement_id=engagement_id, year=int(today()[:4]))
    return engagement


def _engagement_fields(conn: sqlite3.Connection, payload: dict, existing: Optional[dict]) -> dict:
    customer_id = int(payload.get("customer_id") if payload.get("customer_id") is not None else (existing or {}).get("customer_id"))
    _require_customer(conn, customer_id)
    name = str(payload.get("name") if payload.get("name") is not None else (existing or {}).get("name") or "").strip()
    if not name:
        raise ValueError("Engagement name is required")
    engagement_type = str(
        payload.get("engagement_type") if payload.get("engagement_type") is not None else (existing or {}).get("engagement_type") or "fixed_fee"
    ).lower()
    if engagement_type not in ENGAGEMENT_TYPES:
        raise ValueError("Type must be retainer, fixed fee, or time and materials")
    status = str(payload.get("status") if payload.get("status") is not None else (existing or {}).get("status") or "active").lower()
    if status not in ENGAGEMENT_STATUSES:
        raise ValueError("Status must be active, paused, or closed")
    cadence = str(
        payload.get("billing_cadence") if payload.get("billing_cadence") is not None else (existing or {}).get("billing_cadence") or "monthly"
    ).lower()
    if cadence not in CADENCES:
        raise ValueError("Billing cadence must be monthly, quarterly, annual, or milestone")

    def hours(key: str) -> float:
        value = money(payload[key] if payload.get(key) is not None else (existing or {}).get(key) or 0)
        if value < 0:
            raise ValueError("Hours and amounts cannot be negative")
        return value

    warn = float(payload["alert_warn_pct"] if payload.get("alert_warn_pct") is not None else (existing or {}).get("alert_warn_pct") or 75)
    high = float(payload["alert_high_pct"] if payload.get("alert_high_pct") is not None else (existing or {}).get("alert_high_pct") or 90)
    if warn < 0 or high > 100 or warn > high:
        raise ValueError("Burn alerts must sit between 0 and 100, with the high alert at or above the warning")
    return {
        "customer_id": customer_id,
        "deal_id": int(payload["deal_id"]) if payload.get("deal_id") else (existing or {}).get("deal_id"),
        "quote_id": int(payload["quote_id"]) if payload.get("quote_id") else (existing or {}).get("quote_id"),
        "name": name,
        "engagement_type": engagement_type,
        "status": status,
        "start_date": _date_or_null(
            payload["start_date"] if "start_date" in payload else (existing or {}).get("start_date"),
            "Start date",
        ),
        "end_date": _date_or_null(
            payload["end_date"] if "end_date" in payload else (existing or {}).get("end_date"),
            "End date",
        ),
        "budget_hours": hours("budget_hours"),
        "budget_amount": hours("budget_amount"),
        "sow_reference": str(payload.get("sow_reference") if payload.get("sow_reference") is not None else (existing or {}).get("sow_reference") or "").strip(),
        "bill_rate": hours("bill_rate"),
        "next_action": str(payload.get("next_action") if payload.get("next_action") is not None else (existing or {}).get("next_action") or "").strip(),
        "notes": str(payload.get("notes") if payload.get("notes") is not None else (existing or {}).get("notes") or "").strip(),
        "monthly_amount": hours("monthly_amount"),
        "included_hours": hours("included_hours"),
        "scope_description": str(
            payload.get("scope_description") if payload.get("scope_description") is not None else (existing or {}).get("scope_description") or ""
        ).strip(),
        "billing_cadence": cadence,
        "renewal_date": _date_or_null(
            payload["renewal_date"] if "renewal_date" in payload else (existing or {}).get("renewal_date"),
            "Renewal date",
        ),
        "alert_warn_pct": round(warn * 10) / 10,
        "alert_high_pct": round(high * 10) / 10,
    }


def create_engagement(conn: sqlite3.Connection, payload: dict) -> dict:
    fields = _engagement_fields(conn, payload or {}, None)
    conn.execute(
        """INSERT INTO engagements
            (customer_id, deal_id, quote_id, name, engagement_type, status, start_date, end_date,
             budget_hours, budget_amount, sow_reference, bill_rate, next_action, notes,
             monthly_amount, included_hours, scope_description, billing_cadence, renewal_date,
             alert_warn_pct, alert_high_pct, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            fields["customer_id"],
            fields["deal_id"],
            fields["quote_id"],
            fields["name"],
            fields["engagement_type"],
            fields["status"],
            fields["start_date"],
            fields["end_date"],
            fields["budget_hours"],
            fields["budget_amount"],
            fields["sow_reference"],
            fields["bill_rate"],
            fields["next_action"],
            fields["notes"],
            fields["monthly_amount"],
            fields["included_hours"],
            fields["scope_description"],
            fields["billing_cadence"],
            fields["renewal_date"],
            fields["alert_warn_pct"],
            fields["alert_high_pct"],
        ),
    )
    engagement_id = last_id(conn)
    audit(conn, "engagement", engagement_id, "created", fields["name"])
    conn.commit()
    return get_engagement(conn, engagement_id)


def update_engagement(conn: sqlite3.Connection, engagement_id: int, payload: dict) -> dict:
    existing = get_engagement(conn, engagement_id)
    if not existing:
        raise ValueError("Engagement not found")
    fields = _engagement_fields(conn, payload or {}, existing)
    conn.execute(
        """UPDATE engagements SET customer_id=?, name=?, engagement_type=?, status=?, start_date=?, end_date=?,
            budget_hours=?, budget_amount=?, sow_reference=?, bill_rate=?, next_action=?, notes=?,
            monthly_amount=?, included_hours=?, scope_description=?, billing_cadence=?, renewal_date=?,
            alert_warn_pct=?, alert_high_pct=?, updated_at=datetime('now')
           WHERE id=?""",
        (
            fields["customer_id"],
            fields["name"],
            fields["engagement_type"],
            fields["status"],
            fields["start_date"],
            fields["end_date"],
            fields["budget_hours"],
            fields["budget_amount"],
            fields["sow_reference"],
            fields["bill_rate"],
            fields["next_action"],
            fields["notes"],
            fields["monthly_amount"],
            fields["included_hours"],
            fields["scope_description"],
            fields["billing_cadence"],
            fields["renewal_date"],
            fields["alert_warn_pct"],
            fields["alert_high_pct"],
            int(engagement_id),
        ),
    )
    audit(conn, "engagement", engagement_id, "updated", fields["name"])
    conn.commit()
    return get_engagement(conn, engagement_id)


def delete_engagement(conn: sqlite3.Connection, engagement_id: int) -> dict:
    existing = get_engagement(conn, engagement_id)
    if not existing:
        raise ValueError("Engagement not found")
    conn.execute(
        "UPDATE engagements SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?",
        (int(engagement_id),),
    )
    audit(conn, "engagement", engagement_id, "deleted", existing["name"])
    conn.commit()
    return {"ok": True}


def _assert_engagement(conn: sqlite3.Connection, engagement_id: Any, customer_id: Any = None) -> dict:
    engagement = get_engagement(conn, int(engagement_id or 0))
    if not engagement:
        raise ValueError("Project not found")
    if customer_id and int(engagement["customer_id"]) != int(customer_id):
        raise ValueError("Project belongs to a different customer")
    return engagement


def _map_task(row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    return {
        "id": int(row["id"]),
        "engagement_id": int(row["engagement_id"]),
        "customer_id": int(row["customer_id"]),
        "description": row.get("description") or "",
        "assignee": row.get("assignee") or "",
        "estimated_hours": money(row.get("estimated_hours")),
        "status": row.get("status") or "open",
        "billable": int(row.get("billable") or 0) != 0,
    }


def list_tasks(conn: sqlite3.Connection, engagement_id: Any = "", customer_id: Any = "") -> list[dict]:
    params: list[Any] = []
    sql = "SELECT * FROM engagement_tasks WHERE deleted_at IS NULL"
    if engagement_id:
        sql += " AND engagement_id = ?"
        params.append(int(engagement_id))
    if customer_id:
        sql += " AND customer_id = ?"
        params.append(int(customer_id))
    sql += " ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, id"
    return [_map_task(row) for row in query_all(conn, sql, params)]


def create_task(conn: sqlite3.Connection, payload: dict) -> dict:
    engagement = _assert_engagement(conn, payload.get("engagement_id"), payload.get("customer_id") or None)
    description = str(payload.get("description") or "").strip()
    if not description:
        raise ValueError("Task description is required")
    status = str(payload.get("status") or "open").lower()
    if status not in TASK_STATUSES:
        raise ValueError("Task status must be open, in progress, or done")
    estimated = money(payload.get("estimated_hours") or 0)
    if estimated < 0:
        raise ValueError("Estimated hours cannot be negative")
    conn.execute(
        """INSERT INTO engagement_tasks
            (engagement_id, customer_id, description, assignee, estimated_hours, status, billable, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))""",
        (
            engagement["id"],
            engagement["customer_id"],
            description,
            str(payload.get("assignee") or "").strip(),
            estimated,
            status,
            _flag(payload.get("billable"), True),
        ),
    )
    task_id = last_id(conn)
    audit(conn, "engagement_task", task_id, "created", description)
    conn.commit()
    return _map_task(query_one(conn, "SELECT * FROM engagement_tasks WHERE id = ?", (task_id,)))


def update_task(conn: sqlite3.Connection, task_id: int, payload: dict) -> dict:
    existing = _map_task(query_one(conn, "SELECT * FROM engagement_tasks WHERE id = ? AND deleted_at IS NULL", (int(task_id),)))
    if not existing:
        raise ValueError("Task not found")
    description = str(payload.get("description") if payload.get("description") is not None else existing["description"]).strip()
    if not description:
        raise ValueError("Task description is required")
    status = str(payload.get("status") if payload.get("status") is not None else existing["status"]).lower()
    if status not in TASK_STATUSES:
        raise ValueError("Task status must be open, in progress, or done")
    estimated = money(payload["estimated_hours"] if payload.get("estimated_hours") is not None else existing["estimated_hours"])
    if estimated < 0:
        raise ValueError("Estimated hours cannot be negative")
    billable = _flag(payload.get("billable"), existing["billable"]) if payload.get("billable") is not None else (1 if existing["billable"] else 0)
    conn.execute(
        """UPDATE engagement_tasks SET description=?, assignee=?, estimated_hours=?, status=?, billable=?,
           updated_at=datetime('now') WHERE id=?""",
        (
            description,
            str(payload.get("assignee") if payload.get("assignee") is not None else existing["assignee"]).strip(),
            estimated,
            status,
            billable,
            int(task_id),
        ),
    )
    audit(conn, "engagement_task", task_id, "updated", description)
    conn.commit()
    return _map_task(query_one(conn, "SELECT * FROM engagement_tasks WHERE id = ?", (int(task_id),)))


def delete_task(conn: sqlite3.Connection, task_id: int) -> dict:
    existing = query_one(conn, "SELECT * FROM engagement_tasks WHERE id = ? AND deleted_at IS NULL", (int(task_id),))
    if not existing:
        raise ValueError("Task not found")
    conn.execute(
        "UPDATE engagement_tasks SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?",
        (int(task_id),),
    )
    audit(conn, "engagement_task", task_id, "deleted", existing.get("description") or "")
    conn.commit()
    return {"ok": True}


def _map_time(row: Optional[dict]) -> Optional[dict]:
    if not row:
        return None
    return {
        "id": int(row["id"]),
        "customer_id": int(row["customer_id"]),
        "customer_name": row.get("customer_name") or "",
        "engagement_id": int(row["engagement_id"]),
        "engagement_name": row.get("engagement_name") or "",
        "task_id": None if row.get("task_id") is None else int(row["task_id"]),
        "task_description": row.get("task_description") or "",
        "member_id": None if row.get("member_id") is None else int(row["member_id"]),
        "member_name": row.get("member_name") or "",
        "work_date": row.get("work_date") or "",
        "hours": money(row.get("hours")),
        "description": row.get("description") or "",
        "billable": int(row.get("billable") or 0) != 0,
        "bill_rate": money(row.get("bill_rate")),
        "cost_rate": money(row.get("cost_rate")),
        "amount": money(float(row.get("hours") or 0) * float(row.get("bill_rate") or 0)),
        "cost_amount": money(float(row.get("hours") or 0) * float(row.get("cost_rate") or 0)),
        "status": row.get("status") or "draft",
        "invoice_id": None if row.get("invoice_id") is None else int(row["invoice_id"]),
        "running": bool(row.get("timer_started_at")),
        "timer_started_at": row.get("timer_started_at") or "",
    }


def _time_sql(where: str) -> str:
    return f"""SELECT t.*, c.name AS customer_name, e.name AS engagement_name, k.description AS task_description
      FROM time_entries t
      JOIN customers c ON c.id = t.customer_id
      JOIN engagements e ON e.id = t.engagement_id
      LEFT JOIN engagement_tasks k ON k.id = t.task_id
      WHERE t.deleted_at IS NULL{where}"""


def list_time(
    conn: sqlite3.Connection,
    customer_id: Any = "",
    engagement_id: Any = "",
    status: str = "",
    search: str = "",
    unbilled: bool = False,
) -> list[dict]:
    params: list[Any] = []
    where = ""
    if customer_id:
        where += " AND t.customer_id = ?"
        params.append(int(customer_id))
    if engagement_id:
        where += " AND t.engagement_id = ?"
        params.append(int(engagement_id))
    if status:
        where += " AND t.status = ?"
        params.append(str(status).lower())
    if unbilled:
        where += " AND t.invoice_id IS NULL AND t.billable = 1 AND t.status = 'approved' AND t.timer_started_at IS NULL"
    if search:
        like = f"%{str(search).strip().lower()}%"
        where += " AND (lower(t.description) LIKE ? OR lower(c.name) LIKE ? OR lower(e.name) LIKE ? OR lower(t.member_name) LIKE ?)"
        params.extend([like, like, like, like])
    where += " ORDER BY CASE WHEN t.timer_started_at IS NULL THEN 1 ELSE 0 END, t.work_date DESC, t.id DESC"
    return [_map_time(row) for row in query_all(conn, _time_sql(where), params)]


def get_time(conn: sqlite3.Connection, time_id: int) -> Optional[dict]:
    return _map_time(query_one(conn, _time_sql(" AND t.id = ?"), (int(time_id),)))


def create_time(conn: sqlite3.Connection, payload: dict) -> dict:
    if not payload.get("customer_id"):
        raise ValueError("Customer is required")
    if not payload.get("engagement_id"):
        raise ValueError("Project is required")
    engagement = _assert_engagement(conn, payload.get("engagement_id"), payload.get("customer_id"))
    description = str(payload.get("description") or "").strip()
    if not description:
        raise ValueError("Description is required")
    if payload.get("billable") in (None, ""):
        raise ValueError("Choose billable or non-billable")
    billable = _flag(payload.get("billable"), False)
    work_date = _date_or_null(payload.get("work_date") or today(), "Work date")
    hours = money(payload.get("hours"))
    if not (hours > 0):
        raise ValueError("Hours must be greater than zero")
    if hours > 24:
        raise ValueError("Hours cannot exceed 24 on one entry")
    member = get_member(conn, int(payload["member_id"])) if payload.get("member_id") else None
    if payload.get("member_id") and not member:
        raise ValueError("Team member not found")
    bill_rate = money(payload["bill_rate"] if payload.get("bill_rate") not in (None, "") else (member or {}).get("bill_rate") or engagement.get("bill_rate") or 0)
    cost_rate = money(payload["cost_rate"] if payload.get("cost_rate") not in (None, "") else (member or {}).get("cost_rate") or 0)
    if bill_rate < 0 or cost_rate < 0:
        raise ValueError("Rates cannot be negative")
    conn.execute(
        """INSERT INTO time_entries
            (customer_id, engagement_id, task_id, member_id, member_name, work_date, hours, description,
             billable, bill_rate, cost_rate, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', datetime('now'), datetime('now'))""",
        (
            engagement["customer_id"],
            engagement["id"],
            int(payload["task_id"]) if payload.get("task_id") else None,
            member["id"] if member else None,
            (member or {}).get("name") or str(payload.get("member_name") or "").strip(),
            work_date,
            hours,
            description,
            billable,
            bill_rate,
            cost_rate,
        ),
    )
    time_id = last_id(conn)
    audit(conn, "time_entry", time_id, "created", description)
    conn.commit()
    return get_time(conn, time_id)


def update_time(conn: sqlite3.Connection, time_id: int, payload: dict) -> dict:
    existing = get_time(conn, time_id)
    if not existing:
        raise ValueError("Time entry not found")
    if existing.get("invoice_id"):
        raise ValueError("Invoiced time cannot be edited")
    hours = money(payload["hours"] if payload.get("hours") is not None else existing["hours"])
    if not (hours > 0):
        raise ValueError("Hours must be greater than zero")
    conn.execute(
        """UPDATE time_entries SET hours=?, description=?, billable=?, bill_rate=?, cost_rate=?, work_date=?,
           updated_at=datetime('now') WHERE id=?""",
        (
            hours,
            str(payload.get("description") if payload.get("description") is not None else existing["description"]).strip(),
            _flag(payload.get("billable"), existing["billable"]) if payload.get("billable") is not None else (1 if existing["billable"] else 0),
            money(payload["bill_rate"] if payload.get("bill_rate") is not None else existing["bill_rate"]),
            money(payload["cost_rate"] if payload.get("cost_rate") is not None else existing["cost_rate"]),
            _date_or_null(payload.get("work_date") or existing["work_date"], "Work date"),
            int(time_id),
        ),
    )
    audit(conn, "time_entry", time_id, "updated", existing["description"])
    conn.commit()
    return get_time(conn, time_id)


def approve_time(conn: sqlite3.Connection, payload: dict) -> dict:
    ids = payload.get("ids") or ([payload.get("id")] if payload.get("id") else [])
    if not ids:
        raise ValueError("Choose time to approve")
    approved = []
    for time_id in ids:
        existing = get_time(conn, int(time_id))
        if not existing:
            raise ValueError("Time entry not found")
        if existing.get("running"):
            raise ValueError("Stop the timer before approving")
        conn.execute("UPDATE time_entries SET status='approved', updated_at=datetime('now') WHERE id=?", (int(time_id),))
        audit(conn, "time_entry", time_id, "approved")
        approved.append(int(time_id))
    conn.commit()
    return {"ok": True, "ids": approved}


def delete_time(conn: sqlite3.Connection, time_id: int) -> dict:
    existing = get_time(conn, time_id)
    if not existing:
        raise ValueError("Time entry not found")
    if existing.get("invoice_id"):
        raise ValueError("Invoiced time cannot be removed")
    conn.execute(
        "UPDATE time_entries SET deleted_at=datetime('now'), updated_at=datetime('now') WHERE id=?",
        (int(time_id),),
    )
    audit(conn, "time_entry", time_id, "deleted", existing["description"])
    conn.commit()
    return {"ok": True}


def running_timer(conn: sqlite3.Connection) -> Optional[dict]:
    return _map_time(query_one(conn, _time_sql(" AND t.timer_started_at IS NOT NULL")))


def start_timer(conn: sqlite3.Connection, payload: dict) -> dict:
    if running_timer(conn):
        raise ValueError("Stop the running timer before starting another")
    if not payload.get("customer_id"):
        raise ValueError("Customer is required")
    if not payload.get("engagement_id"):
        raise ValueError("Project is required")
    engagement = _assert_engagement(conn, payload.get("engagement_id"), payload.get("customer_id"))
    if payload.get("billable") in (None, ""):
        raise ValueError("Choose billable or non-billable")
    billable = _flag(payload.get("billable"), False)
    member = get_member(conn, int(payload["member_id"])) if payload.get("member_id") else None
    if payload.get("member_id") and not member:
        raise ValueError("Team member not found")
    bill_rate = money((member or {}).get("bill_rate") or engagement.get("bill_rate") or 0)
    cost_rate = money((member or {}).get("cost_rate") or 0)
    description = str(payload.get("description") or "").strip() or "Timer"
    conn.execute(
        """INSERT INTO time_entries
            (customer_id, engagement_id, task_id, member_id, member_name, work_date, hours, description,
             billable, bill_rate, cost_rate, status, timer_started_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'draft', ?, datetime('now'), datetime('now'))""",
        (
            engagement["customer_id"],
            engagement["id"],
            int(payload["task_id"]) if payload.get("task_id") else None,
            member["id"] if member else None,
            (member or {}).get("name") or str(payload.get("member_name") or "").strip(),
            today(),
            description,
            billable,
            bill_rate,
            cost_rate,
            datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        ),
    )
    time_id = last_id(conn)
    audit(conn, "time_entry", time_id, "timer_started", description)
    conn.commit()
    return get_time(conn, time_id)


def stop_timer(conn: sqlite3.Connection, time_id: Any = None) -> dict:
    existing = get_time(conn, int(time_id)) if time_id else running_timer(conn)
    if not existing or not existing.get("running"):
        raise ValueError("No running timer")
    started = datetime.fromisoformat(str(existing["timer_started_at"]).replace("Z", "+00:00"))
    elapsed = (datetime.now(timezone.utc) - started).total_seconds() / 3600
    hours = round(elapsed * 100) / 100
    if hours < 0.01:
        hours = 0.01
    if hours > 24:
        hours = 24
    conn.execute(
        "UPDATE time_entries SET hours=?, timer_started_at=NULL, updated_at=datetime('now') WHERE id=?",
        (hours, existing["id"]),
    )
    audit(conn, "time_entry", existing["id"], "timer_stopped", str(hours))
    conn.commit()
    return get_time(conn, existing["id"])


def record_retainer_receipt(conn: sqlite3.Connection, payload: dict) -> dict:
    engagement = _assert_engagement(conn, payload.get("engagement_id"), payload.get("customer_id"))
    amount = money(payload.get("amount"))
    if not (amount > 0):
        raise ValueError("Advance amount must be greater than zero")
    receipt_date = _date_or_null(payload.get("receipt_date") or today(), "Receipt date")
    memo = str(payload.get("memo") or "").strip() or f"Retainer advance · {engagement['name']}"
    cash = account_by_code(conn, "1000")
    deferred = _ensure_deferred(conn)
    if not cash or not deferred:
        raise ValueError("Cash or deferred revenue account is missing")
    conn.execute(
        """INSERT INTO retainer_receipts (customer_id, engagement_id, receipt_date, amount, memo, created_at)
           VALUES (?, ?, ?, ?, ?, datetime('now'))""",
        (engagement["customer_id"], engagement["id"], receipt_date, amount, memo),
    )
    receipt_id = last_id(conn)
    entry = create_journal_entry(
        conn,
        {
            "entry_date": receipt_date,
            "memo": memo,
            "source_type": "retainer_receipt",
            "source_id": receipt_id,
            "lines": [
                {"account_id": cash["id"], "description": memo, "debit": amount, "credit": 0},
                {"account_id": deferred["id"], "description": memo, "debit": 0, "credit": amount},
            ],
        },
    )
    conn.execute("UPDATE retainer_receipts SET journal_entry_id=? WHERE id=?", (entry["id"], receipt_id))
    audit(conn, "retainer_receipt", receipt_id, "created", memo)
    conn.commit()
    return {
        "id": receipt_id,
        "engagement_id": engagement["id"],
        "customer_id": engagement["customer_id"],
        "amount": amount,
        "receipt_date": receipt_date,
        "memo": memo,
        "journal_entry_id": entry["id"],
        "deferred_balance": deferred_balance(conn, engagement["id"]),
    }


def recognize_retainer(conn: sqlite3.Connection, payload: dict) -> dict:
    engagement = _assert_engagement(conn, payload.get("engagement_id"), payload.get("customer_id"))
    requested = money(payload.get("amount"))
    if not (requested > 0):
        raise ValueError("Recognition amount must be greater than zero")
    available = deferred_balance(conn, engagement["id"])
    if requested > available:
        raise ValueError(f"Deferred retainer is {available:.2f}, less than {requested:.2f}")
    recognition_date = _date_or_null(payload.get("recognition_date") or today(), "Recognition date")
    memo = str(payload.get("memo") or "").strip() or f"Recognize retainer · {engagement['name']}"
    deferred = _ensure_deferred(conn)
    revenue = account_by_code(conn, "4000")
    if not deferred or not revenue:
        raise ValueError("Deferred revenue or income account is missing")
    conn.execute(
        """INSERT INTO retainer_recognitions
            (customer_id, engagement_id, invoice_id, recognition_date, amount, memo, created_at)
           VALUES (?, ?, ?, ?, ?, ?, datetime('now'))""",
        (
            engagement["customer_id"],
            engagement["id"],
            int(payload["invoice_id"]) if payload.get("invoice_id") else None,
            recognition_date,
            requested,
            memo,
        ),
    )
    recognition_id = last_id(conn)
    try:
        entry = create_journal_entry(
            conn,
            {
                "entry_date": recognition_date,
                "memo": memo,
                "source_type": "retainer_recognition",
                "source_id": recognition_id,
                "lines": [
                    {"account_id": deferred["id"], "description": memo, "debit": requested, "credit": 0},
                    {"account_id": revenue["id"], "description": memo, "debit": 0, "credit": requested},
                ],
            },
        )
        conn.execute("UPDATE retainer_recognitions SET journal_entry_id=? WHERE id=?", (entry["id"], recognition_id))
        audit(conn, "retainer_recognition", recognition_id, "created", memo)
        conn.commit()
        return {
            "id": recognition_id,
            "amount": requested,
            "journal_entry_id": entry["id"],
            "deferred_balance": deferred_balance(conn, engagement["id"]),
        }
    except Exception:
        conn.execute("DELETE FROM retainer_recognitions WHERE id=?", (recognition_id,))
        conn.commit()
        raise


def record_pass_through(conn: sqlite3.Connection, payload: dict) -> dict:
    engagement = _assert_engagement(conn, payload.get("engagement_id"), payload.get("customer_id"))
    amount = money(payload.get("amount"))
    if not (amount > 0):
        raise ValueError("Pass-through amount must be greater than zero")
    markup = money(payload.get("markup_percent") or 0)
    if markup < 0:
        raise ValueError("Markup cannot be negative")
    cogs = account_by_code(conn, "5000")
    return create_expense(
        conn,
        {
            "amount": amount,
            "date": payload.get("date") or today(),
            "account_id": payload.get("account_id") or (cogs or {}).get("id"),
            "vendor_id": payload.get("vendor_id") or None,
            "category": "Pass-through",
            "notes": str(payload.get("notes") or payload.get("description") or "").strip() or f"Pass-through · {engagement['name']}",
            "customer_id": engagement["customer_id"],
            "engagement_id": engagement["id"],
            "pass_through": 1,
            "markup_percent": markup,
        },
    )


def draft_work_invoice(conn: sqlite3.Connection, payload: dict) -> dict:
    if not payload.get("customer_id"):
        raise ValueError("Customer is required")
    if not payload.get("engagement_id"):
        raise ValueError("Project is required")
    engagement = _assert_engagement(conn, payload.get("engagement_id"), payload.get("customer_id"))
    include_time = bool(payload.get("include_time"))
    include_retainer = bool(payload.get("include_retainer"))
    include_fixed = bool(payload.get("include_fixed"))
    include_pass = bool(payload.get("include_passthrough"))
    if not include_time and not include_retainer and not include_fixed and not include_pass:
        raise ValueError("Choose time, a retainer draw, a fixed amount, or pass-through costs")
    if include_retainer and (include_time or include_fixed or include_pass):
        raise ValueError("Draft the retainer on its own invoice. Time, fixed fees, and pass-through costs use a separate invoice.")
    items = []
    time_ids = []
    expense_ids = []
    retainer_plan = None
    if include_time:
        entries = list_time(conn, engagement_id=engagement["id"], unbilled=True)
        if not entries:
            raise ValueError("No approved billable time is waiting to invoice")
        for entry in entries:
            if not (entry["bill_rate"] > 0):
                raise ValueError(f"Time on {entry['work_date']} has no bill rate")
            items.append(
                {
                    "description": f"{entry['work_date']} · {entry['member_name'] or 'Team'} · {entry['description']}",
                    "quantity": entry["hours"],
                    "unit_price": entry["bill_rate"],
                    "taxable": False,
                }
            )
            time_ids.append(entry["id"])
    if include_fixed:
        amount = money(payload["fixed_amount"] if payload.get("fixed_amount") is not None else engagement["budget_amount"])
        if not (amount > 0):
            raise ValueError("Fixed amount must be greater than zero")
        items.append(
            {
                "description": payload.get("fixed_description") or engagement["name"],
                "quantity": 1,
                "unit_price": amount,
                "taxable": False,
            }
        )
    if include_pass:
        expenses = query_all(
            conn,
            """SELECT * FROM expenses
               WHERE deleted_at IS NULL AND pass_through = 1 AND engagement_id = ?
                 AND rebilled_invoice_id IS NULL""",
            (engagement["id"],),
        )
        if not expenses:
            raise ValueError("No unreimbursed pass-through costs on this project")
        for expense in expenses:
            markup = money(expense.get("markup_percent") or 0)
            price = money(float(expense.get("amount") or 0) * (1 + markup / 100))
            items.append(
                {
                    "description": f"Pass-through · {expense.get('notes') or expense.get('category') or 'Cost'}",
                    "quantity": 1,
                    "unit_price": price,
                    "taxable": False,
                }
            )
            expense_ids.append(int(expense["id"]))
    if include_retainer:
        amount = money(payload["retainer_amount"] if payload.get("retainer_amount") is not None else engagement["monthly_amount"])
        if not (amount > 0):
            raise ValueError("Retainer amount must be greater than zero")
        balance = deferred_balance(conn, engagement["id"])
        mode = str(payload.get("retainer_mode") or "auto")
        if mode == "draw" or (mode == "auto" and balance >= amount):
            if balance + 0.001 < amount:
                raise ValueError(
                    f"Deferred retainer is {balance:.2f}, less than the {amount:.2f} draw. Record the rest as an advance, or bill the retainer instead."
                )
            retainer_plan = {"amount": amount, "recognize": True, "suppress": True, "defer": False}
        elif mode == "bill" or (mode == "auto" and balance == 0):
            retainer_plan = {"amount": amount, "recognize": False, "suppress": False, "defer": True}
        else:
            raise ValueError(
                f"Deferred retainer is {balance:.2f}, which does not cover a {amount:.2f} draw. Record the rest as an advance, or bill the retainer."
            )
        period = str(payload.get("issue_date") or today())[:7]
        items.append(
            {
                "description": f"Retainer · {engagement['name']} · {period}",
                "quantity": 1,
                "unit_price": amount,
                "taxable": False,
            }
        )
    sources = [
        "time" if include_time else "",
        "retainer" if include_retainer else "",
        "fixed" if include_fixed else "",
        "passthrough" if include_pass else "",
    ]
    work_source = next((item for item in sources if item), "mixed") if len([item for item in sources if item]) == 1 else "mixed"
    labels = {
        "time": "Time and materials",
        "retainer": "Retainer",
        "fixed": "Fixed fee",
        "passthrough": "Pass-through expenses",
        "mixed": "Mixed billing",
    }
    invoice = None
    try:
        invoice = create_invoice(
            conn,
            {
                "customer_id": engagement["customer_id"],
                "status": "draft",
                "issue_date": payload.get("issue_date") or today(),
                "notes": payload.get("notes")
                or f"Billing model: {labels.get(work_source) or work_source}. Draft from {engagement['name']}. Review before sending.",
                "taxable": False,
                "items": items,
            },
        )
        conn.execute(
            "UPDATE invoices SET engagement_id=?, work_source=?, suppress_journal=?, defer_on_post=? WHERE id=?",
            (
                engagement["id"],
                work_source,
                1 if retainer_plan and retainer_plan["suppress"] else 0,
                1 if retainer_plan and retainer_plan["defer"] else 0,
                invoice["id"],
            ),
        )
        for time_id in time_ids:
            conn.execute("UPDATE time_entries SET invoice_id=?, updated_at=datetime('now') WHERE id=?", (invoice["id"], time_id))
        for expense_id in expense_ids:
            conn.execute("UPDATE expenses SET rebilled_invoice_id=? WHERE id=?", (invoice["id"], expense_id))
        if retainer_plan and retainer_plan["recognize"]:
            recognize_retainer(
                conn,
                {
                    "engagement_id": engagement["id"],
                    "customer_id": engagement["customer_id"],
                    "amount": retainer_plan["amount"],
                    "invoice_id": invoice["id"],
                    "recognition_date": payload.get("issue_date") or today(),
                    "memo": f"Retainer draw · {engagement['name']}",
                },
            )
        else:
            conn.commit()
    except Exception:
        if invoice and invoice.get("id"):
            conn.execute("UPDATE invoices SET deleted_at=datetime('now') WHERE id=?", (invoice["id"],))
            conn.execute("UPDATE time_entries SET invoice_id=NULL WHERE invoice_id=?", (invoice["id"],))
            conn.execute("UPDATE expenses SET rebilled_invoice_id=NULL WHERE rebilled_invoice_id=?", (invoice["id"],))
            conn.commit()
        raise
    return {
        "invoice": get_invoice(conn, invoice["id"]),
        "work_source": work_source,
        "billing_model": labels.get(work_source) or work_source,
        "recognized": retainer_plan["amount"] if retainer_plan and retainer_plan["recognize"] else 0,
        "deferred_balance": deferred_balance(conn, engagement["id"]),
    }


def economics(conn: sqlite3.Connection, customer_id: Any = "", engagement_id: Any = "", year: Any = None) -> dict:
    y = str(int(year or today()[:4]))
    params: list[Any] = [y]
    time_where = "deleted_at IS NULL AND timer_started_at IS NULL AND substr(work_date,1,4)=?"
    expense_where = "deleted_at IS NULL AND pass_through = 1 AND substr(date,1,4)=?"
    invoice_where = "deleted_at IS NULL AND status IN ('sent','paid') AND substr(issue_date,1,4)=?"
    recognition_where = "substr(recognition_date,1,4)=?"
    if customer_id:
        time_where += " AND customer_id = ?"
        expense_where += " AND customer_id = ?"
        invoice_where += " AND customer_id = ?"
        recognition_where += " AND customer_id = ?"
        params.append(int(customer_id))
    if engagement_id:
        time_where += " AND engagement_id = ?"
        expense_where += " AND engagement_id = ?"
        invoice_where += " AND engagement_id = ?"
        recognition_where += " AND engagement_id = ?"
        params.append(int(engagement_id))
    time = query_one(
        conn,
        f"""SELECT COALESCE(SUM(hours),0) AS hours,
                  COALESCE(SUM(CASE WHEN billable=1 THEN hours ELSE 0 END),0) AS billable_hours,
                  COALESCE(SUM(hours * cost_rate),0) AS labor_cost,
                  COALESCE(SUM(CASE WHEN billable=1 AND status='approved' AND invoice_id IS NULL THEN hours * bill_rate ELSE 0 END),0) AS unbilled
           FROM time_entries WHERE {time_where}""",
        params,
    ) or {}
    passthrough = query_one(conn, f"SELECT COALESCE(SUM(amount),0) AS cost FROM expenses WHERE {expense_where}", params) or {}
    recognized = query_one(
        conn,
        f"SELECT COALESCE(SUM(amount),0) AS amount FROM retainer_recognitions WHERE {recognition_where}",
        params,
    ) or {}
    invoices = query_all(
        conn,
        f"SELECT status, subtotal, discount_amount, total, suppress_journal, defer_on_post FROM invoices WHERE {invoice_where}",
        params,
    )
    billed = invoiced = paid = outstanding = 0.0
    for invoice in invoices:
        invoiced = money(invoiced + float(invoice.get("total") or 0))
        if invoice.get("status") == "paid":
            paid = money(paid + float(invoice.get("total") or 0))
        if invoice.get("status") == "sent":
            outstanding = money(outstanding + float(invoice.get("total") or 0))
        if int(invoice.get("suppress_journal") or 0) == 1 or int(invoice.get("defer_on_post") or 0) == 1:
            continue
        billed = money(billed + float(invoice.get("subtotal") or 0) - float(invoice.get("discount_amount") or 0))
    revenue = money(billed + float(recognized.get("amount") or 0))
    labor = money(time.get("labor_cost"))
    cost = money(passthrough.get("cost"))
    return {
        "year": int(y),
        "hours": money(time.get("hours")),
        "billable_hours": money(time.get("billable_hours")),
        "labor_cost": labor,
        "passthrough_cost": cost,
        "delivery_cost": money(labor + cost),
        "recognized_retainer": money(recognized.get("amount")),
        "billed_revenue": revenue,
        "estimated_margin": money(revenue - labor - cost),
        "unbilled": money(time.get("unbilled")),
        "invoiced": invoiced,
        "paid": paid,
        "outstanding": outstanding,
    }


def customer_work(conn: sqlite3.Connection, customer_id: Any, year: Any = None) -> dict:
    customer = _require_customer(conn, customer_id)
    y = int(year or today()[:4])
    engagements = list_engagements(conn, customer_id=customer["id"])
    month = today()[:7]
    month_time = [
        entry
        for entry in list_time(conn, customer_id=customer["id"])
        if not entry.get("running") and str(entry.get("work_date") or "")[:7] == month
    ]
    billable_hours = money(sum(float(entry.get("hours") or 0) for entry in month_time if entry.get("billable")))
    other_hours = money(sum(float(entry.get("hours") or 0) for entry in month_time if not entry.get("billable")))
    economics_row = economics(conn, customer_id=customer["id"], year=y)
    alerts = [
        {
            "engagement_id": engagement["id"],
            "name": engagement["name"],
            "alert": engagement.get("alert"),
            "consumed_percent": engagement.get("consumed_percent"),
        }
        for engagement in engagements
        if engagement.get("alert")
    ]
    return {
        "customer_id": customer["id"],
        "customer_name": customer["name"],
        "year": y,
        "engagements": engagements,
        "alerts": alerts,
        "time": {
            "period": month,
            "hours": money(billable_hours + other_hours),
            "billable_hours": billable_hours,
            "nonbillable_hours": other_hours,
            "unbilled": economics_row.get("unbilled"),
            "recent": list_time(conn, customer_id=customer["id"])[:8],
        },
        "financials": {
            "invoiced_ytd": economics_row.get("invoiced"),
            "paid": economics_row.get("paid"),
            "outstanding": economics_row.get("outstanding"),
            "revenue": economics_row.get("billed_revenue"),
            "labor_cost": economics_row.get("labor_cost"),
            "passthrough_cost": economics_row.get("passthrough_cost"),
            "estimated_margin": economics_row.get("estimated_margin"),
            "deferred": money(sum(float(engagement.get("deferred_balance") or 0) for engagement in engagements)),
        },
    }


def profitability(conn: sqlite3.Connection, year: Any = None) -> dict:
    y = int(year or today()[:4])
    rows = []
    for engagement in list_engagements(conn):
        rows.append({**engagement, "economics": economics(conn, engagement_id=engagement["id"], year=y)})
    by_customer: dict[Any, dict] = {}
    for engagement in rows:
        customer_id = engagement.get("customer_id")
        if customer_id not in by_customer:
            by_customer[customer_id] = {
                "customer_id": customer_id,
                "customer_name": engagement.get("customer_name"),
                "economics": economics(conn, customer_id=customer_id, year=y),
            }
    return {"year": y, "customers": list(by_customer.values()), "engagements": rows}


def ensure_from_won_source(conn: sqlite3.Connection, source: dict) -> Optional[dict]:
    if not source or not source.get("customer_id"):
        return None
    deal_id = int(source["deal_id"]) if source.get("deal_id") else (int(source["id"]) if source.get("stage") else None)
    quote_id = int(source["quote_id"]) if source.get("quote_id") else None
    if deal_id:
        existing = query_one(conn, "SELECT id FROM engagements WHERE deal_id = ? AND deleted_at IS NULL", (deal_id,))
        if existing:
            return get_engagement(conn, existing["id"])
    elif quote_id:
        existing = query_one(conn, "SELECT id FROM engagements WHERE quote_id = ? AND deleted_at IS NULL", (quote_id,))
        if existing:
            return get_engagement(conn, existing["id"])
    text = f"{source.get('name') or ''} {source.get('notes') or ''} {source.get('tags') or ''}".lower()
    if "retainer" in text:
        kind = "retainer"
    elif "t&m" in text or "time and material" in text or "hourly" in text:
        kind = "time_materials"
    else:
        kind = "fixed_fee"
    amount = money(source.get("amount") or source.get("estimated_value") or 0)
    return create_engagement(
        conn,
        {
            "customer_id": source["customer_id"],
            "deal_id": deal_id,
            "quote_id": quote_id,
            "name": str(source.get("name") or "Engagement").strip() or "Engagement",
            "engagement_type": kind,
            "status": "active",
            "start_date": today(),
            "budget_amount": amount,
            "monthly_amount": amount if kind == "retainer" else 0,
            "notes": str(source.get("notes") or "").strip(),
        },
    )
