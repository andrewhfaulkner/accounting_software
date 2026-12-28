"""SQLAlchemy models for the current Versa books schema.

The same models target local SQLite now and Postgres later. Personal server
and cloud differ only by host. This file does not create Postgres databases
or change the Electron SQLite writer.
"""

from __future__ import annotations

from sqlalchemy import Float, Integer, Text, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class Account(Base):
    __tablename__ = "accounts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    code: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    account_type: Mapped[str] = mapped_column(Text, nullable=False)
    tax_mapping: Mapped[str] = mapped_column(Text, nullable=False, default="")
    parent_id: Mapped[int | None] = mapped_column(Integer)
    is_active: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)


class Customer(Base):
    __tablename__ = "customers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    contact: Mapped[str] = mapped_column(Text, nullable=False, default="")
    email: Mapped[str] = mapped_column(Text, nullable=False, default="")
    address: Mapped[str] = mapped_column(Text, nullable=False, default="")
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)
    phone: Mapped[str] = mapped_column(Text, nullable=False, default="")
    website: Mapped[str] = mapped_column(Text, nullable=False, default="")
    billing_email: Mapped[str] = mapped_column(Text, nullable=False, default="")
    billing_address_line1: Mapped[str] = mapped_column(Text, nullable=False, default="")
    billing_address_line2: Mapped[str] = mapped_column(Text, nullable=False, default="")
    billing_city: Mapped[str] = mapped_column(Text, nullable=False, default="")
    billing_state: Mapped[str] = mapped_column(Text, nullable=False, default="")
    billing_postal_code: Mapped[str] = mapped_column(Text, nullable=False, default="")
    shipping_address_line1: Mapped[str] = mapped_column(Text, nullable=False, default="")
    shipping_address_line2: Mapped[str] = mapped_column(Text, nullable=False, default="")
    shipping_city: Mapped[str] = mapped_column(Text, nullable=False, default="")
    shipping_state: Mapped[str] = mapped_column(Text, nullable=False, default="")
    shipping_postal_code: Mapped[str] = mapped_column(Text, nullable=False, default="")
    account_number: Mapped[str] = mapped_column(Text, nullable=False, default="")
    payment_terms: Mapped[str] = mapped_column(Text, nullable=False, default="")
    credit_limit: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    tax_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    tax_exempt: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    industry: Mapped[str] = mapped_column(Text, nullable=False, default="")
    source: Mapped[str] = mapped_column(Text, nullable=False, default="")
    owner: Mapped[str] = mapped_column(Text, nullable=False, default="")
    external_crm_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    tags: Mapped[str] = mapped_column(Text, nullable=False, default="")
    normalized_name: Mapped[str] = mapped_column(Text, nullable=False, default="")


class Vendor(Base):
    __tablename__ = "vendors"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    contact: Mapped[str] = mapped_column(Text, nullable=False, default="")
    email: Mapped[str] = mapped_column(Text, nullable=False, default="")
    address: Mapped[str] = mapped_column(Text, nullable=False, default="")
    tin_on_file: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_1099: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class JournalEntry(Base):
    __tablename__ = "journal_entries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entry_date: Mapped[str] = mapped_column(Text, nullable=False)
    memo: Mapped[str] = mapped_column(Text, nullable=False, default="")
    source_type: Mapped[str] = mapped_column(Text, nullable=False, default="manual")
    source_id: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class JournalLine(Base):
    __tablename__ = "journal_lines"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entry_id: Mapped[int] = mapped_column(Integer, nullable=False)
    account_id: Mapped[int] = mapped_column(Integer, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    debit: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    credit: Mapped[float] = mapped_column(Float, nullable=False, default=0)


class Invoice(Base):
    __tablename__ = "invoices"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer_id: Mapped[int | None] = mapped_column(Integer)
    customer_name: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="draft")
    issue_date: Mapped[str] = mapped_column(Text, nullable=False)
    due_date: Mapped[str | None] = mapped_column(Text)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    taxable: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sales_tax_rate: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    sales_tax_amount: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    subtotal: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    total: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    revenue_account_id: Mapped[int | None] = mapped_column(Integer)
    journal_entry_id: Mapped[int | None] = mapped_column(Integer)
    payment_journal_entry_id: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)
    po_number: Mapped[str] = mapped_column(Text, nullable=False, default="")
    payment_terms: Mapped[str] = mapped_column(Text, nullable=False, default="")
    deal_id: Mapped[int | None] = mapped_column(Integer)
    quote_id: Mapped[int | None] = mapped_column(Integer)
    discount_amount: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    taxable_subtotal: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    nontaxable_subtotal: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    exemption_note: Mapped[str] = mapped_column(Text, nullable=False, default="")
    late_fee_terms: Mapped[str] = mapped_column(Text, nullable=False, default="")
    service_date: Mapped[str] = mapped_column(Text, nullable=False, default="")
    engagement_id: Mapped[int | None] = mapped_column(Integer)
    work_source: Mapped[str] = mapped_column(Text, nullable=False, default="")
    suppress_journal: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    defer_on_post: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class InvoiceItem(Base):
    __tablename__ = "invoice_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    invoice_id: Mapped[int] = mapped_column(Integer, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    quantity: Mapped[float] = mapped_column(Float, nullable=False, default=1)
    unit_price: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    product_id: Mapped[int | None] = mapped_column(Integer)
    taxable: Mapped[int] = mapped_column(Integer, nullable=False, default=1)


class Expense(Base):
    __tablename__ = "expenses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    amount: Mapped[float] = mapped_column(Float, nullable=False)
    date: Mapped[str] = mapped_column(Text, nullable=False)
    account_id: Mapped[int | None] = mapped_column(Integer)
    vendor_id: Mapped[int | None] = mapped_column(Integer)
    category: Mapped[str] = mapped_column(Text, nullable=False, default="General")
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    journal_entry_id: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)
    customer_id: Mapped[int | None] = mapped_column(Integer)
    deal_id: Mapped[int | None] = mapped_column(Integer)
    engagement_id: Mapped[int | None] = mapped_column(Integer)
    pass_through: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    markup_percent: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    rebilled_invoice_id: Mapped[int | None] = mapped_column(Integer)


class EntityProfile(Base):
    __tablename__ = "entity_profile"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    legal_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    dba_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    contact_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    phone: Mapped[str] = mapped_column(Text, nullable=False, default="")
    email: Mapped[str] = mapped_column(Text, nullable=False, default="")
    website: Mapped[str] = mapped_column(Text, nullable=False, default="")
    address_line1: Mapped[str] = mapped_column(Text, nullable=False, default="")
    address_line2: Mapped[str] = mapped_column(Text, nullable=False, default="")
    city: Mapped[str] = mapped_column(Text, nullable=False, default="")
    state: Mapped[str] = mapped_column(Text, nullable=False, default="TX")
    postal_code: Mapped[str] = mapped_column(Text, nullable=False, default="")
    country: Mapped[str] = mapped_column(Text, nullable=False, default="US")
    ein: Mapped[str] = mapped_column(Text, nullable=False, default="")
    texas_taxpayer_number: Mapped[str] = mapped_column(Text, nullable=False, default="")
    entity_type: Mapped[str] = mapped_column(Text, nullable=False, default="smllc_disregarded")
    tax_year: Mapped[int] = mapped_column(Integer, nullable=False)
    has_employees: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sells_taxable_items: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    default_sales_tax_rate: Mapped[float] = mapped_column(Float, nullable=False, default=0.0625)
    has_ein: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    setup_complete: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    logo_mime: Mapped[str] = mapped_column(Text, nullable=False, default="")
    logo_base64: Mapped[str] = mapped_column(Text, nullable=False, default="")
    payment_terms: Mapped[str] = mapped_column(Text, nullable=False, default="Net 30")
    payment_instructions: Mapped[str] = mapped_column(Text, nullable=False, default="")
    thank_you_message: Mapped[str] = mapped_column(Text, nullable=False, default="Thank you for your business.")


class InvoiceDocument(Base):
    __tablename__ = "invoice_documents"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    invoice_id: Mapped[int] = mapped_column(Integer, nullable=False)
    kind: Mapped[str] = mapped_column(Text, nullable=False, default="preview")
    file_name: Mapped[str] = mapped_column(Text, nullable=False)
    sha256: Mapped[str] = mapped_column(Text, nullable=False)
    byte_length: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    journal_entry_id: Mapped[int | None] = mapped_column(Integer)
    render_json: Mapped[str] = mapped_column(Text, nullable=False, default="")
    generated_at: Mapped[str] = mapped_column(Text, nullable=False)


class CustomerContact(Base):
    __tablename__ = "customer_contacts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer_id: Mapped[int] = mapped_column(Integer, nullable=False)
    name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    title: Mapped[str] = mapped_column(Text, nullable=False, default="")
    email: Mapped[str] = mapped_column(Text, nullable=False, default="")
    phone: Mapped[str] = mapped_column(Text, nullable=False, default="")
    is_primary: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    is_billing: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)
    source: Mapped[str] = mapped_column(Text, nullable=False, default="")
    owner: Mapped[str] = mapped_column(Text, nullable=False, default="")
    external_crm_id: Mapped[str] = mapped_column(Text, nullable=False, default="")


class CustomerAccount(Base):
    __tablename__ = "customer_accounts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer_id: Mapped[int] = mapped_column(Integer, nullable=False)
    label: Mapped[str] = mapped_column(Text, nullable=False, default="")
    account_number: Mapped[str] = mapped_column(Text, nullable=False, default="")
    account_type: Mapped[str] = mapped_column(Text, nullable=False, default="billing")
    payment_method: Mapped[str] = mapped_column(Text, nullable=False, default="")
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    is_default: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class WorkLog(Base):
    __tablename__ = "work_logs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer_id: Mapped[int] = mapped_column(Integer, nullable=False)
    account_id: Mapped[int | None] = mapped_column(Integer)
    work_date: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    hours: Mapped[float | None] = mapped_column(Float)
    amount: Mapped[float | None] = mapped_column(Float)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class ComplianceItem(Base):
    __tablename__ = "compliance_items"
    __table_args__ = (UniqueConstraint("tax_year", "item_key"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    tax_year: Mapped[int] = mapped_column(Integer, nullable=False)
    item_key: Mapped[str] = mapped_column(Text, nullable=False)
    title: Mapped[str] = mapped_column(Text, nullable=False)
    authority: Mapped[str] = mapped_column(Text, nullable=False)
    due_date: Mapped[str] = mapped_column(Text, nullable=False)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    status: Mapped[str] = mapped_column(Text, nullable=False, default="open")
    completed_at: Mapped[str | None] = mapped_column(Text)


class AuditEvent(Base):
    __tablename__ = "audit_events"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    entity_type: Mapped[str] = mapped_column(Text, nullable=False)
    entity_id: Mapped[int | None] = mapped_column(Integer)
    action: Mapped[str] = mapped_column(Text, nullable=False)
    detail: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[str] = mapped_column(Text, nullable=False)


class LinkedDatabase(Base):
    __tablename__ = "linked_databases"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    path: Mapped[str] = mapped_column(Text, nullable=False, unique=True)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    last_backup_at: Mapped[str | None] = mapped_column(Text)
    db_url: Mapped[str] = mapped_column(Text, nullable=False, default="")
    port: Mapped[int | None] = mapped_column(Integer)
    connector: Mapped[str] = mapped_column(Text, nullable=False, default="")
    azure_driver: Mapped[str] = mapped_column(Text, nullable=False, default="")
    azure_database: Mapped[str] = mapped_column(Text, nullable=False, default="")
    azure_connected_at: Mapped[str | None] = mapped_column(Text)
    azure_last_error: Mapped[str] = mapped_column(Text, nullable=False, default="")


class Product(Base):
    __tablename__ = "products"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    default_price: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    taxable: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    income_account_id: Mapped[int | None] = mapped_column(Integer)
    is_active: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class Deal(Base):
    __tablename__ = "deals"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer_id: Mapped[int] = mapped_column(Integer, nullable=False)
    contact_id: Mapped[int | None] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    stage: Mapped[str] = mapped_column(Text, nullable=False, default="lead")
    estimated_value: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    probability: Mapped[int] = mapped_column(Integer, nullable=False, default=10)
    expected_close: Mapped[str | None] = mapped_column(Text)
    owner: Mapped[str] = mapped_column(Text, nullable=False, default="")
    loss_reason: Mapped[str] = mapped_column(Text, nullable=False, default="")
    next_action: Mapped[str] = mapped_column(Text, nullable=False, default="")
    next_action_date: Mapped[str | None] = mapped_column(Text)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    tags: Mapped[str] = mapped_column(Text, nullable=False, default="")
    external_crm_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    quote_id: Mapped[int | None] = mapped_column(Integer)
    invoice_id: Mapped[int | None] = mapped_column(Integer)
    accounting_status: Mapped[str] = mapped_column(Text, nullable=False, default="")
    won_at: Mapped[str | None] = mapped_column(Text)
    lost_at: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class Activity(Base):
    __tablename__ = "activities"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer_id: Mapped[int | None] = mapped_column(Integer)
    contact_id: Mapped[int | None] = mapped_column(Integer)
    deal_id: Mapped[int | None] = mapped_column(Integer)
    activity_type: Mapped[str] = mapped_column(Text, nullable=False)
    subject: Mapped[str] = mapped_column(Text, nullable=False, default="")
    body: Mapped[str] = mapped_column(Text, nullable=False, default="")
    due_date: Mapped[str | None] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="open")
    owner: Mapped[str] = mapped_column(Text, nullable=False, default="")
    completed_at: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class Quote(Base):
    __tablename__ = "quotes"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    deal_id: Mapped[int | None] = mapped_column(Integer)
    customer_id: Mapped[int] = mapped_column(Integer, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="draft")
    issue_date: Mapped[str] = mapped_column(Text, nullable=False)
    valid_until: Mapped[str | None] = mapped_column(Text)
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    taxable: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    sales_tax_rate: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    sales_tax_amount: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    subtotal: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    total: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    invoice_id: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class QuoteItem(Base):
    __tablename__ = "quote_items"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    quote_id: Mapped[int] = mapped_column(Integer, nullable=False)
    product_id: Mapped[int | None] = mapped_column(Integer)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    quantity: Mapped[float] = mapped_column(Float, nullable=False, default=1)
    unit_price: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    taxable: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class TeamMember(Base):
    __tablename__ = "team_members"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    role: Mapped[str] = mapped_column(Text, nullable=False, default="")
    bill_rate: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    cost_rate: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    is_active: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class Engagement(Base):
    __tablename__ = "engagements"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer_id: Mapped[int] = mapped_column(Integer, nullable=False)
    deal_id: Mapped[int | None] = mapped_column(Integer)
    quote_id: Mapped[int | None] = mapped_column(Integer)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    engagement_type: Mapped[str] = mapped_column(Text, nullable=False, default="fixed_fee")
    status: Mapped[str] = mapped_column(Text, nullable=False, default="active")
    start_date: Mapped[str | None] = mapped_column(Text)
    end_date: Mapped[str | None] = mapped_column(Text)
    budget_hours: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    budget_amount: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    sow_reference: Mapped[str] = mapped_column(Text, nullable=False, default="")
    bill_rate: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    next_action: Mapped[str] = mapped_column(Text, nullable=False, default="")
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    monthly_amount: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    included_hours: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    scope_description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    billing_cadence: Mapped[str] = mapped_column(Text, nullable=False, default="monthly")
    renewal_date: Mapped[str | None] = mapped_column(Text)
    alert_warn_pct: Mapped[float] = mapped_column(Float, nullable=False, default=75)
    alert_high_pct: Mapped[float] = mapped_column(Float, nullable=False, default=90)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class EngagementTask(Base):
    __tablename__ = "engagement_tasks"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    engagement_id: Mapped[int] = mapped_column(Integer, nullable=False)
    customer_id: Mapped[int] = mapped_column(Integer, nullable=False)
    description: Mapped[str] = mapped_column(Text, nullable=False)
    assignee: Mapped[str] = mapped_column(Text, nullable=False, default="")
    estimated_hours: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="open")
    billable: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class TimeEntry(Base):
    __tablename__ = "time_entries"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer_id: Mapped[int] = mapped_column(Integer, nullable=False)
    engagement_id: Mapped[int] = mapped_column(Integer, nullable=False)
    task_id: Mapped[int | None] = mapped_column(Integer)
    member_id: Mapped[int | None] = mapped_column(Integer)
    member_name: Mapped[str] = mapped_column(Text, nullable=False, default="")
    work_date: Mapped[str] = mapped_column(Text, nullable=False)
    hours: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    description: Mapped[str] = mapped_column(Text, nullable=False, default="")
    billable: Mapped[int] = mapped_column(Integer, nullable=False, default=1)
    bill_rate: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    cost_rate: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="draft")
    invoice_id: Mapped[int | None] = mapped_column(Integer)
    timer_started_at: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class RetainerReceipt(Base):
    __tablename__ = "retainer_receipts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer_id: Mapped[int] = mapped_column(Integer, nullable=False)
    engagement_id: Mapped[int] = mapped_column(Integer, nullable=False)
    receipt_date: Mapped[str] = mapped_column(Text, nullable=False)
    amount: Mapped[float] = mapped_column(Float, nullable=False)
    memo: Mapped[str] = mapped_column(Text, nullable=False, default="")
    journal_entry_id: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)


class RetainerRecognition(Base):
    __tablename__ = "retainer_recognitions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer_id: Mapped[int] = mapped_column(Integer, nullable=False)
    engagement_id: Mapped[int] = mapped_column(Integer, nullable=False)
    invoice_id: Mapped[int | None] = mapped_column(Integer)
    recognition_date: Mapped[str] = mapped_column(Text, nullable=False)
    amount: Mapped[float] = mapped_column(Float, nullable=False)
    memo: Mapped[str] = mapped_column(Text, nullable=False, default="")
    journal_entry_id: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[str] = mapped_column(Text, nullable=False)


class Contract(Base):
    __tablename__ = "contracts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    customer_id: Mapped[int] = mapped_column(Integer, nullable=False)
    deal_id: Mapped[int | None] = mapped_column(Integer)
    type: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(Text, nullable=False, default="draft")
    effective_date: Mapped[str | None] = mapped_column(Text)
    end_date: Mapped[str | None] = mapped_column(Text)
    renewal_date: Mapped[str | None] = mapped_column(Text)
    notice_period_days: Mapped[int] = mapped_column(Integer, nullable=False, default=30)
    auto_renew: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    value: Mapped[float] = mapped_column(Float, nullable=False, default=0)
    payment_terms: Mapped[str] = mapped_column(Text, nullable=False, default="")
    document_path: Mapped[str] = mapped_column(Text, nullable=False, default="")
    notes: Mapped[str] = mapped_column(Text, nullable=False, default="")
    created_at: Mapped[str] = mapped_column(Text, nullable=False)
    updated_at: Mapped[str] = mapped_column(Text, nullable=False)
    deleted_at: Mapped[str | None] = mapped_column(Text)


class ContractReminder(Base):
    __tablename__ = "contract_reminders"
    __table_args__ = (UniqueConstraint("contract_id", "window_days"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    contract_id: Mapped[int] = mapped_column(Integer, nullable=False)
    window_days: Mapped[int] = mapped_column(Integer, nullable=False)
    fired_on: Mapped[str] = mapped_column(Text, nullable=False)
    acknowledged_at: Mapped[str | None] = mapped_column(Text)


class BackupState(Base):
    __tablename__ = "backup_state"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    last_local_backup_at: Mapped[str | None] = mapped_column(Text)
    last_local_backup_path: Mapped[str | None] = mapped_column(Text)
    remote_enabled: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    remote_kind: Mapped[str] = mapped_column(Text, nullable=False, default="")
    remote_target: Mapped[str] = mapped_column(Text, nullable=False, default="")
    remote_last_success_at: Mapped[str | None] = mapped_column(Text)
    remote_last_error: Mapped[str] = mapped_column(Text, nullable=False, default="")
    azure_tenant: Mapped[str] = mapped_column(Text, nullable=False, default="")
    azure_client_id: Mapped[str] = mapped_column(Text, nullable=False, default="")
    azure_storage_account: Mapped[str] = mapped_column(Text, nullable=False, default="")
    azure_container: Mapped[str] = mapped_column(Text, nullable=False, default="")
    azure_backup_enabled: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    azure_last_success_at: Mapped[str | None] = mapped_column(Text)
    azure_last_error: Mapped[str] = mapped_column(Text, nullable=False, default="")
    personal_url: Mapped[str] = mapped_column(Text, nullable=False, default="")
    personal_enabled: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    personal_last_success_at: Mapped[str | None] = mapped_column(Text)
    personal_last_error: Mapped[str] = mapped_column(Text, nullable=False, default="")
    last_backup_target: Mapped[str] = mapped_column(Text, nullable=False, default="")


class SchemaMigration(Base):
    __tablename__ = "schema_migrations"

    version: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(Text, nullable=False)
    applied_at: Mapped[str] = mapped_column(Text, nullable=False)


BOOKS_TABLES = tuple(Base.metadata.tables.keys())
