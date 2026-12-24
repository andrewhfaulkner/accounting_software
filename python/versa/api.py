"""HTTPS JSON API over the Versa Python core. Localhost only."""

from __future__ import annotations

import argparse
import json
import re
import ssl
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Optional
from urllib.parse import parse_qs, unquote, urlparse

from .books import Books
from .tls import LOOPBACK_HOSTS, default_cert_dir, generate_localhost_cert

MAX_BODY = 2_000_000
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
            return 200, {"ok": True, "https": True, "books": self.books_path}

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
        if method == "POST" and path == "/accounts":
            return 201, self.call(self.books.create_account, body or {})

        account_match = re.fullmatch(r"/accounts/(\d+)", path)
        if method == "PUT" and account_match:
            return 200, self.call(self.books.update_account, _int_id(account_match.group(1)), body or {})

        raise ApiError(404, "Not found")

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
            except ApiError as exc:
                self._send(exc.status, {"error": exc.message})
            except ValueError as exc:
                self._send(400, {"error": str(exc)})
            except Exception as exc:
                self._send(500, {"error": str(exc)})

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
    print(f"Versa API https://{args.host}:{args.port}", flush=True)
    print(f"Books {args.books}", flush=True)
    print(f"Certificate {cert}", flush=True)
    try:
        api.serve(cert, key, background=False)
    except KeyboardInterrupt:
        pass
    finally:
        api.close()


if __name__ == "__main__":
    main()
