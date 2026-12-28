"""HTTPS JSON API over the Versa Python core. Localhost only."""

from __future__ import annotations

import argparse
import json
import os
import re
import ssl
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Optional
from urllib.parse import parse_qs, unquote, urlparse

from .books import Books
from .tls import LOOPBACK_HOSTS, default_cert_dir, generate_localhost_cert

MAX_BODY = 8_000_000
DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 8443


class ApiError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status
        self.message = message


def _json_bytes(payload: Any) -> bytes:
    return json.dumps(payload, default=str).encode("utf-8")


def _query(parsed) -> dict[str, str]:
    values = parse_qs(parsed.query, keep_blank_values=True)
    return {key: (items[-1] if items else "") for key, items in values.items()}


def _int_id(raw: str) -> int:
    try:
        value = int(raw)
    except (TypeError, ValueError) as exc:
        raise ApiError(400, "Id must be an integer") from exc
    if value <= 0:
        raise ApiError(400, "Id must be an integer")
    return value


class LedgerApi:
    def __init__(self, books_path: str, host: str = DEFAULT_HOST, port: int = DEFAULT_PORT):
        if host not in LOOPBACK_HOSTS:
            raise ValueError("The Phase 2 API binds to localhost only")
        self.books_path = books_path
        self.host = host
        self.port = port
        self.lock = threading.Lock()
        self.books = Books.open(books_path, check_same_thread=False)
        self.httpd: Optional[ThreadingHTTPServer] = None
        self.thread: Optional[threading.Thread] = None

    def close(self) -> None:
        httpd = self.httpd
        self.httpd = None
        if httpd is not None:
            # shutdown() deadlocks if called from the serve_forever thread.
            if self.thread is not None:
                httpd.shutdown()
            httpd.server_close()
        if self.thread is not None:
            self.thread.join(timeout=5)
            self.thread = None
        self.books.close()

    def serve(self, certfile: str, keyfile: str, background: bool = False) -> ThreadingHTTPServer:
        handler = _make_handler(self)
        httpd = ThreadingHTTPServer((self.host, self.port), handler)
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        context.load_cert_chain(certfile=certfile, keyfile=keyfile)
        httpd.socket = context.wrap_socket(httpd.socket, server_side=True)
        self.httpd = httpd
        self.port = int(httpd.server_address[1])
        if background:
            self.thread = threading.Thread(target=httpd.serve_forever, name="versa-api", daemon=True)
            self.thread.start()
        else:
            httpd.serve_forever()
        return httpd

    def call(self, fn: Callable[..., Any], *args: Any, **kwargs: Any) -> Any:
        with self.lock:
            return fn(*args, **kwargs)

    def dispatch(self, method: str, path: str, query: dict[str, str], body: Optional[dict]) -> tuple[int, Any]:
        if method == "GET" and path == "/health":
            return 200, {
                "ok": True,
                "https": True,
                "books": self.books_path,
                "store": "sqlalchemy",
                "dialect": "sqlite",
            }

        if method == "GET" and path == "/reports":
            year = int(query["year"]) if query.get("year") else None
            return 200, {
                "customer_count": self.call(self.books.customer_count),
                "open_invoices": self.call(self.books.open_invoices),
                "trial_balance": self.call(self.books.trial_balance, year),
                "journals_balanced": self.call(self.books.journals_balanced),
            }
        if method == "GET" and path == "/reports/customer-count":
            return 200, {"customer_count": self.call(self.books.customer_count)}
        if method == "GET" and path == "/reports/open-invoices":
            return 200, self.call(self.books.open_invoices)
        if method == "GET" and path == "/reports/trial-balance":
            year = int(query["year"]) if query.get("year") else None
            return 200, self.call(self.books.trial_balance, year)
        if method == "GET" and path == "/reports/journals-balanced":
            return 200, {"journals_balanced": self.call(self.books.journals_balanced)}

        if method == "GET" and path == "/customers":
            return 200, self.call(self.books.list_customers, query.get("search", ""))
        if method == "POST" and path == "/customers":
            return 201, self.call(self.books.create_customer, body or {})
        if method == "POST" and path == "/customers/with-note":
            payload = dict(body or {})
            note = payload.pop("note", None)
            customer = {key: value for key, value in payload.items() if key != "note"}
            return 201, self.call(self.books.create_customer_with_note, customer, note)

        account_match = re.fullmatch(r"/customers/account/([^/]+)", path)
        if method == "GET" and account_match:
            found = self.call(self.books.get_customer_by_account_number, unquote(account_match.group(1)))
            if not found:
                raise ApiError(404, "Customer not found")
            return 200, found

        customer_notes = re.fullmatch(r"/customers/(\d+)/notes", path)
        if customer_notes:
            customer_id = _int_id(customer_notes.group(1))
            if method == "GET":
                self._require_customer(customer_id)
                rows = self.call(self.books.list_activities, customer_id=customer_id)
                return 200, rows
            if method == "POST":
                self._require_customer(customer_id)
                payload = dict(body or {})
                payload["customer_id"] = customer_id
                payload.setdefault("activity_type", "note")
                return 201, self.call(self.books.create_activity, payload)

        customer_match = re.fullmatch(r"/customers/(\d+)", path)
        if customer_match:
            customer_id = _int_id(customer_match.group(1))
            if method == "GET":
                found = self.call(self.books.get_customer, customer_id)
                if not found:
                    raise ApiError(404, "Customer not found")
                return 200, found
            if method == "PUT":
                return 200, self.call(self.books.update_customer, customer_id, body or {})
            if method == "DELETE":
                self._require_customer(customer_id)
                return 200, self.call(self.books.delete_customer, customer_id)

        if method == "GET" and path == "/notes":
            kwargs: dict[str, Any] = {}
            if query.get("customer_id"):
                kwargs["customer_id"] = _int_id(query["customer_id"])
            if query.get("deal_id"):
                kwargs["deal_id"] = _int_id(query["deal_id"])
            if query.get("open_only", "") in ("1", "true", "True"):
                kwargs["open_only"] = True
            if query.get("task_only", "") in ("1", "true", "True"):
                kwargs["task_only"] = True
            return 200, self.call(self.books.list_activities, **kwargs)
        if method == "POST" and path == "/notes":
            payload = dict(body or {})
            payload.setdefault("activity_type", "note")
            return 201, self.call(self.books.create_activity, payload)

        note_match = re.fullmatch(r"/notes/(\d+)", path)
        if note_match:
            note_id = _int_id(note_match.group(1))
            if method == "PUT":
                return 200, self.call(self.books.update_activity, note_id, body or {})
            if method == "DELETE":
                return 200, self.call(self.books.delete_activity, note_id)

        note_complete = re.fullmatch(r"/notes/(\d+)/complete", path)
        if method == "POST" and note_complete:
            return 200, self.call(self.books.complete_activity, _int_id(note_complete.group(1)))

        if method == "GET" and path == "/invoices":
            return 200, self.call(self.books.list_invoices, query.get("status", ""), query.get("search", ""))
        if method == "POST" and path == "/invoices":
            return 201, self.call(self.books.create_invoice, body or {})

        invoice_pay = re.fullmatch(r"/invoices/(\d+)/payments", path)
        if method == "POST" and invoice_pay:
            return 200, self.call(self.books.pay_invoice, _int_id(invoice_pay.group(1)))

        invoice_match = re.fullmatch(r"/invoices/(\d+)", path)
        if invoice_match:
            invoice_id = _int_id(invoice_match.group(1))
            if method == "GET":
                found = self.call(self.books.get_invoice, invoice_id)
                if not found:
                    raise ApiError(404, "Invoice not found")
                return 200, found
            if method == "PUT":
                return 200, self.call(self.books.update_invoice, invoice_id, body or {})
            if method == "DELETE":
                existing = self.call(self.books.get_invoice, invoice_id)
                if not existing:
                    raise ApiError(404, "Invoice not found")
                return 200, self.call(self.books.delete_invoice, invoice_id)

        if method == "GET" and path == "/expenses":
            return 200, self.call(self.books.list_expenses, query.get("search", ""), query.get("account_id", ""))
        if method == "POST" and path == "/expenses":
            return 201, self.call(self.books.create_expense, body or {})

        expense_match = re.fullmatch(r"/expenses/(\d+)", path)
        if expense_match:
            expense_id = _int_id(expense_match.group(1))
            if method == "GET":
                found = self.call(self.books.get_expense, expense_id)
                if not found:
                    raise ApiError(404, "Expense not found")
                return 200, found
            if method == "PUT":
                return 200, self.call(self.books.update_expense, expense_id, body or {})
            if method == "DELETE":
                existing = self.call(self.books.get_expense, expense_id)
                if not existing:
                    raise ApiError(404, "Expense not found")
                return 200, self.call(self.books.delete_expense, expense_id)

        if method == "GET" and path == "/journals":
            return 200, self.call(
                self.books.list_journal_entries, query.get("from", ""), query.get("to", "")
            )
        if method == "POST" and path == "/journals":
            return 201, self.call(self.books.create_journal_entry, body or {})

        journal_match = re.fullmatch(r"/journals/(\d+)", path)
        if method == "GET" and journal_match:
            found = self.call(self.books.get_journal_entry, _int_id(journal_match.group(1)))
            if not found:
                raise ApiError(404, "Journal entry not found")
            return 200, found

        if method == "GET" and path == "/accounts":
            active_only = query.get("active_only", "1") not in ("0", "false", "False")
            return 200, self.call(self.books.list_accounts, active_only)

        extra_desktop = self._dispatch_desktop_client(method, path, query, body)
        if extra_desktop is not None:
            return extra_desktop
        if method == "POST" and path == "/accounts":
            return 201, self.call(self.books.create_account, body or {})

        account_match = re.fullmatch(r"/accounts/(\d+)", path)
        if method == "PUT" and account_match:
            return 200, self.call(self.books.update_account, _int_id(account_match.group(1)), body or {})

        extra = self._dispatch_desktop(method, path, query, body)
        if extra is not None:
            return extra

        raise ApiError(404, "Not found")

    def _dispatch_desktop(
        self, method: str, path: str, query: dict[str, str], body: Optional[dict]
    ) -> Optional[tuple[int, Any]]:
        if method == "GET" and path == "/vendors":
            return 200, self.call(self.books.list_vendors, query.get("search", ""))
        if method == "POST" and path == "/vendors":
            return 201, self.call(self.books.create_vendor, body or {})
        if method == "GET" and path == "/vendors/1099":
            year = int(query["year"]) if query.get("year") else None
            return 200, self.call(self.books.vendor_pay_totals, year)
        vendor_match = re.fullmatch(r"/vendors/(\d+)", path)
        if vendor_match:
            vendor_id = _int_id(vendor_match.group(1))
            if method == "GET":
                found = self.call(self.books.get_vendor, vendor_id)
                if not found:
                    raise ApiError(404, "Vendor not found")
                return 200, found
            if method == "PUT":
                return 200, self.call(self.books.update_vendor, vendor_id, body or {})
            if method == "DELETE":
                found = self.call(self.books.get_vendor, vendor_id)
                if not found:
                    raise ApiError(404, "Vendor not found")
                return 200, self.call(self.books.delete_vendor, vendor_id)

        if method == "GET" and path == "/products":
            active_only = query.get("active_only", "") in ("1", "true", "True")
            return 200, self.call(self.books.list_products, query.get("search", ""), active_only)
        if method == "POST" and path == "/products":
            return 201, self.call(self.books.create_product, body or {})
        product_match = re.fullmatch(r"/products/(\d+)", path)
        if product_match:
            product_id = _int_id(product_match.group(1))
            if method == "GET":
                found = self.call(self.books.get_product, product_id)
                if not found:
                    raise ApiError(404, "Product not found")
                return 200, found
            if method == "PUT":
                return 200, self.call(self.books.update_product, product_id, body or {})
            if method == "DELETE":
                found = self.call(self.books.get_product, product_id)
                if not found:
                    raise ApiError(404, "Product not found")
                return 200, self.call(self.books.delete_product, product_id)

        if method == "GET" and path == "/deals":
            return 200, self.call(
                self.books.list_deals, query.get("search", ""), query.get("stage", ""), query.get("customer_id", "")
            )
        if method == "POST" and path == "/deals":
            return 201, self.call(self.books.create_deal, body or {})
        deal_convert = re.fullmatch(r"/deals/(\d+)/convert", path)
        if method == "POST" and deal_convert:
            return 200, self.call(self.books.convert_deal_to_invoice, _int_id(deal_convert.group(1)))
        deal_match = re.fullmatch(r"/deals/(\d+)", path)
        if deal_match:
            deal_id = _int_id(deal_match.group(1))
            if method == "GET":
                found = self.call(self.books.get_deal, deal_id)
                if not found:
                    raise ApiError(404, "Deal not found")
                return 200, found
            if method == "PUT":
                return 200, self.call(self.books.update_deal, deal_id, body or {})
            if method == "DELETE":
                found = self.call(self.books.get_deal, deal_id)
                if not found:
                    raise ApiError(404, "Deal not found")
                return 200, self.call(self.books.delete_deal, deal_id)

        if method == "GET" and path == "/quotes":
            return 200, self.call(self.books.list_quotes, query.get("deal_id", ""), query.get("customer_id", ""))
        if method == "POST" and path == "/quotes":
            return 201, self.call(self.books.create_quote, body or {})
        quote_accept = re.fullmatch(r"/quotes/(\d+)/accept", path)
        if method == "POST" and quote_accept:
            return 200, self.call(self.books.accept_quote, _int_id(quote_accept.group(1)))
        quote_decline = re.fullmatch(r"/quotes/(\d+)/decline", path)
        if method == "POST" and quote_decline:
            return 200, self.call(self.books.decline_quote, _int_id(quote_decline.group(1)))
        quote_match = re.fullmatch(r"/quotes/(\d+)", path)
        if quote_match:
            quote_id = _int_id(quote_match.group(1))
            if method == "GET":
                found = self.call(self.books.get_quote, quote_id)
                if not found:
                    raise ApiError(404, "Quote not found")
                return 200, found
            if method == "PUT":
                return 200, self.call(self.books.update_quote, quote_id, body or {})

        if method == "GET" and path == "/work-logs":
            return 200, self.call(self.books.list_work_logs, query.get("customer_id", ""))
        if method == "POST" and path == "/work-logs":
            return 201, self.call(self.books.create_work_log, body or {})
        work_log_match = re.fullmatch(r"/work-logs/(\d+)", path)
        if method == "DELETE" and work_log_match:
            return 200, self.call(self.books.delete_work_log, _int_id(work_log_match.group(1)))

        if method == "GET" and path == "/work/members":
            return 200, self.call(self.books.list_members, query.get("active_only", "") in ("1", "true", "True"))
        if method == "POST" and path == "/work/members":
            return 201, self.call(self.books.create_member, body or {})
        member_match = re.fullmatch(r"/work/members/(\d+)", path)
        if member_match:
            member_id = _int_id(member_match.group(1))
            if method == "GET":
                found = self.call(self.books.get_member, member_id)
                if not found:
                    raise ApiError(404, "Team member not found")
                return 200, found
            if method == "PUT":
                return 200, self.call(self.books.update_member, member_id, body or {})
            if method == "DELETE":
                return 200, self.call(self.books.delete_member, member_id)

        if method == "GET" and path == "/work/engagements":
            return 200, self.call(
                self.books.list_engagements,
                search=query.get("search", ""),
                customer_id=query.get("customer_id", ""),
                status=query.get("status", ""),
                engagement_type=query.get("engagement_type", ""),
            )
        if method == "POST" and path == "/work/engagements":
            return 201, self.call(self.books.create_engagement, body or {})
        engagement_match = re.fullmatch(r"/work/engagements/(\d+)", path)
        if engagement_match:
            engagement_id = _int_id(engagement_match.group(1))
            if method == "GET":
                found = self.call(self.books.get_engagement, engagement_id)
                if not found:
                    raise ApiError(404, "Engagement not found")
                return 200, found
            if method == "PUT":
                return 200, self.call(self.books.update_engagement, engagement_id, body or {})
            if method == "DELETE":
                return 200, self.call(self.books.delete_engagement, engagement_id)

        if method == "GET" and path == "/work/tasks":
            return 200, self.call(
                self.books.list_tasks,
                engagement_id=query.get("engagement_id", ""),
                customer_id=query.get("customer_id", ""),
            )
        if method == "POST" and path == "/work/tasks":
            return 201, self.call(self.books.create_task, body or {})
        task_match = re.fullmatch(r"/work/tasks/(\d+)", path)
        if task_match:
            task_id = _int_id(task_match.group(1))
            if method == "PUT":
                return 200, self.call(self.books.update_task, task_id, body or {})
            if method == "DELETE":
                return 200, self.call(self.books.delete_task, task_id)

        if method == "GET" and path == "/work/time":
            return 200, self.call(
                self.books.list_time,
                customer_id=query.get("customer_id", ""),
                engagement_id=query.get("engagement_id", ""),
                status=query.get("status", ""),
                search=query.get("search", ""),
                unbilled=query.get("unbilled", "") in ("1", "true", "True"),
            )
        if method == "POST" and path == "/work/time":
            return 201, self.call(self.books.create_time, body or {})
        if method == "POST" and path == "/work/time/approve":
            return 200, self.call(self.books.approve_time, body or {})
        if method == "POST" and path == "/work/time/start":
            return 201, self.call(self.books.start_timer, body or {})
        if method == "GET" and path == "/work/time/running":
            return 200, self.call(self.books.running_timer)
        time_stop = re.fullmatch(r"/work/time/(\d+)/stop", path)
        if method == "POST" and time_stop:
            return 200, self.call(self.books.stop_timer, _int_id(time_stop.group(1)))
        time_match = re.fullmatch(r"/work/time/(\d+)", path)
        if time_match:
            time_id = _int_id(time_match.group(1))
            if method == "PUT":
                return 200, self.call(self.books.update_time, time_id, body or {})
            if method == "DELETE":
                return 200, self.call(self.books.delete_time, time_id)

        if method == "POST" and path == "/work/retainers/receipts":
            return 201, self.call(self.books.record_retainer_receipt, body or {})
        if method == "POST" and path == "/work/retainers/recognitions":
            return 201, self.call(self.books.recognize_retainer, body or {})
        if method == "POST" and path == "/work/passthrough":
            return 201, self.call(self.books.record_pass_through, body or {})
        if method == "POST" and path == "/work/invoices":
            return 201, self.call(self.books.draft_work_invoice, body or {})
        if method == "GET" and path == "/work/profitability":
            year = int(query["year"]) if query.get("year") else None
            return 200, self.call(self.books.work_profitability, year)

        if method == "GET" and path == "/contracts":
            return 200, self.call(
                self.books.list_contracts,
                customer_id=query.get("customer_id", ""),
                deal_id=query.get("deal_id", ""),
            )
        if method == "POST" and path == "/contracts":
            return 201, self.call(self.books.create_contract, body or {})
        if method == "GET" and path == "/contracts/reminders":
            return 200, self.call(self.books.list_contract_reminders)
        reminder_match = re.fullmatch(r"/contracts/reminders/(\d+)/dismiss", path)
        if method == "POST" and reminder_match:
            return 200, self.call(self.books.dismiss_contract_reminder, _int_id(reminder_match.group(1)))
        contract_status = re.fullmatch(r"/contracts/(\d+)/status", path)
        if method == "POST" and contract_status:
            payload = body or {}
            return 200, self.call(
                self.books.set_contract_status, _int_id(contract_status.group(1)), payload.get("status") or ""
            )
        contract_pdf = re.fullmatch(r"/contracts/(\d+)/pdf", path)
        if method == "GET" and contract_pdf:
            return 200, self.call(self.books.contract_summary_pdf, _int_id(contract_pdf.group(1)))
        contract_match = re.fullmatch(r"/contracts/(\d+)", path)
        if contract_match:
            contract_id = _int_id(contract_match.group(1))
            if method == "GET":
                found = self.call(self.books.get_contract, contract_id)
                if not found:
                    raise ApiError(404, "Contract not found")
                return 200, found
            if method == "PUT":
                return 200, self.call(self.books.update_contract, contract_id, body or {})
            if method == "DELETE":
                return 200, self.call(self.books.delete_contract, contract_id)

        invoice_pdf = re.fullmatch(r"/invoices/(\d+)/pdf", path)
        if method == "GET" and invoice_pdf:
            return 200, self.call(self.books.invoice_pdf, _int_id(invoice_pdf.group(1)))

        if method == "GET" and path == "/company":
            return 200, self.call(self.books.get_company_profile)
        if method == "PUT" and path == "/company":
            return 200, self.call(self.books.update_company_profile, body or {})
        if method == "PUT" and path == "/company/logo":
            return 200, self.call(self.books.set_company_logo, body or {})
        if method == "DELETE" and path == "/company/logo":
            return 200, self.call(self.books.clear_company_logo)

        if method == "GET" and path == "/tax":
            year = int(query["year"]) if query.get("year") else None
            return 200, self.call(self.books.get_tax_accounting, year)
        tax_item = re.fullmatch(r"/tax/compliance/(\d+)", path)
        if method == "PUT" and tax_item:
            payload = body or {}
            return 200, self.call(self.books.update_compliance_item, _int_id(tax_item.group(1)), payload.get("status") or "")

        if method == "GET" and path == "/export/excel":
            return 200, self.call(self.books.export_excel)

        if method == "GET" and path == "/backup":
            from .backup import backup_state

            return 200, self.call(backup_state, self.books.conn)
        if method == "POST" and path == "/backup":
            payload = body or {}
            return 200, self.call(self.books.backup_now, payload.get("dest_dir") or "")
        if method == "POST" and path == "/restore":
            payload = body or {}
            path_value = payload.get("path") or ""
            if not path_value:
                raise ApiError(400, "Backup path is required")
            return 200, self.call(self.books.restore_from, path_value)

        return None

    def _dispatch_desktop_client(
        self, method: str, path: str, query: dict[str, str], body: Optional[dict]
    ) -> Optional[tuple[int, Any]]:
        if method == "GET" and path == "/dashboard":
            year = int(query["year"]) if query.get("year") else None
            return 200, self.call(self.books.dashboard, year)
        if method == "GET" and path == "/reports/pl":
            year = int(query["year"]) if query.get("year") else None
            return 200, self.call(self.books.profit_and_loss, year)
        if method == "GET" and path == "/reports/bs":
            return 200, self.call(self.books.balance_sheet, query.get("as_of", ""))
        if method == "GET" and path == "/reports/cf":
            year = int(query["year"]) if query.get("year") else None
            return 200, self.call(self.books.cash_flow_simple, year)
        if method == "GET" and path == "/audit":
            limit = int(query["limit"]) if query.get("limit") else 100
            return 200, self.call(self.books.list_audit_events, limit)
        if method == "GET" and path == "/customers/next-account":
            return 200, {"account_number": self.call(self.books.next_customer_account_number)}
        if method == "GET" and path == "/crm/stages":
            from .crm import DEAL_STAGES

            return 200, DEAL_STAGES
        if method == "GET" and path == "/crm/summary":
            year = int(query["year"]) if query.get("year") else None
            return 200, self.call(self.books.crm_summary, year)
        if method == "POST" and path == "/crm/match":
            return 200, self.call(self.books.match_customer, body or {})
        if method == "GET" and path == "/crm/duplicates":
            return 200, self.call(self.books.find_duplicate_customers)
        if method == "POST" and path == "/crm/import":
            payload = body or {}
            rows = payload.get("rows")
            if not isinstance(rows, list):
                raise ApiError(400, "Import rows are required")
            return 200, self.call(self.books.import_customers, rows)
        work_customer = re.fullmatch(r"/work/customers/(\d+)", path)
        if method == "GET" and work_customer:
            year = int(query["year"]) if query.get("year") else None
            return 200, self.call(self.books.customer_work, _int_id(work_customer.group(1)), year)
        if method == "PUT" and path == "/tax/profile":
            return 200, self.call(self.books.update_entity_profile, body or {})
        if method == "GET" and path == "/tax/sales":
            year = int(query["year"]) if query.get("year") else None
            return 200, self.call(self.books.sales_tax_summary, year)
        if method == "POST" and path == "/tax/preview":
            payload = body or {}
            return 200, self.call(
                self.books.franchise_preview,
                payload.get("revenue") or 0,
                payload.get("cogs") or 0,
                payload.get("compensation") or 0,
            )
        if method == "GET" and path == "/settings/links":
            return 200, self.call(self.books.list_linked_databases)
        if method == "POST" and path == "/settings/links":
            return 201, self.call(self.books.link_database, body or {})
        if method == "POST" and path == "/settings/links/backup-all":
            return 200, self.call(self.books.backup_all_linked_databases)
        link_backup = re.fullmatch(r"/settings/links/(\d+)/backup", path)
        if method == "POST" and link_backup:
            return 200, self.call(self.books.backup_linked_database, _int_id(link_backup.group(1)))
        link_mark = re.fullmatch(r"/settings/links/(\d+)/connection", path)
        if method == "POST" and link_mark:
            return 200, self.call(self.books.mark_linked_connection, _int_id(link_mark.group(1)), body or {})
        link_match = re.fullmatch(r"/settings/links/(\d+)", path)
        if link_match:
            link_id = _int_id(link_match.group(1))
            if method == "GET":
                found = self.call(self.books.linked_database_row, link_id)
                if not found:
                    raise ApiError(404, "Linked database not found")
                return 200, found
            if method == "DELETE":
                return 200, self.call(self.books.unlink_database, link_id)
        if method == "PUT" and path == "/settings/backup/remote":
            return 200, self.call(self.books.set_remote_meta, body or {})
        if method == "PUT" and path == "/settings/backup/azure":
            return 200, self.call(self.books.set_azure_settings, body or {})
        if method == "PUT" and path == "/settings/backup/personal":
            return 200, self.call(self.books.set_personal_backup, body or {})
        if method == "POST" and path == "/settings/backup/record":
            return 200, self.call(self.books.record_backup_result, body or {})
        return None

    def _require_customer(self, customer_id: int) -> dict:
        found = self.call(self.books.get_customer, customer_id)
        if not found:
            raise ApiError(404, "Customer not found")
        return found


def _read_body(handler: BaseHTTPRequestHandler) -> Optional[dict]:
    length = int(handler.headers.get("Content-Length") or 0)
    if length > MAX_BODY:
        raise ApiError(400, "Request body too large")
    if length <= 0:
        return {}
    raw = handler.rfile.read(length)
    if not raw:
        return {}
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ApiError(400, "JSON body required") from exc
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise ApiError(400, "JSON object required")
    return data


def _host_ok(handler: BaseHTTPRequestHandler) -> bool:
    host = (handler.headers.get("Host") or "").split(":")[0].strip().lower()
    return host in LOOPBACK_HOSTS or host == ""


def _make_handler(api: LedgerApi):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            return

        def do_GET(self) -> None:
            self._handle("GET")

        def do_POST(self) -> None:
            self._handle("POST")

        def do_PUT(self) -> None:
            self._handle("PUT")

        def do_DELETE(self) -> None:
            self._handle("DELETE")

        def _handle(self, method: str) -> None:
            try:
                if not _host_ok(self):
                    raise ApiError(403, "This API accepts localhost only")
                parsed = urlparse(self.path)
                path = parsed.path.rstrip("/") or "/"
                body = _read_body(self) if method in ("POST", "PUT") else None
                status, payload = api.dispatch(method, path, _query(parsed), body)
                self._send(status, payload)
                self._access_log(method, path, status)
            except ApiError as exc:
                self._send(exc.status, {"error": exc.message})
                self._access_log(method, path, exc.status)
            except ValueError as exc:
                self._send(400, {"error": str(exc)})
                self._access_log(method, path, 400)
            except Exception as exc:
                self._send(500, {"error": str(exc)})
                self._access_log(method, path, 500)

        def _access_log(self, method: str, path: str, status: int) -> None:
            log_path = os.environ.get("VERSA_API_ACCESS_LOG") or ""
            if not log_path:
                return
            try:
                with open(log_path, "a", encoding="utf-8") as handle:
                    handle.write(f"{method} {path} {status}\n")
            except OSError:
                return

        def _send(self, status: int, payload: Any) -> None:
            data = _json_bytes(payload)
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

    return Handler


def main() -> None:
    parser = argparse.ArgumentParser(description="Versa localhost HTTPS ledger API")
    parser.add_argument("books", help="Path to a Versa SQLite books file")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    parser.add_argument("--cert", default="")
    parser.add_argument("--key", default="")
    parser.add_argument("--cert-dir", default="")
    args = parser.parse_args()
    cert = args.cert
    key = args.key
    if not cert or not key:
        directory = args.cert_dir or default_cert_dir()
        cert, key = generate_localhost_cert(directory)
    api = LedgerApi(args.books, host=args.host, port=args.port)
    try:
        api.serve(cert, key, background=True)
        print(f"Versa API https://{args.host}:{api.port}", flush=True)
        print(f"Books {args.books}", flush=True)
        print(f"Certificate {cert}", flush=True)
        if api.thread is not None:
            api.thread.join()
    except KeyboardInterrupt:
        pass
    finally:
        api.close()


if __name__ == "__main__":
    main()
