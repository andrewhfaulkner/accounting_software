"""SQLAlchemy engine and a sqlite3-shaped connection used by the Python core."""

from __future__ import annotations

from typing import Any, Iterable, Optional

from sqlalchemy import create_engine, event, text
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session, sessionmaker

from .models import Base
from .urls import books_url


class Row(dict):
    """Dict row that also supports sqlite3.Row index access."""

    def __getitem__(self, key: Any) -> Any:
        if isinstance(key, int):
            return list(self.values())[key]
        return super().__getitem__(key)


class Cursor:
    def __init__(self, result: Any):
        self._result = result
        self.lastrowid = getattr(result, "lastrowid", None)

    def fetchone(self) -> Optional[Row]:
        row = self._result.fetchone()
        if row is None:
            return None
        return Row(row._mapping)

    def fetchall(self) -> list[Row]:
        return [Row(row._mapping) for row in self._result.fetchall()]


def _qmark_to_named(sql: str, params: Iterable[Any]) -> tuple[str, dict[str, Any]]:
    values = list(params)
    parts = sql.split("?")
    if len(parts) - 1 != len(values):
        raise ValueError("SQL placeholder count does not match parameters")
    named: dict[str, Any] = {}
    pieces = [parts[0]]
    for index, (part, value) in enumerate(zip(parts[1:], values)):
        key = f"p{index}"
        named[key] = value
        pieces.append(f":{key}")
        pieces.append(part)
    return "".join(pieces), named


class BooksConnection:
    """Execute the existing core SQL through a SQLAlchemy session."""

    def __init__(self, engine: Engine, session: Session):
        self.engine = engine
        self.session = session

    def execute(self, sql: str, params: Iterable[Any] = ()) -> Cursor:
        values = tuple(params) if params is not None else ()
        if values:
            converted, named = _qmark_to_named(sql, values)
            result = self.session.execute(text(converted), named)
        else:
            result = self.session.execute(text(sql))
        return Cursor(result)

    def executescript(self, sql: str) -> None:
        raw = self.session.connection().connection
        raw.executescript(sql)

    def commit(self) -> None:
        self.session.commit()

    def rollback(self) -> None:
        self.session.rollback()

    def close(self) -> None:
        try:
            self.session.close()
        finally:
            self.engine.dispose()


def _enable_sqlite_foreign_keys(dbapi_connection: Any, _connection_record: Any) -> None:
    cursor = dbapi_connection.cursor()
    try:
        cursor.execute("PRAGMA foreign_keys = ON")
    finally:
        cursor.close()


def create_books_engine(path_or_url: str, *, check_same_thread: bool = True) -> Engine:
    url = books_url(path_or_url)
    kwargs: dict[str, Any] = {"future": True}
    if url.startswith("sqlite:"):
        kwargs["connect_args"] = {"check_same_thread": check_same_thread}
    engine = create_engine(url, **kwargs)
    if url.startswith("sqlite:"):
        event.listen(engine, "connect", _enable_sqlite_foreign_keys)
    return engine


def open_books_connection(path_or_url: str, *, check_same_thread: bool = True) -> BooksConnection:
    engine = create_books_engine(path_or_url, check_same_thread=check_same_thread)
    factory = sessionmaker(bind=engine, future=True, expire_on_commit=False)
    return BooksConnection(engine, factory())


def model_for_table(table_name: str):
    for mapper in Base.registry.mappers:
        if mapper.local_table.name == table_name:
            return mapper.class_
    return None
