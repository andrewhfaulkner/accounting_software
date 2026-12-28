"""Open a Versa SQLite books file through the Python core."""

from __future__ import annotations

from typing import Any, Optional

from . import (
    accounts,
    backup,
    company,
    contracts,
    crm,
    customers,
    expenses,
    export,
    invoices,
    journal,
    pdf,
    reports,
    settings,
    tax,
    vendors,
    work,
    work_logs,
)
from .migrate import migrate
from .store import open_books_connection


class Books:
    def __init__(self, path: str, conn: Any):
        self.path = path
        self.conn = conn
        self.session = getattr(conn, "session", None)
        self.engine = getattr(conn, "engine", None)

    @classmethod
    def open(cls, path: str, *, check_same_thread: bool = True) -> "Books":
        migrate(path)
        return cls(path, open_books_connection(path, check_same_thread=check_same_thread))

    def close(self) -> None:
        self.conn.close()

    def reopen(self, *, check_same_thread: bool = True) -> None:
        self.close()
        migrate(self.path)
        opened = open_books_connection(self.path, check_same_thread=check_same_thread)
        self.conn = opened
        self.session = opened.session
        self.engine = opened.engine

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

    def get_company_profile(self) -> dict:
        return company.get_company_profile(self.conn)

    def update_company_profile(self, payload: dict) -> dict:
        saved = company.update_company_profile(self.conn, payload)
        tax.sync_compliance_calendar(self.conn, saved.get("tax_year"))
        return company.get_company_profile(self.conn)

    def set_company_logo(self, payload: dict) -> dict:
        return company.set_company_logo(self.conn, payload)

    def clear_company_logo(self) -> dict:
        return company.clear_company_logo(self.conn)

    def list_vendors(self, search: str = "") -> list:
        return vendors.list_vendors(self.conn, search)

    def get_vendor(self, vendor_id: int):
        return vendors.get_vendor(self.conn, vendor_id)

    def update_vendor(self, vendor_id: int, payload: dict) -> dict:
        return vendors.update_vendor(self.conn, vendor_id, payload)

    def delete_vendor(self, vendor_id: int) -> dict:
        return vendors.delete_vendor(self.conn, vendor_id)

    def vendor_pay_totals(self, year=None) -> list:
        return vendors.vendor_pay_totals(self.conn, year)

    def list_products(self, search: str = "", active_only: bool = False) -> list:
        return crm.list_products(self.conn, search, active_only)

    def get_product(self, product_id: int):
        return crm.get_product(self.conn, product_id)

    def update_product(self, product_id: int, payload: dict) -> dict:
        return crm.update_product(self.conn, product_id, payload)

    def delete_product(self, product_id: int) -> dict:
        return crm.delete_product(self.conn, product_id)

    def list_deals(self, search: str = "", stage: str = "", customer_id: Any = "") -> list:
        return crm.list_deals(self.conn, search, stage, customer_id)

    def get_deal(self, deal_id: int):
        return crm.get_deal(self.conn, deal_id)

    def delete_deal(self, deal_id: int) -> dict:
        return crm.delete_deal(self.conn, deal_id)

    def convert_deal_to_invoice(self, deal_id: int) -> dict:
        converted = crm.convert_deal_to_invoice(self.conn, deal_id)
        work.ensure_from_won_source(self.conn, converted.get("deal") or {})
        return converted

    def list_quotes(self, deal_id: Any = "", customer_id: Any = "") -> list:
        return crm.list_quotes(self.conn, deal_id, customer_id)

    def get_quote(self, quote_id: int):
        return crm.get_quote(self.conn, quote_id)

    def update_quote(self, quote_id: int, payload: dict) -> dict:
        return crm.update_quote(self.conn, quote_id, payload)

    def decline_quote(self, quote_id: int) -> dict:
        return crm.decline_quote(self.conn, quote_id)

    def list_work_logs(self, customer_id: Any = "") -> list:
        return work_logs.list_work_logs(self.conn, customer_id)

    def create_work_log(self, payload: dict) -> dict:
        return work_logs.create_work_log(self.conn, payload)

    def delete_work_log(self, work_log_id: int) -> dict:
        return work_logs.delete_work_log(self.conn, work_log_id)

    def list_members(self, active_only: bool = False) -> list:
        return work.list_members(self.conn, active_only)

    def get_member(self, member_id: int):
        return work.get_member(self.conn, member_id)

    def create_member(self, payload: dict) -> dict:
        return work.create_member(self.conn, payload)

    def update_member(self, member_id: int, payload: dict) -> dict:
        return work.update_member(self.conn, member_id, payload)

    def delete_member(self, member_id: int) -> dict:
        return work.delete_member(self.conn, member_id)

    def list_engagements(self, **kwargs: Any) -> list:
        return work.list_engagements(self.conn, **kwargs)

    def get_engagement(self, engagement_id: int):
        return work.get_engagement(self.conn, engagement_id)

    def create_engagement(self, payload: dict) -> dict:
        return work.create_engagement(self.conn, payload)

    def update_engagement(self, engagement_id: int, payload: dict) -> dict:
        return work.update_engagement(self.conn, engagement_id, payload)

    def delete_engagement(self, engagement_id: int) -> dict:
        return work.delete_engagement(self.conn, engagement_id)

    def list_tasks(self, **kwargs: Any) -> list:
        return work.list_tasks(self.conn, **kwargs)

    def create_task(self, payload: dict) -> dict:
        return work.create_task(self.conn, payload)

    def update_task(self, task_id: int, payload: dict) -> dict:
        return work.update_task(self.conn, task_id, payload)

    def delete_task(self, task_id: int) -> dict:
        return work.delete_task(self.conn, task_id)

    def list_time(self, **kwargs: Any) -> list:
        return work.list_time(self.conn, **kwargs)

    def create_time(self, payload: dict) -> dict:
        return work.create_time(self.conn, payload)

    def update_time(self, time_id: int, payload: dict) -> dict:
        return work.update_time(self.conn, time_id, payload)

    def approve_time(self, payload: dict) -> dict:
        return work.approve_time(self.conn, payload)

    def delete_time(self, time_id: int) -> dict:
        return work.delete_time(self.conn, time_id)

    def start_timer(self, payload: dict) -> dict:
        return work.start_timer(self.conn, payload)

    def stop_timer(self, time_id: Any = None) -> dict:
        return work.stop_timer(self.conn, time_id)

    def running_timer(self):
        return work.running_timer(self.conn)

    def record_retainer_receipt(self, payload: dict) -> dict:
        return work.record_retainer_receipt(self.conn, payload)

    def recognize_retainer(self, payload: dict) -> dict:
        return work.recognize_retainer(self.conn, payload)

    def record_pass_through(self, payload: dict) -> dict:
        return work.record_pass_through(self.conn, payload)

    def draft_work_invoice(self, payload: dict) -> dict:
        return work.draft_work_invoice(self.conn, payload)

    def work_profitability(self, year=None) -> dict:
        return work.profitability(self.conn, year)

    def list_contracts(self, **kwargs: Any) -> list:
        return contracts.list_contracts(self.conn, **kwargs)

    def get_contract(self, contract_id: int):
        return contracts.get_contract(self.conn, contract_id)

    def create_contract(self, payload: dict) -> dict:
        return contracts.create_contract(self.conn, payload)

    def update_contract(self, contract_id: int, payload: dict) -> dict:
        return contracts.update_contract(self.conn, contract_id, payload)

    def set_contract_status(self, contract_id: int, status: str) -> dict:
        return contracts.set_contract_status(self.conn, contract_id, status)

    def delete_contract(self, contract_id: int) -> dict:
        return contracts.delete_contract(self.conn, contract_id)

    def list_contract_reminders(self) -> list:
        return contracts.list_reminders(self.conn)

    def dismiss_contract_reminder(self, reminder_id: int) -> dict:
        return contracts.dismiss_reminder(self.conn, reminder_id)

    def contract_summary_pdf(self, contract_id: int) -> dict:
        return contracts.summary_pdf(self.conn, contract_id)

    def invoice_pdf(self, invoice_id: int) -> dict:
        return pdf.generate_invoice_pdf(self.conn, invoice_id)

    def get_tax_accounting(self, year=None) -> dict:
        return tax.get_tax_accounting(self.conn, year)

    def update_compliance_item(self, item_id: int, status: str) -> dict:
        return tax.update_compliance_item(self.conn, item_id, status)

    def export_excel(self) -> dict:
        return export.export_excel(self)

    def backup_now(self, dest_dir: str = "") -> dict:
        self.conn.commit()
        return backup.backup_now(self.conn, self.path, dest_dir)

    def restore_from(self, file_path: str) -> dict:
        self.close()
        result = backup.restore_books(self.path, file_path)
        self.reopen(check_same_thread=False)
        return result

    def dashboard(self, year=None) -> dict:
        return reports.dashboard(self.conn, year)

    def profit_and_loss(self, year=None) -> dict:
        return reports.profit_and_loss(self.conn, year)

    def balance_sheet(self, as_of: str = "") -> dict:
        return reports.balance_sheet(self.conn, as_of)

    def cash_flow_simple(self, year=None) -> dict:
        return reports.cash_flow_simple(self.conn, year)

    def list_audit_events(self, limit: int = 100) -> list:
        return reports.list_audit_events(self.conn, limit)

    def next_customer_account_number(self) -> str:
        return customers.next_customer_account_number(self.conn)

    def crm_summary(self, year=None) -> dict:
        return crm.crm_summary(self.conn, year)

    def match_customer(self, payload: dict | None = None) -> dict | None:
        payload = payload or {}
        return crm.match_customer(
            self.conn,
            payload.get("external_crm_id") or "",
            payload.get("email") or "",
            payload.get("name") or "",
        )

    def find_duplicate_customers(self) -> list:
        return crm.find_duplicate_customers(self.conn)

    def import_customers(self, rows: list) -> dict:
        return crm.import_customers(self.conn, rows)

    def customer_work(self, customer_id: int, year=None) -> dict:
        return work.customer_work(self.conn, customer_id, year)

    def update_entity_profile(self, payload: dict) -> dict:
        company.update_company_profile(self.conn, payload)
        tax.sync_compliance_calendar(self.conn, payload.get("tax_year"))
        return tax.get_tax_accounting(self.conn, payload.get("tax_year"))

    def sales_tax_summary(self, year=None) -> dict:
        return tax.sales_tax_summary(self.conn, year)

    def franchise_preview(self, revenue=0, cogs=0, compensation=0) -> dict:
        return tax.franchise_calculator(revenue, cogs, compensation)

    def list_linked_databases(self) -> list:
        return settings.list_linked_databases(self.conn)

    def linked_database_row(self, link_id: int):
        return settings.linked_database_row(self.conn, link_id)

    def link_database(self, payload: dict) -> dict:
        return settings.link_database(self.conn, self.path, payload)

    def mark_linked_connection(self, link_id: int, payload: dict) -> dict:
        return settings.mark_linked_connection(self.conn, self.path, link_id, payload)

    def unlink_database(self, link_id: int) -> dict:
        return settings.unlink_database(self.conn, link_id)

    def backup_linked_database(self, link_id: int) -> dict:
        self.conn.commit()
        return settings.backup_linked_database(self.conn, self.path, link_id)

    def backup_all_linked_databases(self) -> list:
        self.conn.commit()
        return settings.backup_all_linked_databases(self.conn, self.path)

    def set_remote_meta(self, payload: dict) -> dict:
        return settings.set_remote_meta(self.conn, payload)

    def set_azure_settings(self, payload: dict) -> dict:
        return settings.set_azure_settings(self.conn, payload)

    def set_personal_backup(self, payload: dict) -> dict:
        return settings.set_personal_backup(self.conn, payload)

    def record_backup_result(self, payload: dict) -> dict:
        return settings.record_backup_result(self.conn, payload)
