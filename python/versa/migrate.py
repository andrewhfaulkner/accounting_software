"""Numbered SQLite migrations. Copy the books file before each migrate."""

from __future__ import annotations

import os
import shutil
import sqlite3
from datetime import datetime, timezone
from typing import Callable

from .db import connect, table_exists
from .schema import apply_current_schema

Migration = tuple[int, str, Callable[[sqlite3.Connection], None]]


def _migration_001_current_schema(conn: sqlite3.Connection) -> None:
    apply_current_schema(conn)


MIGRATIONS: list[Migration] = [
    (1, "current_versa_schema", _migration_001_current_schema),
]


def current_version() -> int:
    return MIGRATIONS[-1][0] if MIGRATIONS else 0


def _ensure_migrations_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """CREATE TABLE IF NOT EXISTS schema_migrations (
             version INTEGER PRIMARY KEY,
             name TEXT NOT NULL,
             applied_at TEXT NOT NULL DEFAULT (datetime('now'))
           )"""
    )
    conn.commit()


def applied_versions(conn: sqlite3.Connection) -> set[int]:
    if not table_exists(conn, "schema_migrations"):
        return set()
    return {int(row[0]) for row in conn.execute("SELECT version FROM schema_migrations")}


def copy_books_file(path: str, version: int) -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    dest = f"{path}.before-migrate-{version:03d}-{stamp}"
    if os.path.exists(path) and os.path.getsize(path) > 0:
        source = sqlite3.connect(path)
        try:
            backup = sqlite3.connect(dest)
            try:
                source.backup(backup)
            finally:
                backup.close()
        finally:
            source.close()
    elif os.path.exists(path):
        shutil.copy2(path, dest)
    return dest


def migrate(path: str) -> dict:
    """Apply pending numbered migrations. Existing files are copied first."""
    os.makedirs(os.path.dirname(os.path.abspath(path)) or ".", exist_ok=True)
    existed = os.path.exists(path) and os.path.getsize(path) > 0
    copies: list[str] = []
    applied: list[int] = []
    conn = None
    try:
        if existed:
            copies.append(copy_books_file(path, 0))
        conn = connect(path)
        _ensure_migrations_table(conn)
        done = applied_versions(conn)
        for version, name, fn in MIGRATIONS:
            if version in done:
                continue
            if existed or os.path.getsize(path) > 0:
                conn.commit()
                conn.close()
                copies.append(copy_books_file(path, version))
                conn = connect(path)
                _ensure_migrations_table(conn)
            fn(conn)
            conn.execute(
                "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, datetime('now'))",
                (version, name),
            )
            conn.commit()
            applied.append(version)
            existed = True
        return {
            "path": path,
            "applied": applied,
            "version": current_version(),
            "backups": copies,
        }
    finally:
        if conn is not None:
            conn.close()
