"""Prove SQLAlchemy models and the API against a copy of fixture books."""

from __future__ import annotations

import json
import os
import shutil
import sqlite3
import ssl
import sys
import tempfile
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timezone

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from versa.api import LedgerApi
from versa.books import Books
from versa.journal import account_balances
from versa.models import BOOKS_TABLES, Base
from versa.tls import generate_localhost_cert
from versa.urls import postgres_url, sqlite_url


def _raw_customer_count(path: str) -> int:
    conn = sqlite3.connect(path)
    try:
        return int(conn.execute("SELECT COUNT(*) FROM customers WHERE deleted_at IS NULL").fetchone()[0])
    finally:
        conn.close()


def _raw_open_invoices(path: str) -> list[int]:
    conn = sqlite3.connect(path)
    try:
        rows = conn.execute(
            "SELECT id FROM invoices WHERE deleted_at IS NULL AND status = 'sent' ORDER BY id"
        ).fetchall()
        return [int(row[0]) for row in rows]
    finally:
        conn.close()


def _raw_trial_balance(path: str, year: int) -> dict:
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    try:
        rows = [
            account
            for account in account_balances(conn, f"{year}-01-01", f"{year}-12-31")
            if account["debits"] or account["credits"]
        ]
        return {
            "year": year,
            "rows": [
                {
                    "code": row["code"],
                    "debits": row["debits"],
                    "credits": row["credits"],
                    "balance": row["balance"],
                }
                for row in rows
            ],
            "totalDebits": round(sum(row["debits"] for row in rows), 2),
            "totalCredits": round(sum(row["credits"] for row in rows), 2),
        }
    finally:
        conn.close()


def build_fixture_books(path: str) -> dict:
    books = Books.open(path)
    try:
        year = datetime.now(timezone.utc).year
        first = books.create_customer({"name": "Alpha LLC", "notes": "Onboarded", "account_number": "1001"})
        second = books.create_customer({"name": "Beta Inc", "account_number": "1002"})
        books.create_invoice(
            {
                "customer_id": first["id"],
                "status": "draft",
                "issue_date": f"{year}-03-01",
                "items": [{"description": "Retainer work", "quantity": 1, "unit_price": 200}],
            }
        )
        sent = books.create_invoice(
            {
                "customer_id": second["id"],
                "status": "sent",
                "issue_date": f"{year}-03-02",
                "items": [{"description": "Site build", "quantity": 1, "unit_price": 500}],
            }
        )
        books.create_expense({"amount": 40, "date": f"{year}-03-03", "category": "Software", "notes": "Tools"})
        return {
            "year": year,
            "customer_count": books.customer_count(),
            "open_invoice_ids": [sent["id"]],
            "trial_balance": books.trial_balance(year),
        }
    finally:
        books.close()


class SchemaProofTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.source = os.path.join(self.tmp.name, "source-books.sqlite")
        self.copy = os.path.join(self.tmp.name, "copy-books.sqlite")
        self.expected = build_fixture_books(self.source)
        shutil.copy2(self.source, self.copy)

    def tearDown(self):
        self.tmp.cleanup()

    def test_models_cover_current_books_tables(self):
        conn = sqlite3.connect(self.copy)
        tables = {
            row[0]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        }
        conn.close()
        modeled = set(BOOKS_TABLES)
        missing = tables - modeled
        extra = modeled - tables
        self.assertFalse(missing, f"Models missing tables: {sorted(missing)}")
        self.assertFalse(extra, f"Models extra tables: {sorted(extra)}")
        self.assertIn("customers", modeled)
        self.assertIn("work_logs", modeled)
        self.assertIn("retainer_receipts", modeled)
        self.assertIn("contracts", modeled)
        self.assertIn("entity_profile", modeled)
        self.assertIn("backup_state", modeled)
        customer_cols = {column.name for column in Base.metadata.tables["customers"].columns}
        self.assertIn("id", customer_cols)
        self.assertIn("account_number", customer_cols)

    def test_models_can_target_postgres_url_by_host(self):
        local = sqlite_url(self.copy)
        self.assertTrue(local.startswith("sqlite:///"))
        personal = postgres_url("127.0.0.1")
        cloud = postgres_url("books.example")
        self.assertIn("127.0.0.1", personal)
        self.assertIn("books.example", cloud)
        self.assertEqual(personal.split("@", 1)[0], cloud.split("@", 1)[0])

    def test_copy_matches_source_customer_count_open_invoices_and_trial_balance(self):
        year = self.expected["year"]
        source_count = _raw_customer_count(self.source)
        copy_count = _raw_customer_count(self.copy)
        self.assertEqual(source_count, 2)
        self.assertEqual(copy_count, source_count)
        self.assertEqual(_raw_open_invoices(self.copy), _raw_open_invoices(self.source))
        self.assertEqual(_raw_open_invoices(self.copy), self.expected["open_invoice_ids"])
        source_tb = _raw_trial_balance(self.source, year)
        copy_tb = _raw_trial_balance(self.copy, year)
        self.assertEqual(source_tb["totalDebits"], source_tb["totalCredits"])
        self.assertEqual(copy_tb, source_tb)

        books = Books.open(self.copy)
        try:
            self.assertEqual(books.customer_count(), source_count)
            self.assertEqual([row["id"] for row in books.open_invoices()], self.expected["open_invoice_ids"])
            api_tb = books.trial_balance(year)
            self.assertEqual(api_tb["totalDebits"], source_tb["totalDebits"])
            self.assertEqual(api_tb["totalCredits"], source_tb["totalCredits"])
            self.assertEqual(
                [(row["code"], row["debits"], row["credits"]) for row in api_tb["rows"]],
                [(row["code"], row["debits"], row["credits"]) for row in source_tb["rows"]],
            )
        finally:
            books.close()

        cert, key = generate_localhost_cert(self.tmp.name)
        api = LedgerApi(self.copy, host="127.0.0.1", port=0)
        api.serve(cert, key, background=True)
        try:
            context = ssl._create_unverified_context()
            req = urllib.request.Request(f"https://127.0.0.1:{api.port}/reports")
            with urllib.request.urlopen(req, context=context, timeout=10) as response:
                payload = json.loads(response.read().decode("utf-8"))
            self.assertEqual(payload["customer_count"], source_count)
            self.assertEqual([row["id"] for row in payload["open_invoices"]], self.expected["open_invoice_ids"])
            self.assertEqual(payload["trial_balance"]["totalDebits"], source_tb["totalDebits"])
            self.assertEqual(payload["trial_balance"]["totalCredits"], source_tb["totalCredits"])
        finally:
            api.close()


if __name__ == "__main__":
    unittest.main()
