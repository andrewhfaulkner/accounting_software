"""Local SQLite snapshot backup and restore. Tokens stay outside the books file."""

from __future__ import annotations

import os
import shutil
import sqlite3
from datetime import datetime, timezone

from .db import audit, query_one


def is_network_share_path(file_path: str) -> bool:
    text = str(file_path or "")
    return text.startswith("\\\\") or text.startswith("//") or text.lower().startswith("smb:") or text.lower().startswith("file://")


def assert_local_books_file(file_path: str) -> None:
    if is_network_share_path(file_path):
        raise ValueError("Versa keeps the books in a local SQLite file. Do not open that file over a network share.")


def same_file_path(left: str, right: str) -> bool:
    return os.path.abspath(str(left or "")).lower() == os.path.abspath(str(right or "")).lower()


def backup_state(conn) -> dict:
    row = query_one(
        conn,
        """SELECT last_local_backup_at, last_local_backup_path, remote_enabled, remote_kind, remote_target,
                  remote_last_success_at, remote_last_error, azure_tenant, azure_client_id,
                  azure_storage_account, azure_container, azure_backup_enabled, azure_last_success_at, azure_last_error,
                  personal_url, personal_enabled, personal_last_success_at, personal_last_error, last_backup_target
           FROM backup_state WHERE id = 1""",
    )
    return row or {}


def _copy_sqlite(source_path: str, dest_path: str) -> None:
    os.makedirs(os.path.dirname(os.path.abspath(dest_path)) or ".", exist_ok=True)
    source = sqlite3.connect(source_path)
    try:
        backup = sqlite3.connect(dest_path)
        try:
            source.backup(backup)
        finally:
            backup.close()
    finally:
        source.close()


def backup_now(conn, books_path: str, dest_dir: str = "") -> dict:
    assert_local_books_file(books_path)
    conn.commit()
    directory = os.path.abspath(dest_dir) if str(dest_dir or "").strip() else os.path.dirname(os.path.abspath(books_path))
    if not os.path.isdir(directory):
        raise ValueError("Choose a folder for the backup")
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%S-%fZ")
    dest = os.path.join(directory, f"ledger-local-{stamp}.sqlite")
    _copy_sqlite(books_path, dest)
    conn.execute(
        "UPDATE backup_state SET last_local_backup_at=datetime('now'), last_local_backup_path=? WHERE id=1",
        (dest,),
    )
    audit(conn, "backup", 1, "local", dest)
    conn.commit()
    return {"path": dest, **backup_state(conn)}


def restore_books(books_path: str, file_path: str) -> dict:
    assert_local_books_file(file_path)
    assert_local_books_file(books_path)
    chosen = os.path.abspath(str(file_path or ""))
    if not os.path.isfile(chosen):
        raise ValueError("Backup file not found")
    with open(chosen, "rb") as handle:
        header = handle.read(15)
        handle.seek(0, os.SEEK_END)
        size = handle.tell()
    if header != b"SQLite format 3":
        raise ValueError("Choose a Versa SQLite backup. Close other copies of Versa before restoring.")
    current = os.path.abspath(books_path)
    if same_file_path(chosen, current):
        raise ValueError("That file is already the open books.")
    safety = f"{current}.before-restore-{int(datetime.now(timezone.utc).timestamp() * 1000)}"
    shutil.copy2(current, safety)
    shutil.copy2(chosen, current)
    return {"path": current, "safety": safety, "bytes": size}
