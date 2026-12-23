"""Versa ledger, CRM, and invoice core. Uses the same SQLite schema as the Electron app."""

from .books import Books
from .migrate import migrate

__all__ = ["Books", "migrate"]
