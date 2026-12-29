"""Linked databases and backup settings stored in the books file."""

from __future__ import annotations

import os
import re
import sqlite3
from typing import Any, Optional
from urllib.parse import urlparse

from .backup import _copy_sqlite, assert_local_books_file, backup_state, same_file_path
from .db import audit, last_id, query_all, query_one

LINKED_DATABASE_COLUMNS = (
    "id, name, path, db_url, port, connector, created_at, last_backup_at, "
    "azure_driver, azure_database, azure_connected_at, azure_last_error"
)


def linked_database_row(conn: sqlite3.Connection, link_id: Any) -> Optional[dict]:
    return query_one(conn, f"SELECT {LINKED_DATABASE_COLUMNS} FROM linked_databases WHERE id = ?", (int(link_id),))


def list_linked_databases(conn: sqlite3.Connection) -> list[dict]:
    return query_all(conn, f"SELECT {LINKED_DATABASE_COLUMNS} FROM linked_databases ORDER BY name, id")


def _external_connection(url: Any = "", port: Any = "", connector: Any = "") -> dict:
    db_url = str(url or "").strip()
    if not db_url:
        raise ValueError("Enter a database URL")
    if len(db_url) > 2048:
        raise ValueError("Database URL is too long")
    port_text = str(port or "").strip()
    if not re.fullmatch(r"[0-9]+", port_text):
        raise ValueError("Enter a port from 1 to 65535")
    port_number = int(port_text)
    if port_number < 1 or port_number > 65535:
        raise ValueError("Enter a port from 1 to 65535")
    connector_name = str(connector or "").strip()
    if not connector_name:
        raise ValueError("Enter a connector")
    if len(connector_name) > 200:
        raise ValueError("Connector name is too long")
    return {"dbUrl": db_url, "portNumber": port_number, "connectorName": connector_name}


def link_database(conn: sqlite3.Connection, books_path: str, payload: dict | None = None) -> dict:
    payload = payload or {}
    raw_path = str(payload.get("path") or "").strip()
    if not raw_path:
        raise ValueError("Choose a database file")
    dest = os.path.abspath(raw_path)
    if dest == os.path.abspath(os.sep):
        raise ValueError("Choose a database file")
    if same_file_path(dest, books_path):
        raise ValueError("That file is the open books. Choose a different database.")
    if os.path.isdir(dest):
        raise ValueError("Choose a database file, not a folder.")
    connection = _external_connection(payload.get("url"), payload.get("port"), payload.get("connector"))
    label = str(payload.get("name") or "").strip() or os.path.basename(dest)
    existing = query_all(conn, "SELECT id FROM linked_databases WHERE lower(path) = lower(?)", (dest,))
    if existing:
        raise ValueError("That database is already linked.")
    conn.execute(
        """INSERT INTO linked_databases (name, path, db_url, port, connector, created_at)
           VALUES (?, ?, ?, ?, ?, datetime('now'))""",
        (label, dest, connection["dbUrl"], connection["portNumber"], connection["connectorName"]),
    )
    link_id = last_id(conn)
    audit(
        conn,
        "linked_database",
        link_id,
        "linked",
        f"{dest} {connection['connectorName']} {connection['dbUrl']}:{connection['portNumber']}",
    )
    conn.commit()
    return linked_database_row(conn, link_id) or {}


def mark_linked_connection(conn: sqlite3.Connection, books_path: str, link_id: Any, payload: dict | None = None) -> dict:
    payload = payload or {}
    link = linked_database_row(conn, link_id)
    if not link:
        raise ValueError("Linked database not found")
    if payload.get("ok"):
        conn.execute(
            """UPDATE linked_databases
               SET azure_driver = ?, azure_database = ?, azure_connected_at = datetime('now'), azure_last_error = ''
               WHERE id = ?""",
            (str(payload.get("driver") or "")[:200], str(payload.get("database") or "")[:128], link["id"]),
        )
        audit(conn, "linked_database", link["id"], "azure_sql_connected", str(payload.get("database") or ""))
    else:
        conn.execute(
            "UPDATE linked_databases SET azure_last_error = ? WHERE id = ?",
            (str(payload.get("error") or "Azure SQL connection failed")[:400], link["id"]),
        )
    conn.commit()
    saved = linked_database_row(conn, link["id"]) or {}
    if saved.get("path") != link.get("path"):
        raise ValueError("The open books must stay in the local SQLite file.")
    if not same_file_path(books_path, books_path):
        raise ValueError("The open books must stay in the local SQLite file.")
    return saved


def unlink_database(conn: sqlite3.Connection, link_id: Any) -> dict:
    link = linked_database_row(conn, link_id)
    if not link:
        raise ValueError("Linked database not found")
    conn.execute("DELETE FROM linked_databases WHERE id = ?", (link["id"],))
    audit(conn, "linked_database", link["id"], "unlinked", link.get("path") or "")
    conn.commit()
    return {"id": link["id"], "path": link.get("path")}


def backup_linked_database(conn: sqlite3.Connection, books_path: str, link_id: Any) -> dict:
    link = linked_database_row(conn, link_id)
    if not link:
        raise ValueError("Linked database not found")
    dest = os.path.abspath(str(link.get("path") or ""))
    if same_file_path(dest, books_path):
        raise ValueError("That file is the open books. Choose a different database.")
    previous = link.get("last_backup_at")
    conn.execute("UPDATE linked_databases SET last_backup_at = datetime('now') WHERE id = ?", (link["id"],))
    audit(conn, "linked_database", link["id"], "backed_up", dest)
    conn.commit()
    try:
        _copy_sqlite(books_path, dest)
    except Exception:
        conn.execute("UPDATE linked_databases SET last_backup_at = ? WHERE id = ?", (previous, link["id"]))
        conn.commit()
        raise
    return linked_database_row(conn, link["id"]) or {}


def backup_all_linked_databases(conn: sqlite3.Connection, books_path: str) -> list[dict]:
    links = list_linked_databases(conn)
    if not links:
        raise ValueError("Link a database before backing up.")
    return [backup_linked_database(conn, books_path, link["id"]) for link in links]


def _normalize_tenant(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    if not re.fullmatch(r"[A-Za-z0-9._-]+", text):
        raise ValueError("Enter a tenant ID from your Azure directory.")
    guid = r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"
    domain = r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$"
    alias = r"^(common|organizations|consumers)$"
    if not re.fullmatch(guid, text, re.I) and not re.fullmatch(domain, text, re.I) and not re.fullmatch(alias, text, re.I):
        raise ValueError("Enter a tenant ID from your Azure directory.")
    return text


def _normalize_client_id(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    if not re.fullmatch(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", text, re.I):
        raise ValueError("Application (client) ID should be the GUID from your Azure app registration.")
    return text


def _normalize_storage_account(value: Any) -> str:
    text = str(value or "").strip().lower()
    if not text:
        return ""
    if not re.fullmatch(r"[a-z0-9]{3,24}", text):
        raise ValueError("Storage account names are 3 to 24 letters and numbers.")
    return text


def _normalize_container(value: Any) -> str:
    text = str(value or "").strip().lower()
    if not text:
        return ""
    if len(text) < 3 or len(text) > 63 or "--" in text or not re.fullmatch(r"[a-z0-9][a-z0-9-]*[a-z0-9]", text):
        raise ValueError("Blob container names are 3 to 63 lowercase letters, numbers, and hyphens.")
    return text


def _normalize_personal_url(value: Any) -> str:
    text = str(value or "").strip()
    if not text:
        return ""
    parsed = urlparse(text)
    if parsed.username or parsed.password:
        raise ValueError("Keep the backup token out of the address. Save the token in the token field.")
    host = (parsed.hostname or "").lower()
    loopback = host in {"localhost", "127.0.0.1", "::1"}
    if parsed.scheme == "https":
        pass
    elif parsed.scheme == "http" and loopback:
        pass
    else:
        raise ValueError("Personal backup uses HTTPS, or plain HTTP only on localhost.")
    href = f"{parsed.scheme}://{parsed.netloc}{parsed.path}".rstrip("/")
    return href


def set_remote_meta(conn: sqlite3.Connection, payload: dict | None = None) -> dict:
    payload = payload or {}
    enabled = bool(payload.get("enabled"))
    mode = str(payload.get("kind") or "").lower()
    if enabled and mode not in ("folder", "https"):
        raise ValueError("Remote backup uses a folder or an HTTPS address")
    destination = str(payload.get("target") or "").strip()
    if enabled and not destination:
        raise ValueError("Enter a folder or an HTTPS address")
    if enabled and mode == "https" and not re.match(r"^https://", destination, re.I):
        raise ValueError("Remote upload address must start with https://")
    conn.execute(
        "UPDATE backup_state SET remote_enabled=?, remote_kind=?, remote_target=?, remote_last_error='' WHERE id=1",
        (1 if enabled else 0, mode if enabled else "", destination if enabled else ""),
    )
    audit(conn, "backup", 1, "remote_on" if enabled else "remote_off", destination if enabled else "")
    conn.commit()
    return backup_state(conn)


def set_azure_settings(conn: sqlite3.Connection, payload: dict | None = None) -> dict:
    payload = payload or {}
    tenant = _normalize_tenant(payload.get("tenant"))
    client_id = _normalize_client_id(payload.get("clientId") or payload.get("client_id"))
    account = _normalize_storage_account(payload.get("storageAccount") or payload.get("storage_account"))
    container = _normalize_container(payload.get("container"))
    enabled = bool(payload.get("backupEnabled") or payload.get("backup_enabled"))
    if enabled and (not account or not container):
        raise ValueError("Enter a storage account and a blob container.")
    if enabled and (not tenant or not client_id):
        raise ValueError("Enter a tenant ID and an application (client) ID.")
    conn.execute(
        """UPDATE backup_state
           SET azure_tenant = ?, azure_client_id = ?, azure_storage_account = ?, azure_container = ?,
               azure_backup_enabled = ?, azure_last_error = ''
           WHERE id = 1""",
        (tenant, client_id, account, container, 1 if enabled else 0),
    )
    audit(conn, "backup", 1, "azure_on" if enabled else "azure_off", f"{account}/{container}" if account and container else "")
    conn.commit()
    return backup_state(conn)


def set_personal_backup(conn: sqlite3.Connection, payload: dict | None = None) -> dict:
    payload = payload or {}
    address = _normalize_personal_url(payload.get("url"))
    enabled = bool(payload.get("enabled")) and bool(address)
    if payload.get("enabled") and not address:
        raise ValueError("Enter a personal backup HTTPS address.")
    conn.execute(
        "UPDATE backup_state SET personal_url = ?, personal_enabled = ?, personal_last_error = '' WHERE id = 1",
        (address, 1 if enabled else 0),
    )
    audit(conn, "backup", 1, "personal_on" if enabled else "personal_off", address)
    conn.commit()
    return backup_state(conn)


def record_backup_result(conn: sqlite3.Connection, payload: dict | None = None) -> dict:
    payload = payload or {}
    kind = str(payload.get("kind") or "").lower()
    ok = bool(payload.get("ok"))
    error = str(payload.get("error") or "")
    if kind == "azure":
        if ok:
            conn.execute("UPDATE backup_state SET azure_last_success_at = datetime('now'), azure_last_error = '' WHERE id = 1")
        else:
            conn.execute(
                "UPDATE backup_state SET azure_last_error = ? WHERE id = 1",
                ((error or "Azure backup failed")[:400],),
            )
    elif kind == "personal":
        if ok:
            conn.execute(
                "UPDATE backup_state SET personal_last_success_at = datetime('now'), personal_last_error = '' WHERE id = 1"
            )
        else:
            conn.execute(
                "UPDATE backup_state SET personal_last_error = ? WHERE id = 1",
                ((error or "Personal backup failed")[:400],),
            )
    elif kind == "remote":
        if ok:
            conn.execute("UPDATE backup_state SET remote_last_success_at=datetime('now'), remote_last_error='' WHERE id=1")
        else:
            conn.execute(
                "UPDATE backup_state SET remote_last_error=? WHERE id=1",
                (error or "Remote backup failed",),
            )
    elif kind == "target":
        label = str(payload.get("target") or "local")[:40]
        conn.execute("UPDATE backup_state SET last_backup_target = ? WHERE id = 1", (label,))
    else:
        raise ValueError("Unknown backup result")
    conn.commit()
    return backup_state(conn)


def backup_target_label(state: dict | None) -> str:
    state = state or {}
    target = str(state.get("last_backup_target") or "")
    if target == "both":
        return "Azure and personal"
    if target == "azure":
        return "Azure"
    if target == "personal":
        return "personal"
    if state.get("last_local_backup_at"):
        return "local"
    return ""
