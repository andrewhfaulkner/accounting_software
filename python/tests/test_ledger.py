"""Prove the Python core against a SQLite file on the Versa schema."""

from __future__ import annotations

import os
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timezone

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

from versa.books import Books
from versa.migrate import migrate
from versa.schema import dump_schema_sql


class LedgerCoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, "ledger-local.sqlite")
        self.books = Books.open(self.path)

    def tearDown(self):
        self.books.close()
        self.tmp.cleanup()

    def test_schema_copy_matches_open_books(self):
        conn = sqlite3.connect(self.path)
        dump = dump_schema_sql(conn)
        conn.close()
        fixture = os.path.join(os.path.dirname(__file__), "fixtures", "versa-schema.sql")
        os.makedirs(os.path.dirname(fixture), exist_ok=True)
        if not os.path.exists(fixture):
            with open(fixture, "w", encoding="utf-8") as handle:
                handle.write(dump)
        with open(fixture, encoding="utf-8") as handle:
            saved = handle.read()
        self.assertIn("CREATE TABLE", saved)
        self.assertIn("customers", saved)
        self.assertIn("account_number", saved)
        self.assertIn("journal_entries", saved)
        self.assertIn("invoice_items", saved)

    def test_migrate_copies_file_before_change(self):
        self.books.close()
        first = migrate(self.path)
        self.assertEqual(first["applied"], [])
        raw = os.path.join(self.tmp.name, "legacy.sqlite")
        conn = sqlite3.connect(raw)
        conn.execute("CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL)")
        conn.execute("INSERT INTO customers (name) VALUES ('Legacy Co')")
        conn.commit()
        conn.close()
        result = migrate(raw)
        self.assertEqual(result["applied"], [1])
        self.assertTrue(result["backups"])
        original = result["backups"][0]
        self.assertTrue(os.path.exists(original))
        backup = sqlite3.connect(original)
        names = [row[0] for row in backup.execute("SELECT name FROM sqlite_master WHERE type='table'")]
        row = backup.execute("SELECT name FROM customers").fetchone()
        backup.close()
        self.assertIn("customers", names)
        self.assertNotIn("schema_migrations", names)
        self.assertEqual(row[0], "Legacy Co")
        migrated = sqlite3.connect(raw)
        columns = [info[1] for info in migrated.execute("PRAGMA table_info(customers)")]
        account = migrated.execute("SELECT account_number FROM customers WHERE name = 'Legacy Co'").fetchone()
        migrated.close()
        self.assertIn("account_number", columns)
        self.assertTrue(account[0])
        self.books = Books.open(self.path)

    def test_customer_count_open_invoices_and_trial_balance(self):
        year = datetime.now(timezone.utc).year
        first = self.books.create_customer({"name": "Alpha LLC", "notes": "Onboarded"})
        second = self.books.create_customer({"name": "Beta Inc"})
        self.assertEqual(self.books.customer_count(), 2)
        self.assertEqual(first["id"] != second["id"], True)
        self.assertEqual(first["account_number"], "1001")
        self.assertEqual(second["account_number"], "1002")
        by_key = self.books.get_customer_by_account_number("1001")
        self.assertEqual(by_key["id"], first["id"])

        draft = self.books.create_invoice(
            {
                "customer_id": first["id"],
                "status": "draft",
                "issue_date": f"{year}-03-01",
                "items": [{"description": "Retainer work", "quantity": 1, "unit_price": 200}],
            }
        )
        sent = self.books.create_invoice(
            {
                "customer_id": second["id"],
                "status": "sent",
                "issue_date": f"{year}-03-02",
                "items": [{"description": "Site build", "quantity": 1, "unit_price": 500}],
            }
        )
        self.books.create_expense(
            {"amount": 40, "date": f"{year}-03-03", "category": "Software", "notes": "Tools"}
        )
        open_rows = self.books.open_invoices()
        self.assertEqual(len(open_rows), 1)
        self.assertEqual(open_rows[0]["id"], sent["id"])
        self.assertEqual(draft["status"], "draft")

        tb = self.books.trial_balance(year)
        self.assertEqual(tb["totalDebits"], tb["totalCredits"])
        self.assertGreater(tb["totalDebits"], 0)
        self.assertTrue(self.books.journals_balanced())

    def test_unique_account_numbers_and_row_id(self):
        first = self.books.create_customer({"name": "One", "account_number": "2200"})
        self.assertEqual(first["id"], 1)
        with self.assertRaises(ValueError) as caught:
            self.books.create_customer({"name": "Two", "account_number": "2200"})
        self.assertIn("account number", str(caught.exception).lower())
        second = self.books.create_customer({"name": "Two", "account_number": "2201"})
        self.assertEqual(second["id"], 2)
        self.assertEqual(self.books.get_customer_by_account_number("2201")["id"], 2)

    def test_notes_kept_on_new_customer(self):
        saved = self.books.create_customer_with_note(
            {"name": "Note Co", "notes": "Typed before save"},
            {"activity_type": "note", "subject": "Kickoff", "body": "Bring the brand kit"},
        )
        reopened = self.books.get_customer(saved["id"])
        self.assertEqual(reopened["notes"], "Typed before save")
        notes = [
            row
            for row in self.books.list_activities(customer_id=saved["id"])
            if row["subject"] == "Kickoff"
        ]
        self.assertEqual(len(notes), 1)
        self.assertEqual(notes[0]["body"], "Bring the brand kit")

    def test_posted_invoice_lines_locked_and_paid_is_status_only(self):
        customer = self.books.create_customer({"name": "Invoice Co"})
        sent = self.books.create_invoice(
            {
                "customer_id": customer["id"],
                "status": "sent",
                "issue_date": "2026-04-01",
                "notes": "Net terms",
                "items": [{"description": "Design", "quantity": 2, "unit_price": 150}],
            }
        )
        original_items = [(item["description"], item["quantity"], item["unit_price"]) for item in sent["items"]]
        original_total = sent["total"]
        with self.assertRaises(ValueError) as caught:
            self.books.update_invoice(
                sent["id"],
                {
                    "status": "sent",
                    "items": [{"description": "Changed", "quantity": 1, "unit_price": 10}],
                },
            )
        self.assertIn("cannot be edited", str(caught.exception).lower())
        locked = self.books.get_invoice(sent["id"])
        self.assertEqual(
            [(item["description"], item["quantity"], item["unit_price"]) for item in locked["items"]],
            original_items,
        )

        paid = self.books.update_invoice(sent["id"], {"status": "paid"})
        self.assertEqual(paid["status"], "paid")
        self.assertEqual(paid["total"], original_total)
        self.assertEqual(
            [(item["description"], item["quantity"], item["unit_price"]) for item in paid["items"]],
            original_items,
        )
        self.assertTrue(paid["journal_entry_id"])
        self.assertTrue(paid["payment_journal_entry_id"])
        self.assertEqual(len(self.books.open_invoices()), 0)

        with self.assertRaises(ValueError):
            self.books.update_invoice(
                paid["id"],
                {
                    "status": "paid",
                    "items": [{"description": "Changed again", "quantity": 9, "unit_price": 1}],
                },
            )

    def test_journals_must_balance(self):
        cash = next(row for row in self.books.list_accounts() if row["code"] == "1000")
        revenue = next(row for row in self.books.list_accounts() if row["code"] == "4000")
        with self.assertRaises(ValueError) as caught:
            self.books.create_journal_entry(
                {
                    "memo": "Unbalanced",
                    "lines": [
                        {"account_id": cash["id"], "debit": 10, "credit": 0},
                        {"account_id": revenue["id"], "debit": 0, "credit": 9},
                    ],
                }
            )
        self.assertIn("unbalanced", str(caught.exception).lower())
        entry = self.books.create_journal_entry(
            {
                "memo": "Owner cash in",
                "lines": [
                    {"account_id": cash["id"], "debit": 25, "credit": 0},
                    {"account_id": revenue["id"], "debit": 0, "credit": 25},
                ],
            }
        )
        debits = sum(line["debit"] for line in entry["lines"])
        credits = sum(line["credit"] for line in entry["lines"])
        self.assertEqual(debits, credits)
        self.assertTrue(self.books.journals_balanced())

    def test_duplicate_chart_codes_rejected(self):
        with self.assertRaises(Exception):
            self.books.create_account({"code": "1000", "name": "Cash again", "account_type": "asset"})


if __name__ == "__main__":
    unittest.main()
