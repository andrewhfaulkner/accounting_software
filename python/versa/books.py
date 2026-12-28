"""Open a Versa SQLite books file through the Python core."""

from __future__ import annotations

import sqlite3
from typing import Any, Optional

from . import accounts, company, crm, customers, expenses, invoices, journal, reports, vendors
from .db import connect
from .migrate import migrate


class Books:
    def __init__(self, path: str, conn: sqlite3.Connection):
        self.path = path
        self.conn = conn

    @classmethod
    def open(cls, path: str, *, check_same_thread: bool = True) -> "Books":
        migrate(path)
        return cls(path, connect(path, check_same_thread=check_same_thread))

    def close(self) -> None:
        self.conn.close()

    def customer_count(self) -> int:
        return reports.customer_count(self.conn)

    def open_invoices(self) -> list[dict]:
        return reports.open_invoices(self.conn)

    def trial_balance(self, year: Optional[int] = None) -> dict:
        return reports.trial_balance(self.conn, year)

    def journals_balanced(self) -> bool:
        return reports.journals_balanced(self.conn)

    def list_customers(self, search: str = "") -> list[dict]:
        return customers.list_customers(self.conn, search)

    def get_customer(self, customer_id: int) -> Optional[dict]:
        return customers.get_customer(self.conn, customer_id)

    def get_customer_by_account_number(self, account_number: str) -> Optional[dict]:
        return customers.get_customer_by_account_number(self.conn, account_number)

    def create_customer(self, payload: dict) -> dict:
        return customers.create_customer(self.conn, payload)

    def create_customer_with_note(self, payload: dict, note: Optional[dict] = None) -> dict:
        return customers.create_customer_with_note(self.conn, payload, note)

    def update_customer(self, customer_id: int, payload: dict) -> dict:
        return customers.update_customer(self.conn, customer_id, payload)

    def delete_customer(self, customer_id: int) -> dict:
        return customers.delete_customer(self.conn, customer_id)

    def list_invoices(self, status: str = "", search: str = "") -> list[dict]:
        return invoices.list_invoices(self.conn, status, search)

    def get_invoice(self, invoice_id: int) -> Optional[dict]:
        return invoices.get_invoice(self.conn, invoice_id)

    def create_invoice(self, payload: dict) -> dict:
        return invoices.create_invoice(self.conn, payload)

    def update_invoice(self, invoice_id: int, payload: dict) -> dict:
        return invoices.update_invoice(self.conn, invoice_id, payload)

    def delete_invoice(self, invoice_id: int) -> dict:
        return invoices.delete_invoice(self.conn, invoice_id)

    def create_journal_entry(self, payload: dict) -> dict:
        return journal.create_journal_entry(self.conn, payload)

    def list_journal_entries(self, from_date: str = "", to_date: str = "") -> list[dict]:
        return journal.list_journal_entries(self.conn, from_date, to_date)

    def list_accounts(self, active_only: bool = True) -> list[dict]:
        return accounts.list_accounts(self.conn, active_only)

    def create_account(self, payload: dict) -> dict:
        return accounts.create_account(self.conn, payload)

    def list_expenses(self, search: str = "", account_id: Any = "") -> list[dict]:
        return expenses.list_expenses(self.conn, search, account_id)

    def get_expense(self, expense_id: int) -> Optional[dict]:
        return expenses.get_expense(self.conn, expense_id)

    def create_expense(self, payload: dict) -> dict:
        return expenses.create_expense(self.conn, payload)

    def update_expense(self, expense_id: int, payload: dict) -> dict:
        return expenses.update_expense(self.conn, expense_id, payload)

    def delete_expense(self, expense_id: int) -> dict:
        return expenses.delete_expense(self.conn, expense_id)

    def get_journal_entry(self, entry_id: int) -> Optional[dict]:
        return journal.get_journal_entry(self.conn, entry_id)

    def update_account(self, account_id: int, payload: dict) -> dict:
        return accounts.update_account(self.conn, account_id, payload)

    def pay_invoice(self, invoice_id: int) -> dict:
        """Mark a sent invoice paid. Status-only; posted lines stay locked."""
        return invoices.update_invoice(self.conn, invoice_id, {"status": "paid"})

    def create_vendor(self, payload: dict) -> dict:
        return vendors.create_vendor(self.conn, payload)

    def create_product(self, payload: dict) -> dict:
        return crm.create_product(self.conn, payload)

    def create_deal(self, payload: dict) -> dict:
        return crm.create_deal(self.conn, payload)

    def update_deal(self, deal_id: int, payload: dict) -> dict:
        return crm.update_deal(self.conn, deal_id, payload)

    def create_activity(self, payload: dict) -> dict:
        return crm.create_activity(self.conn, payload)

    def list_activities(self, **kwargs: Any) -> list[dict]:
        return crm.list_activities(self.conn, **kwargs)

    def update_activity(self, activity_id: int, payload: dict) -> dict:
        return crm.update_activity(self.conn, activity_id, payload)

    def complete_activity(self, activity_id: int) -> dict:
        return crm.complete_activity(self.conn, activity_id)

    def delete_activity(self, activity_id: int) -> dict:
        return crm.delete_activity(self.conn, activity_id)

    def create_quote(self, payload: dict) -> dict:
        return crm.create_quote(self.conn, payload)

    def accept_quote(self, quote_id: int) -> dict:
        return crm.accept_quote(self.conn, quote_id)

    def get_entity_profile(self) -> dict:
        return company.get_entity_profile(self.conn)
