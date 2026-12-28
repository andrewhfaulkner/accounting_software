"""Prove the localhost HTTPS API against a SQLite file on the Versa schema."""

from __future__ import annotations

import json
import os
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
from versa.schema import dump_schema_sql
from versa.tls import generate_localhost_cert


class ApiClient:
    def __init__(self, base: str):
        self.base = base.rstrip("/")
        self.context = ssl._create_unverified_context()

    def request(self, method: str, path: str, payload=None):
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        headers = {"Accept": "application/json"}
        if data is not None:
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, context=self.context, timeout=10) as response:
                body = response.read().decode("utf-8")
                return response.status, json.loads(body) if body else None
        except urllib.error.HTTPError as exc:
            body = exc.read().decode("utf-8")
            parsed = json.loads(body) if body else {"error": str(exc)}
            return exc.code, parsed


class LedgerApiTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.tmp.name, "ledger-local.sqlite")
        self.cert, self.key = generate_localhost_cert(self.tmp.name)
        self.api = LedgerApi(self.path, host="127.0.0.1", port=0)
        self.api.serve(self.cert, self.key, background=True)
        self.client = ApiClient(f"https://127.0.0.1:{self.api.port}")

    def tearDown(self):
        self.api.close()
        self.tmp.cleanup()

    def ok(self, method: str, path: str, payload=None, status=None):
        code, body = self.client.request(method, path, payload)
        created = {
            "/customers",
            "/customers/with-note",
            "/invoices",
            "/expenses",
            "/journals",
            "/accounts",
            "/notes",
            "/vendors",
            "/products",
            "/deals",
            "/quotes",
            "/work-logs",
            "/work/members",
            "/work/engagements",
            "/work/tasks",
            "/work/time",
            "/work/time/start",
            "/work/retainers/receipts",
            "/work/retainers/recognitions",
            "/work/passthrough",
            "/work/invoices",
            "/contracts",
        }
        expected = status
        if expected is None:
            expected = 201 if method == "POST" and (path in created or path.endswith("/notes")) else 200
        self.assertEqual(code, expected, body)
        return body

    def test_https_health_and_schema(self):
        health = self.ok("GET", "/health")
        self.assertTrue(health["ok"])
        self.assertTrue(health["https"])
        conn = sqlite3.connect(self.path)
        dump = dump_schema_sql(conn)
        conn.close()
        self.assertIn("CREATE TABLE", dump)
        self.assertIn("customers", dump)
        self.assertIn("account_number", dump)
        self.assertIn("journal_entries", dump)
        self.assertIn("invoice_items", dump)

    def test_refuses_non_localhost_bind(self):
        with self.assertRaises(ValueError):
            LedgerApi(self.path, host="0.0.0.0", port=0)

    def test_customer_count_open_invoices_and_trial_balance(self):
        year = datetime.now(timezone.utc).year
        first = self.ok("POST", "/customers", {"name": "Alpha LLC", "notes": "Onboarded"})
        second = self.ok("POST", "/customers", {"name": "Beta Inc"})
        count = self.ok("GET", "/reports/customer-count")
        self.assertEqual(count["customer_count"], 2)
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(first["account_number"], "1001")
        self.assertEqual(second["account_number"], "1002")
        by_key = self.ok("GET", "/customers/account/1001")
        self.assertEqual(by_key["id"], first["id"])

        draft = self.ok(
            "POST",
            "/invoices",
            {
                "customer_id": first["id"],
                "status": "draft",
                "issue_date": f"{year}-03-01",
                "items": [{"description": "Retainer work", "quantity": 1, "unit_price": 200}],
            },
        )
        sent = self.ok(
            "POST",
            "/invoices",
            {
                "customer_id": second["id"],
                "status": "sent",
                "issue_date": f"{year}-03-02",
                "items": [{"description": "Site build", "quantity": 1, "unit_price": 500}],
            },
        )
        self.ok(
            "POST",
            "/expenses",
            {"amount": 40, "date": f"{year}-03-03", "category": "Software", "notes": "Tools"},
        )
        open_rows = self.ok("GET", "/reports/open-invoices")
        self.assertEqual(len(open_rows), 1)
        self.assertEqual(open_rows[0]["id"], sent["id"])
        self.assertEqual(draft["status"], "draft")

        tb = self.ok("GET", f"/reports/trial-balance?year={year}")
        self.assertEqual(tb["totalDebits"], tb["totalCredits"])
        self.assertGreater(tb["totalDebits"], 0)
        balanced = self.ok("GET", "/reports/journals-balanced")
        self.assertTrue(balanced["journals_balanced"])

    def test_unique_account_numbers_and_row_id(self):
        first = self.ok("POST", "/customers", {"name": "One", "account_number": "2200"})
        self.assertEqual(first["id"], 1)
        code, body = self.client.request("POST", "/customers", {"name": "Two", "account_number": "2200"})
        self.assertEqual(code, 400)
        self.assertIn("account number", str(body.get("error", "")).lower())
        second = self.ok("POST", "/customers", {"name": "Two", "account_number": "2201"})
        self.assertEqual(second["id"], 2)
        self.assertEqual(self.ok("GET", "/customers/account/2201")["id"], 2)

    def test_notes_kept_on_new_customer(self):
        saved = self.ok(
            "POST",
            "/customers/with-note",
            {
                "name": "Note Co",
                "notes": "Typed before save",
                "note": {"activity_type": "note", "subject": "Kickoff", "body": "Bring the brand kit"},
            },
        )
        reopened = self.ok("GET", f"/customers/{saved['id']}")
        self.assertEqual(reopened["notes"], "Typed before save")
        notes = [
            row
            for row in self.ok("GET", f"/customers/{saved['id']}/notes")
            if row["subject"] == "Kickoff"
        ]
        self.assertEqual(len(notes), 1)
        self.assertEqual(notes[0]["body"], "Bring the brand kit")

        added = self.ok(
            "POST",
            f"/customers/{saved['id']}/notes",
            {"subject": "Follow up", "body": "Send the estimate"},
        )
        self.assertEqual(added["body"], "Send the estimate")

    def test_posted_invoice_lines_locked_and_paid_is_status_only(self):
        customer = self.ok("POST", "/customers", {"name": "Invoice Co"})
        sent = self.ok(
            "POST",
            "/invoices",
            {
                "customer_id": customer["id"],
                "status": "sent",
                "issue_date": "2026-04-01",
                "notes": "Net terms",
                "items": [{"description": "Design", "quantity": 2, "unit_price": 150}],
            },
        )
        original_items = [(item["description"], item["quantity"], item["unit_price"]) for item in sent["items"]]
        original_total = sent["total"]
        code, body = self.client.request(
            "PUT",
            f"/invoices/{sent['id']}",
            {
                "status": "sent",
                "items": [{"description": "Changed", "quantity": 1, "unit_price": 10}],
            },
        )
        self.assertEqual(code, 400)
        self.assertIn("cannot be edited", str(body.get("error", "")).lower())
        locked = self.ok("GET", f"/invoices/{sent['id']}")
        self.assertEqual(
            [(item["description"], item["quantity"], item["unit_price"]) for item in locked["items"]],
            original_items,
        )

        paid = self.ok("POST", f"/invoices/{sent['id']}/payments")
        self.assertEqual(paid["status"], "paid")
        self.assertEqual(paid["total"], original_total)
        self.assertEqual(
            [(item["description"], item["quantity"], item["unit_price"]) for item in paid["items"]],
            original_items,
        )
        self.assertTrue(paid["journal_entry_id"])
        self.assertTrue(paid["payment_journal_entry_id"])
        self.assertEqual(len(self.ok("GET", "/reports/open-invoices")), 0)

        code, _ = self.client.request(
            "PUT",
            f"/invoices/{paid['id']}",
            {
                "status": "paid",
                "items": [{"description": "Changed again", "quantity": 9, "unit_price": 1}],
            },
        )
        self.assertEqual(code, 400)

    def test_journals_must_balance(self):
        accounts = self.ok("GET", "/accounts")
        cash = next(row for row in accounts if row["code"] == "1000")
        revenue = next(row for row in accounts if row["code"] == "4000")
        code, body = self.client.request(
            "POST",
            "/journals",
            {
                "memo": "Unbalanced",
                "lines": [
                    {"account_id": cash["id"], "debit": 10, "credit": 0},
                    {"account_id": revenue["id"], "debit": 0, "credit": 9},
                ],
            },
        )
        self.assertEqual(code, 400)
        self.assertIn("unbalanced", str(body.get("error", "")).lower())
        entry = self.ok(
            "POST",
            "/journals",
            {
                "memo": "Owner cash in",
                "lines": [
                    {"account_id": cash["id"], "debit": 25, "credit": 0},
                    {"account_id": revenue["id"], "debit": 0, "credit": 25},
                ],
            },
        )
        debits = sum(line["debit"] for line in entry["lines"])
        credits = sum(line["credit"] for line in entry["lines"])
        self.assertEqual(debits, credits)
        self.assertTrue(self.ok("GET", "/reports/journals-balanced")["journals_balanced"])

    def test_duplicate_chart_codes_rejected(self):
        code, body = self.client.request(
            "POST",
            "/accounts",
            {"code": "1000", "name": "Cash again", "account_type": "asset"},
        )
        self.assertEqual(code, 400)
        self.assertIn("code", str(body.get("error", "")).lower())

    def test_api_refuses_locked_posted_invoice_and_duplicate_account_number(self):
        first = self.ok("POST", "/customers", {"name": "Locked Co", "account_number": "3300"})
        code, body = self.client.request("POST", "/customers", {"name": "Other Co", "account_number": "3300"})
        self.assertEqual(code, 400)
        self.assertIn("account number", str(body.get("error", "")).lower())

        sent = self.ok(
            "POST",
            "/invoices",
            {
                "customer_id": first["id"],
                "status": "sent",
                "issue_date": "2026-05-01",
                "items": [{"description": "Posted work", "quantity": 1, "unit_price": 80}],
            },
        )
        code, body = self.client.request(
            "PUT",
            f"/invoices/{sent['id']}",
            {"items": [{"description": "Rewritten", "quantity": 3, "unit_price": 5}]},
        )
        self.assertEqual(code, 400)
        self.assertIn("cannot be edited", str(body.get("error", "")).lower())
        locked = self.ok("GET", f"/invoices/{sent['id']}")
        self.assertEqual(locked["items"][0]["description"], "Posted work")

    def test_desktop_owned_routes(self):
        health = self.ok("GET", "/health")
        self.assertEqual(health["store"], "sqlalchemy")
        customer = self.ok("POST", "/customers", {"name": "Work Co"})
        vendor = self.ok("POST", "/vendors", {"name": "Paper Co", "is_1099": True})
        self.assertEqual(vendor["name"], "Paper Co")
        self.assertEqual(len(self.ok("GET", "/vendors")), 1)

        product = self.ok("POST", "/products", {"name": "Retainer plan", "default_price": 500, "taxable": False})
        deal = self.ok(
            "POST",
            "/deals",
            {"customer_id": customer["id"], "name": "Website", "estimated_value": 500},
        )
        quote = self.ok(
            "POST",
            "/quotes",
            {
                "customer_id": customer["id"],
                "deal_id": deal["id"],
                "items": [{"product_id": product["id"], "description": "Retainer plan", "quantity": 1, "unit_price": 500}],
            },
        )
        self.assertEqual(quote["status"], "draft")

        work_log = self.ok(
            "POST",
            "/work-logs",
            {"customer_id": customer["id"], "description": "Kickoff", "hours": 1.5},
        )
        self.assertEqual(work_log["hours"], 1.5)

        member = self.ok("POST", "/work/members", {"name": "Alex", "bill_rate": 150, "cost_rate": 60})
        engagement = self.ok(
            "POST",
            "/work/engagements",
            {
                "customer_id": customer["id"],
                "name": "Monthly retainer",
                "engagement_type": "retainer",
                "monthly_amount": 500,
            },
        )
        receipt = self.ok(
            "POST",
            "/work/retainers/receipts",
            {"customer_id": customer["id"], "engagement_id": engagement["id"], "amount": 500},
        )
        self.assertEqual(receipt["deferred_balance"], 500)
        self.assertTrue(self.ok("GET", "/reports/journals-balanced")["journals_balanced"])

        contract = self.ok(
            "POST",
            "/contracts",
            {"customer_id": customer["id"], "type": "retainer", "value": 500},
        )
        self.assertEqual(contract["type"], "retainer")

        company = self.ok(
            "PUT",
            "/company",
            {
                "legal_name": "Versa Books LLC",
                "address_line1": "100 Main",
                "city": "Austin",
                "state": "TX",
            },
        )
        self.assertEqual(company["legal_name"], "Versa Books LLC")
        logo = self.ok(
            "PUT",
            "/company/logo",
            {
                "mimeType": "image/png",
                "base64": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
            },
        )
        self.assertTrue(logo["has_logo"])

        tax = self.ok("GET", "/tax")
        self.assertTrue(tax["calendar"])

        invoice = self.ok(
            "POST",
            "/invoices",
            {
                "customer_id": customer["id"],
                "status": "sent",
                "items": [{"description": "Posted work", "quantity": 1, "unit_price": 80}],
            },
        )
        pdf = self.ok("GET", f"/invoices/{invoice['id']}/pdf")
        self.assertTrue(pdf["base64"])
        self.assertEqual(pdf["kind"], "issued")
        again = self.ok("GET", f"/invoices/{invoice['id']}/pdf")
        self.assertEqual(again["sha256"], pdf["sha256"])

        exported = self.ok("GET", "/export/excel")
        self.assertTrue(exported["base64"])
        self.assertGreater(exported["byte_length"], 100)

        backup = self.ok("POST", "/backup", {"dest_dir": self.tmp.name})
        self.assertTrue(os.path.exists(backup["path"]))
        self.ok("POST", "/customers", {"name": "After backup"})
        self.assertEqual(self.ok("GET", "/reports/customer-count")["customer_count"], 2)
        restored = self.ok("POST", "/restore", {"path": backup["path"]})
        self.assertEqual(restored["path"], self.path)
        self.assertEqual(self.ok("GET", "/reports/customer-count")["customer_count"], 1)
        self.assertEqual(member["name"], "Alex")

    def test_desktop_client_routes(self):
        year = datetime.now(timezone.utc).year
        self.ok(
            "PUT",
            "/company",
            {
                "legal_name": "Versa Books LLC",
                "address_line1": "1 Main",
                "city": "Austin",
                "state": "TX",
                "require_complete": True,
            },
        )
        customer = self.ok("POST", "/customers", {"name": "Desktop Client LLC"})
        dashboard = self.ok("GET", f"/dashboard?year={year}")
        self.assertEqual(dashboard["year"], year)
        self.assertIn("profitAndLoss", dashboard)
        self.assertIn("crm", dashboard)
        pl = self.ok("GET", f"/reports/pl?year={year}")
        self.assertEqual(pl["year"], year)
        nxt = self.ok("GET", "/customers/next-account")
        self.assertTrue(nxt["account_number"])
        stages = self.ok("GET", "/crm/stages")
        self.assertEqual(stages[0]["id"], "lead")
        summary = self.ok("GET", f"/crm/summary?year={year}")
        self.assertIn("openDealCount", summary)
        matched = self.ok("POST", "/crm/match", {"name": "Desktop Client LLC"}, status=200)
        self.assertEqual(matched["customer"]["id"], customer["id"])
        imported = self.ok("POST", "/crm/import", {"rows": [{"Company": "Imported Co", "Email": "imported@example.com"}]}, status=200)
        self.assertEqual(imported["created"], 1)
        profit = self.ok("GET", f"/work/profitability?year={year}")
        self.assertIn("customers", profit)
        work = self.ok("GET", f"/work/customers/{customer['id']}?year={year}")
        self.assertEqual(work["customer_id"], customer["id"])
        sales = self.ok("GET", f"/tax/sales?year={year}")
        self.assertEqual(sales["year"], year)


if __name__ == "__main__":
    unittest.main()
