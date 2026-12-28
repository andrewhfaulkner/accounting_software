"""SQLite helpers shared by the Versa Python core."""

from __future__ import annotations

import math
import re
import sqlite3
from datetime import datetime, timezone
from typing import Any, Iterable, Optional


def money(value: Any) -> float:
    """Match Electron Math.round on cents."""
    number = float(value or 0)
    scaled = number * 100
    if scaled >= 0:
        rounded = math.floor(scaled + 0.5)
    else:
        rounded = math.ceil(scaled - 0.5)
    return rounded / 100


def today() -> str:
    return datetime.now(timezone.utc).date().isoformat()


def current_year() -> int:
    return datetime.now(timezone.utc).year


def normalize_customer_name(name: Any) -> str:
    text = str(name or "").strip().lower()
    return re.sub(r"\s+", " ", text)


def connect(path: str, *, check_same_thread: bool = True) -> sqlite3.Connection:
    conn = sqlite3.connect(path, check_same_thread=check_same_thread)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def query_all(conn: sqlite3.Connection, sql: str, params: Iterable[Any] = ()) -> list[dict]:
    rows = conn.execute(sql, tuple(params)).fetchall()
    return [dict(row) for row in rows]


def query_one(conn: sqlite3.Connection, sql: str, params: Iterable[Any] = ()) -> Optional[dict]:
    row = conn.execute(sql, tuple(params)).fetchone()
    return dict(row) if row else None


def last_id(conn: sqlite3.Connection) -> int:
    row = conn.execute("SELECT last_insert_rowid() AS id").fetchone()
    return int(row["id"])


def audit(conn: sqlite3.Connection, entity_type: str, entity_id: Any, action: str, detail: str = "") -> None:
    conn.execute(
        """INSERT INTO audit_events (entity_type, entity_id, action, detail, created_at)
           VALUES (?, ?, ?, ?, datetime('now'))""",
        (
            entity_type,
            None if entity_id is None else int(entity_id),
            action,
            str(detail or ""),
        ),
    )


def column_names(conn: sqlite3.Connection, table: str) -> list[str]:
    if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", table):
        raise ValueError("Invalid table name")
    return [row["name"] for row in conn.execute(f"PRAGMA table_info({table})")]


def ensure_column(conn: sqlite3.Connection, table: str, column: str, ddl: str) -> bool:
    if not re.match(r"^[A-Za-z_][A-Za-z0-9_]*$", column):
        raise ValueError("Invalid column name")
    if column not in column_names(conn, table):
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}")
        return True
    return False


def table_exists(conn: sqlite3.Connection, table: str) -> bool:
    row = conn.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
        (table,),
    ).fetchone()
    return bool(row)
