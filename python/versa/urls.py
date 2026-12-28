"""Database URLs for the books. SQLite now; Postgres later differs only by host."""

from __future__ import annotations

import os
from urllib.parse import quote_plus


def sqlite_url(path: str) -> str:
    """Local books file. Used until the shared store moves to Postgres."""
    absolute = os.path.abspath(path)
    return "sqlite:///" + absolute.replace("\\", "/")


def postgres_url(
    host: str,
    *,
    database: str = "versa",
    user: str = "versa",
    password: str = "",
    port: int = 5432,
) -> str:
    """Same models on a personal server or in the cloud. Host is the only difference."""
    host_text = str(host or "").strip()
    if not host_text:
        raise ValueError("Postgres host is required")
    auth = quote_plus(str(user or ""))
    if password:
        auth = f"{auth}:{quote_plus(str(password))}"
    port_number = int(port)
    db_name = str(database or "versa").strip() or "versa"
    if auth:
        return f"postgresql+psycopg://{auth}@{host_text}:{port_number}/{db_name}"
    return f"postgresql+psycopg://{host_text}:{port_number}/{db_name}"


def books_url(path_or_url: str) -> str:
    """Accept a SQLite path or a SQLAlchemy URL. Postgres hosting is not added in this phase."""
    text = str(path_or_url or "").strip()
    if "://" in text:
        return text
    return sqlite_url(text)
