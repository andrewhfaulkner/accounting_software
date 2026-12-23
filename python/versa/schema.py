"""Current Versa SQLite schema, matching the Electron migrate path."""

from __future__ import annotations

import sqlite3

from .db import (
    column_names,
    current_year,
    ensure_column,
    last_id,
    normalize_customer_name,
    query_all,
)

SALES_TAX_STATE_RATE = 0.0625

CHART_SEED = [
    ("1000", "Cash", "asset", "balance_sheet", None),
    ("1100", "Accounts Receivable", "asset", "balance_sheet", None),
    ("1200", "Inventory", "asset", "balance_sheet", None),
    ("2000", "Accounts Payable", "liability", "balance_sheet", None),
    ("2100", "Sales Tax Payable", "liability", "balance_sheet", None),
    ("2300", "Deferred Revenue", "liability", "balance_sheet", None),
    ("3000", "Owner Equity", "equity", "balance_sheet", None),
    ("3100", "Owner Draws", "equity", "balance_sheet", None),
    ("4000", "Sales / Service Revenue", "income", "schedule_c_1", None),
    ("4100", "Other Income", "income", "schedule_c_6", None),
    ("5000", "Cost of Goods Sold", "cogs", "schedule_c_4", None),
    ("6000", "Advertising", "expense", "schedule_c_8", None),
    ("6100", "Office Expense", "expense", "schedule_c_18", None),
    ("6200", "Software & Subscriptions", "expense", "schedule_c_18", None),
    ("6300", "Travel", "expense", "schedule_c_24a", None),
    ("6400", "Meals", "expense", "schedule_c_24b", None),
    ("6500", "Utilities", "expense", "schedule_c_25", None),
    ("6600", "Professional Fees", "expense", "schedule_c_17", None),
    ("6700", "Payroll Wages", "expense", "schedule_c_26", None),
    ("6800", "Payroll Taxes", "expense", "schedule_c_23", None),
    ("6900", "Other Expense", "expense", "schedule_c_27a", None),
]


def seed_chart_of_accounts(conn: sqlite3.Connection) -> None:
    existing = conn.execute("SELECT COUNT(*) AS c FROM accounts").fetchone()["c"]
    if int(existing) > 0:
        return
    for code, name, account_type, tax_map, parent in CHART_SEED:
        conn.execute(
            """INSERT INTO accounts (code, name, account_type, tax_mapping, parent_id, is_active, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 1, datetime('now'), datetime('now'))""",
            (code, name, account_type, tax_map, parent),
        )


def seed_entity_profile(conn: sqlite3.Connection) -> None:
    existing = conn.execute("SELECT COUNT(*) AS c FROM entity_profile").fetchone()["c"]
    if int(existing) > 0:
        return
    conn.execute(
        """INSERT INTO entity_profile
          (id, legal_name, dba_name, contact_name, phone, email, website, address_line1, address_line2,
           city, state, postal_code, country, ein, texas_taxpayer_number, entity_type, tax_year,
           has_employees, sells_taxable_items, default_sales_tax_rate, has_ein, setup_complete, notes, updated_at)
         VALUES (1, '', '', '', '', '', '', '', '', '', 'TX', '', 'US', '', '', 'smllc_disregarded', ?, 0, 0, ?, 0, 0, '', datetime('now'))""",
        (current_year(), SALES_TAX_STATE_RATE),
    )


def _create_core_tables(conn: sqlite3.Connection) -> None:
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS accounts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          code TEXT NOT NULL UNIQUE,
          name TEXT NOT NULL,
          account_type TEXT NOT NULL,
          tax_mapping TEXT NOT NULL DEFAULT '',
          parent_id INTEGER,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS customers (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          contact TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );
        CREATE TABLE IF NOT EXISTS vendors (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          contact TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          address TEXT NOT NULL DEFAULT '',
          tin_on_file INTEGER NOT NULL DEFAULT 0,
          is_1099 INTEGER NOT NULL DEFAULT 1,
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );
        CREATE TABLE IF NOT EXISTS journal_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_date TEXT NOT NULL,
          memo TEXT NOT NULL DEFAULT '',
          source_type TEXT NOT NULL DEFAULT 'manual',
          source_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );
        CREATE TABLE IF NOT EXISTS journal_lines (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entry_id INTEGER NOT NULL,
          account_id INTEGER NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          debit REAL NOT NULL DEFAULT 0,
          credit REAL NOT NULL DEFAULT 0,
          FOREIGN KEY (entry_id) REFERENCES journal_entries(id),
          FOREIGN KEY (account_id) REFERENCES accounts(id)
        );
        CREATE TABLE IF NOT EXISTS invoices (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER,
          customer_name TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft',
          issue_date TEXT NOT NULL,
          due_date TEXT,
          notes TEXT NOT NULL DEFAULT '',
          taxable INTEGER NOT NULL DEFAULT 0,
          sales_tax_rate REAL NOT NULL DEFAULT 0,
          sales_tax_amount REAL NOT NULL DEFAULT 0,
          subtotal REAL NOT NULL DEFAULT 0,
          total REAL NOT NULL DEFAULT 0,
          revenue_account_id INTEGER,
          journal_entry_id INTEGER,
          payment_journal_entry_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );
        CREATE TABLE IF NOT EXISTS invoice_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          invoice_id INTEGER NOT NULL,
          description TEXT NOT NULL,
          quantity REAL NOT NULL DEFAULT 1,
          unit_price REAL NOT NULL DEFAULT 0,
          FOREIGN KEY (invoice_id) REFERENCES invoices(id)
        );
        CREATE TABLE IF NOT EXISTS expenses (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          amount REAL NOT NULL,
          date TEXT NOT NULL,
          account_id INTEGER,
          vendor_id INTEGER,
          category TEXT NOT NULL DEFAULT 'General',
          notes TEXT NOT NULL DEFAULT '',
          journal_entry_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (account_id) REFERENCES accounts(id),
          FOREIGN KEY (vendor_id) REFERENCES vendors(id)
        );
        CREATE TABLE IF NOT EXISTS entity_profile (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          legal_name TEXT NOT NULL DEFAULT '',
          dba_name TEXT NOT NULL DEFAULT '',
          contact_name TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          website TEXT NOT NULL DEFAULT '',
          address_line1 TEXT NOT NULL DEFAULT '',
          address_line2 TEXT NOT NULL DEFAULT '',
          city TEXT NOT NULL DEFAULT '',
          state TEXT NOT NULL DEFAULT 'TX',
          postal_code TEXT NOT NULL DEFAULT '',
          country TEXT NOT NULL DEFAULT 'US',
          ein TEXT NOT NULL DEFAULT '',
          texas_taxpayer_number TEXT NOT NULL DEFAULT '',
          entity_type TEXT NOT NULL DEFAULT 'smllc_disregarded',
          tax_year INTEGER NOT NULL,
          has_employees INTEGER NOT NULL DEFAULT 0,
          sells_taxable_items INTEGER NOT NULL DEFAULT 0,
          default_sales_tax_rate REAL NOT NULL DEFAULT 0.0625,
          has_ein INTEGER NOT NULL DEFAULT 0,
          setup_complete INTEGER NOT NULL DEFAULT 0,
          notes TEXT NOT NULL DEFAULT '',
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        """
    )


def _ensure_profile_and_customer_columns(conn: sqlite3.Connection) -> None:
    for column, ddl in [
        ("dba_name", "TEXT NOT NULL DEFAULT ''"),
        ("contact_name", "TEXT NOT NULL DEFAULT ''"),
        ("phone", "TEXT NOT NULL DEFAULT ''"),
        ("email", "TEXT NOT NULL DEFAULT ''"),
        ("website", "TEXT NOT NULL DEFAULT ''"),
        ("address_line1", "TEXT NOT NULL DEFAULT ''"),
        ("address_line2", "TEXT NOT NULL DEFAULT ''"),
        ("city", "TEXT NOT NULL DEFAULT ''"),
        ("state", "TEXT NOT NULL DEFAULT 'TX'"),
        ("postal_code", "TEXT NOT NULL DEFAULT ''"),
        ("country", "TEXT NOT NULL DEFAULT 'US'"),
        ("ein", "TEXT NOT NULL DEFAULT ''"),
        ("texas_taxpayer_number", "TEXT NOT NULL DEFAULT ''"),
        ("setup_complete", "INTEGER NOT NULL DEFAULT 0"),
        ("logo_mime", "TEXT NOT NULL DEFAULT ''"),
        ("logo_base64", "TEXT NOT NULL DEFAULT ''"),
        ("payment_terms", "TEXT NOT NULL DEFAULT 'Net 30'"),
        ("payment_instructions", "TEXT NOT NULL DEFAULT ''"),
        ("thank_you_message", "TEXT NOT NULL DEFAULT 'Thank you for your business.'"),
    ]:
        ensure_column(conn, "entity_profile", column, ddl)

    ensure_column(conn, "customers", "deleted_at", "TEXT")
    ensure_column(conn, "customers", "notes", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "customers", "created_at", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "customers", "updated_at", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "vendors", "deleted_at", "TEXT")
    ensure_column(conn, "journal_entries", "deleted_at", "TEXT")
    ensure_column(conn, "invoices", "deleted_at", "TEXT")
    ensure_column(conn, "expenses", "deleted_at", "TEXT")

    for column, ddl in [
        ("phone", "TEXT NOT NULL DEFAULT ''"),
        ("website", "TEXT NOT NULL DEFAULT ''"),
        ("billing_email", "TEXT NOT NULL DEFAULT ''"),
        ("billing_address_line1", "TEXT NOT NULL DEFAULT ''"),
        ("billing_address_line2", "TEXT NOT NULL DEFAULT ''"),
        ("billing_city", "TEXT NOT NULL DEFAULT ''"),
        ("billing_state", "TEXT NOT NULL DEFAULT ''"),
        ("billing_postal_code", "TEXT NOT NULL DEFAULT ''"),
        ("shipping_address_line1", "TEXT NOT NULL DEFAULT ''"),
        ("shipping_address_line2", "TEXT NOT NULL DEFAULT ''"),
        ("shipping_city", "TEXT NOT NULL DEFAULT ''"),
        ("shipping_state", "TEXT NOT NULL DEFAULT ''"),
        ("shipping_postal_code", "TEXT NOT NULL DEFAULT ''"),
        ("account_number", "TEXT NOT NULL DEFAULT ''"),
        ("payment_terms", "TEXT NOT NULL DEFAULT ''"),
        ("credit_limit", "REAL NOT NULL DEFAULT 0"),
        ("tax_id", "TEXT NOT NULL DEFAULT ''"),
        ("tax_exempt", "INTEGER NOT NULL DEFAULT 0"),
        ("industry", "TEXT NOT NULL DEFAULT ''"),
        ("source", "TEXT NOT NULL DEFAULT ''"),
        ("owner", "TEXT NOT NULL DEFAULT ''"),
        ("external_crm_id", "TEXT NOT NULL DEFAULT ''"),
        ("tags", "TEXT NOT NULL DEFAULT ''"),
        ("normalized_name", "TEXT NOT NULL DEFAULT ''"),
    ]:
        ensure_column(conn, "customers", column, ddl)

    ensure_column(conn, "invoices", "po_number", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "invoices", "payment_terms", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "invoices", "deal_id", "INTEGER")
    ensure_column(conn, "invoices", "quote_id", "INTEGER")
    ensure_column(conn, "invoices", "discount_amount", "REAL NOT NULL DEFAULT 0")
    added_taxable = ensure_column(conn, "invoices", "taxable_subtotal", "REAL NOT NULL DEFAULT 0")
    added_nontaxable = ensure_column(conn, "invoices", "nontaxable_subtotal", "REAL NOT NULL DEFAULT 0")
    ensure_column(conn, "invoices", "exemption_note", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "invoices", "late_fee_terms", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "invoices", "service_date", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "invoice_items", "product_id", "INTEGER")
    ensure_column(conn, "invoice_items", "taxable", "INTEGER NOT NULL DEFAULT 1")
    ensure_column(conn, "expenses", "customer_id", "INTEGER")
    ensure_column(conn, "expenses", "deal_id", "INTEGER")
    if added_taxable:
        conn.execute("UPDATE invoices SET taxable_subtotal = CASE WHEN taxable = 1 THEN subtotal ELSE 0 END")
    if added_nontaxable:
        conn.execute("UPDATE invoices SET nontaxable_subtotal = CASE WHEN taxable = 1 THEN 0 ELSE subtotal END")


def _create_related_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS invoice_documents (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          invoice_id INTEGER NOT NULL,
          kind TEXT NOT NULL DEFAULT 'preview',
          file_name TEXT NOT NULL,
          sha256 TEXT NOT NULL,
          byte_length INTEGER NOT NULL DEFAULT 0,
          journal_entry_id INTEGER,
          render_json TEXT NOT NULL DEFAULT '',
          generated_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (invoice_id) REFERENCES invoices(id)
        );
        CREATE TABLE IF NOT EXISTS customer_contacts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          name TEXT NOT NULL DEFAULT '',
          title TEXT NOT NULL DEFAULT '',
          email TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '',
          is_primary INTEGER NOT NULL DEFAULT 0,
          is_billing INTEGER NOT NULL DEFAULT 0,
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );
        CREATE TABLE IF NOT EXISTS customer_accounts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          label TEXT NOT NULL DEFAULT '',
          account_number TEXT NOT NULL DEFAULT '',
          account_type TEXT NOT NULL DEFAULT 'billing',
          payment_method TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          is_default INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );
        CREATE TABLE IF NOT EXISTS work_logs (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          account_id INTEGER,
          work_date TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          hours REAL,
          amount REAL,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id),
          FOREIGN KEY (account_id) REFERENCES accounts(id)
        );
        CREATE TABLE IF NOT EXISTS compliance_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          tax_year INTEGER NOT NULL,
          item_key TEXT NOT NULL,
          title TEXT NOT NULL,
          authority TEXT NOT NULL,
          due_date TEXT NOT NULL,
          notes TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'open',
          completed_at TEXT,
          UNIQUE(tax_year, item_key)
        );
        CREATE TABLE IF NOT EXISTS audit_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          entity_type TEXT NOT NULL,
          entity_id INTEGER,
          action TEXT NOT NULL,
          detail TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS linked_databases (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          path TEXT NOT NULL UNIQUE,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          last_backup_at TEXT,
          db_url TEXT NOT NULL DEFAULT '',
          port INTEGER,
          connector TEXT NOT NULL DEFAULT '',
          azure_driver TEXT NOT NULL DEFAULT '',
          azure_database TEXT NOT NULL DEFAULT '',
          azure_connected_at TEXT,
          azure_last_error TEXT NOT NULL DEFAULT ''
        );
        """
    )
    ensure_column(conn, "linked_databases", "db_url", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "linked_databases", "port", "INTEGER")
    ensure_column(conn, "linked_databases", "connector", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "linked_databases", "azure_driver", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "linked_databases", "azure_database", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "linked_databases", "azure_connected_at", "TEXT")
    ensure_column(conn, "linked_databases", "azure_last_error", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "customer_contacts", "source", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "customer_contacts", "owner", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "customer_contacts", "external_crm_id", "TEXT NOT NULL DEFAULT ''")


def _create_crm_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS products (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          default_price REAL NOT NULL DEFAULT 0,
          taxable INTEGER NOT NULL DEFAULT 0,
          income_account_id INTEGER,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );
        CREATE TABLE IF NOT EXISTS deals (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          contact_id INTEGER,
          name TEXT NOT NULL,
          stage TEXT NOT NULL DEFAULT 'lead',
          estimated_value REAL NOT NULL DEFAULT 0,
          probability INTEGER NOT NULL DEFAULT 10,
          expected_close TEXT,
          owner TEXT NOT NULL DEFAULT '',
          loss_reason TEXT NOT NULL DEFAULT '',
          next_action TEXT NOT NULL DEFAULT '',
          next_action_date TEXT,
          notes TEXT NOT NULL DEFAULT '',
          tags TEXT NOT NULL DEFAULT '',
          external_crm_id TEXT NOT NULL DEFAULT '',
          quote_id INTEGER,
          invoice_id INTEGER,
          accounting_status TEXT NOT NULL DEFAULT '',
          won_at TEXT,
          lost_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );
        CREATE TABLE IF NOT EXISTS activities (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER,
          contact_id INTEGER,
          deal_id INTEGER,
          activity_type TEXT NOT NULL,
          subject TEXT NOT NULL DEFAULT '',
          body TEXT NOT NULL DEFAULT '',
          due_date TEXT,
          status TEXT NOT NULL DEFAULT 'open',
          owner TEXT NOT NULL DEFAULT '',
          completed_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );
        CREATE TABLE IF NOT EXISTS quotes (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          deal_id INTEGER,
          customer_id INTEGER NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft',
          issue_date TEXT NOT NULL,
          valid_until TEXT,
          notes TEXT NOT NULL DEFAULT '',
          taxable INTEGER NOT NULL DEFAULT 0,
          sales_tax_rate REAL NOT NULL DEFAULT 0,
          sales_tax_amount REAL NOT NULL DEFAULT 0,
          subtotal REAL NOT NULL DEFAULT 0,
          total REAL NOT NULL DEFAULT 0,
          invoice_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );
        CREATE TABLE IF NOT EXISTS quote_items (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          quote_id INTEGER NOT NULL,
          product_id INTEGER,
          description TEXT NOT NULL,
          quantity REAL NOT NULL DEFAULT 1,
          unit_price REAL NOT NULL DEFAULT 0,
          taxable INTEGER NOT NULL DEFAULT 0,
          FOREIGN KEY (quote_id) REFERENCES quotes(id)
        );
        CREATE INDEX IF NOT EXISTS idx_deals_customer ON deals(customer_id);
        CREATE INDEX IF NOT EXISTS idx_activities_deal ON activities(deal_id);
        CREATE INDEX IF NOT EXISTS idx_quotes_deal ON quotes(deal_id);
        CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_external_crm
          ON customers(external_crm_id)
          WHERE external_crm_id <> '' AND deleted_at IS NULL;
        """
    )


def _create_work_and_contract_tables(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS team_members (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT '',
          bill_rate REAL NOT NULL DEFAULT 0,
          cost_rate REAL NOT NULL DEFAULT 0,
          is_active INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT
        );
        CREATE TABLE IF NOT EXISTS engagements (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          deal_id INTEGER,
          quote_id INTEGER,
          name TEXT NOT NULL,
          engagement_type TEXT NOT NULL DEFAULT 'fixed_fee',
          status TEXT NOT NULL DEFAULT 'active',
          start_date TEXT,
          end_date TEXT,
          budget_hours REAL NOT NULL DEFAULT 0,
          budget_amount REAL NOT NULL DEFAULT 0,
          sow_reference TEXT NOT NULL DEFAULT '',
          bill_rate REAL NOT NULL DEFAULT 0,
          next_action TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          monthly_amount REAL NOT NULL DEFAULT 0,
          included_hours REAL NOT NULL DEFAULT 0,
          scope_description TEXT NOT NULL DEFAULT '',
          billing_cadence TEXT NOT NULL DEFAULT 'monthly',
          renewal_date TEXT,
          alert_warn_pct REAL NOT NULL DEFAULT 75,
          alert_high_pct REAL NOT NULL DEFAULT 90,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );
        CREATE TABLE IF NOT EXISTS engagement_tasks (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          engagement_id INTEGER NOT NULL,
          customer_id INTEGER NOT NULL,
          description TEXT NOT NULL,
          assignee TEXT NOT NULL DEFAULT '',
          estimated_hours REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'open',
          billable INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (engagement_id) REFERENCES engagements(id),
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );
        CREATE TABLE IF NOT EXISTS time_entries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          engagement_id INTEGER NOT NULL,
          task_id INTEGER,
          member_id INTEGER,
          member_name TEXT NOT NULL DEFAULT '',
          work_date TEXT NOT NULL,
          hours REAL NOT NULL DEFAULT 0,
          description TEXT NOT NULL DEFAULT '',
          billable INTEGER NOT NULL DEFAULT 1,
          bill_rate REAL NOT NULL DEFAULT 0,
          cost_rate REAL NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'draft',
          invoice_id INTEGER,
          timer_started_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id),
          FOREIGN KEY (engagement_id) REFERENCES engagements(id)
        );
        CREATE TABLE IF NOT EXISTS retainer_receipts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          engagement_id INTEGER NOT NULL,
          receipt_date TEXT NOT NULL,
          amount REAL NOT NULL,
          memo TEXT NOT NULL DEFAULT '',
          journal_entry_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (customer_id) REFERENCES customers(id),
          FOREIGN KEY (engagement_id) REFERENCES engagements(id)
        );
        CREATE TABLE IF NOT EXISTS retainer_recognitions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          engagement_id INTEGER NOT NULL,
          invoice_id INTEGER,
          recognition_date TEXT NOT NULL,
          amount REAL NOT NULL,
          memo TEXT NOT NULL DEFAULT '',
          journal_entry_id INTEGER,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (customer_id) REFERENCES customers(id),
          FOREIGN KEY (engagement_id) REFERENCES engagements(id)
        );
        CREATE INDEX IF NOT EXISTS idx_engagements_customer ON engagements(customer_id);
        CREATE INDEX IF NOT EXISTS idx_time_customer ON time_entries(customer_id);
        CREATE INDEX IF NOT EXISTS idx_time_engagement ON time_entries(engagement_id);
        CREATE INDEX IF NOT EXISTS idx_time_entries_task ON time_entries(task_id);
        CREATE TABLE IF NOT EXISTS contracts (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          customer_id INTEGER NOT NULL,
          deal_id INTEGER,
          type TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'draft',
          effective_date TEXT,
          end_date TEXT,
          renewal_date TEXT,
          notice_period_days INTEGER NOT NULL DEFAULT 30,
          auto_renew INTEGER NOT NULL DEFAULT 0,
          value REAL NOT NULL DEFAULT 0,
          payment_terms TEXT NOT NULL DEFAULT '',
          document_path TEXT NOT NULL DEFAULT '',
          notes TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          deleted_at TEXT,
          FOREIGN KEY (customer_id) REFERENCES customers(id)
        );
        CREATE TABLE IF NOT EXISTS contract_reminders (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          contract_id INTEGER NOT NULL,
          window_days INTEGER NOT NULL,
          fired_on TEXT NOT NULL,
          acknowledged_at TEXT,
          UNIQUE(contract_id, window_days),
          FOREIGN KEY (contract_id) REFERENCES contracts(id)
        );
        CREATE INDEX IF NOT EXISTS idx_contracts_customer ON contracts(customer_id);
        CREATE INDEX IF NOT EXISTS idx_contracts_deal ON contracts(deal_id);
        CREATE INDEX IF NOT EXISTS idx_contracts_status ON contracts(status);
        CREATE TABLE IF NOT EXISTS backup_state (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          last_local_backup_at TEXT,
          last_local_backup_path TEXT,
          remote_enabled INTEGER NOT NULL DEFAULT 0,
          remote_kind TEXT NOT NULL DEFAULT '',
          remote_target TEXT NOT NULL DEFAULT '',
          remote_last_success_at TEXT,
          remote_last_error TEXT NOT NULL DEFAULT ''
        );
        """
    )
    ensure_column(conn, "expenses", "engagement_id", "INTEGER")
    ensure_column(conn, "expenses", "pass_through", "INTEGER NOT NULL DEFAULT 0")
    ensure_column(conn, "expenses", "markup_percent", "REAL NOT NULL DEFAULT 0")
    ensure_column(conn, "expenses", "rebilled_invoice_id", "INTEGER")
    ensure_column(conn, "invoices", "engagement_id", "INTEGER")
    ensure_column(conn, "invoices", "work_source", "TEXT NOT NULL DEFAULT ''")
    ensure_column(conn, "invoices", "suppress_journal", "INTEGER NOT NULL DEFAULT 0")
    ensure_column(conn, "invoices", "defer_on_post", "INTEGER NOT NULL DEFAULT 0")
    for column, ddl in [
        ("azure_tenant", "TEXT NOT NULL DEFAULT ''"),
        ("azure_client_id", "TEXT NOT NULL DEFAULT ''"),
        ("azure_storage_account", "TEXT NOT NULL DEFAULT ''"),
        ("azure_container", "TEXT NOT NULL DEFAULT ''"),
        ("azure_backup_enabled", "INTEGER NOT NULL DEFAULT 0"),
        ("azure_last_success_at", "TEXT"),
        ("azure_last_error", "TEXT NOT NULL DEFAULT ''"),
        ("personal_url", "TEXT NOT NULL DEFAULT ''"),
        ("personal_enabled", "INTEGER NOT NULL DEFAULT 0"),
        ("personal_last_success_at", "TEXT"),
        ("personal_last_error", "TEXT NOT NULL DEFAULT ''"),
        ("last_backup_target", "TEXT NOT NULL DEFAULT ''"),
    ]:
        ensure_column(conn, "backup_state", column, ddl)
    conn.execute("INSERT OR IGNORE INTO backup_state (id) VALUES (1)")
    existing = conn.execute("SELECT id FROM accounts WHERE code = '2300'").fetchone()
    if not existing:
        conn.execute(
            """INSERT INTO accounts (code, name, account_type, tax_mapping, parent_id, is_active, created_at, updated_at)
               VALUES ('2300', 'Deferred Revenue', 'liability', 'balance_sheet', NULL, 1, datetime('now'), datetime('now'))"""
        )


def _backfill_normalized_names(conn: sqlite3.Connection) -> None:
    for row in query_all(conn, "SELECT id, name FROM customers WHERE deleted_at IS NULL"):
        conn.execute(
            """UPDATE customers SET normalized_name = ?
               WHERE id = ? AND (normalized_name IS NULL OR normalized_name = '')""",
            (normalize_customer_name(row["name"]), row["id"]),
        )


def _live_account_numbers(conn: sqlite3.Connection, except_id=None) -> set[str]:
    rows = query_all(
        conn,
        """SELECT id, account_number FROM customers
           WHERE deleted_at IS NULL AND account_number <> ''""",
    )
    used = set()
    for row in rows:
        if except_id is not None and int(row["id"]) == int(except_id):
            continue
        value = str(row["account_number"] or "").strip()
        if value:
            used.add(value)
    return used


def _next_account_number(used: set[str]) -> str:
    numeric = [int(value) for value in used if value.isdigit()]
    candidate = (max(numeric) + 1) if numeric else 1001
    while str(candidate) in used:
        candidate += 1
    return str(candidate)


def _account_from_list(conn: sqlite3.Connection, customer_id: int, used: set[str]) -> str:
    rows = query_all(
        conn,
        """SELECT account_number, is_default FROM customer_accounts
           WHERE customer_id = ? AND deleted_at IS NULL
           ORDER BY is_default DESC, label COLLATE NOCASE, id""",
        (customer_id,),
    )
    for row in rows:
        value = str(row["account_number"] or "").strip()
        if value and value not in used:
            return value
    return ""


def backfill_customer_account_numbers(conn: sqlite3.Connection) -> None:
    live = query_all(conn, "SELECT id, account_number FROM customers WHERE deleted_at IS NULL ORDER BY id")
    kept: set[str] = set()
    for row in live:
        current = str(row["account_number"] or "").strip()
        if current and current not in kept:
            kept.add(current)
            if current != row["account_number"]:
                conn.execute(
                    "UPDATE customers SET account_number=?, updated_at=datetime('now') WHERE id=? AND deleted_at IS NULL",
                    (current, row["id"]),
                )
            continue
        from_list = _account_from_list(conn, int(row["id"]), kept)
        assigned = from_list if from_list and from_list not in kept else ""
        if not assigned:
            assigned = _next_account_number(kept)
            while assigned in kept:
                assigned = str(int(assigned) + 1)
        conn.execute(
            "UPDATE customers SET account_number=?, updated_at=datetime('now') WHERE id=? AND deleted_at IS NULL",
            (assigned, row["id"]),
        )
        kept.add(assigned)


def _create_indexes(conn: sqlite3.Connection) -> None:
    statements = [
        "CREATE INDEX IF NOT EXISTS idx_customers_normalized_name ON customers(normalized_name)",
        "CREATE INDEX IF NOT EXISTS idx_customers_deleted_at ON customers(deleted_at)",
        """CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_account_number
          ON customers(account_number)
          WHERE deleted_at IS NULL""",
        "CREATE INDEX IF NOT EXISTS idx_customer_accounts_account_number ON customer_accounts(account_number)",
        "CREATE INDEX IF NOT EXISTS idx_invoices_customer_id ON invoices(customer_id)",
        "CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status)",
        "CREATE INDEX IF NOT EXISTS idx_invoices_issue_date ON invoices(issue_date)",
        "CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date)",
        "CREATE INDEX IF NOT EXISTS idx_expenses_vendor_id ON expenses(vendor_id)",
        "CREATE INDEX IF NOT EXISTS idx_journal_entries_entry_date ON journal_entries(entry_date)",
        "CREATE INDEX IF NOT EXISTS idx_journal_lines_entry_id ON journal_lines(entry_id)",
    ]
    names = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    if "time_entries" in names:
        statements.append("CREATE INDEX IF NOT EXISTS idx_time_entries_customer_id ON time_entries(customer_id)")
        statements.append("CREATE INDEX IF NOT EXISTS idx_time_entries_work_date ON time_entries(work_date)")
    if "deals" in names:
        statements.append("CREATE INDEX IF NOT EXISTS idx_deals_customer_id ON deals(customer_id)")
        statements.append("CREATE INDEX IF NOT EXISTS idx_deals_stage ON deals(stage)")
    for statement in statements:
        conn.execute(statement)


def apply_current_schema(conn: sqlite3.Connection) -> None:
    """Bring a books file to the schema the Electron app writes today."""
    _create_core_tables(conn)
    _ensure_profile_and_customer_columns(conn)
    _create_related_tables(conn)
    _create_crm_tables(conn)
    _backfill_normalized_names(conn)
    seed_chart_of_accounts(conn)
    seed_entity_profile(conn)
    _create_work_and_contract_tables(conn)
    backfill_customer_account_numbers(conn)
    _create_indexes(conn)
    conn.commit()


def dump_schema_sql(conn: sqlite3.Connection) -> str:
    rows = conn.execute(
        "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name"
    ).fetchall()
    return "\n\n".join(row[0] + ";" for row in rows) + "\n"


_ = (column_names, last_id)
