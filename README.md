# Ledger Local

Simple free desktop accounting MVP for Windows. Track expenses and invoices offline with a local SQLite database. The CRM lives in the same books: customers are the billing companies, and deals, quotes, and activities sit beside invoices and expenses.

## Features

- **Clients**: onboard name, contact, address, notes; pick saved clients on invoices
- **Expenses**: add / edit / delete, amount, date, category, notes, list + search/category filter
- **Invoices**: create / edit / delete, saved client + line items, totals, status (`draft` / `sent` / `paid`), list + search/status filter
- **Export Excel**: real `.xlsx` workbook with Expenses, Invoices, and Invoice Lines sheets
- **Invoice PDF**: generate a local PDF for any invoice row (ready to send for payment)
- **CRM**: pipeline (lead → won/lost), products with taxability and income accounts, quotes, tasks and activity history, customer dedupe/import
- **Deal to invoice**: a won deal or an accepted quote creates a draft invoice. Sending and paying it posts the ledger and updates the deal.
- Local persistence via SQLite (`sql.js`) under the Electron user data folder (`ledger-local.sqlite`)

## Requirements

- Node.js 18+ (20 or 22 recommended)
- npm

## Run (Windows exe)

Install on another Windows PC with `LedgerLocal-1.0.0-Setup.exe` (NSIS). It adds a Start menu and desktop shortcut and does not delete the books on uninstall.

Double-click the portable app with no install:

- `C:\Users\andre\Desktop\LedgerLocal-1.0.0-portable.exe`
- or `dist\LedgerLocal-1.0.0-portable.exe`

## Run (from source)

```bash
cd "c:\Users\andre\Desktop\code\Accounting Software"
npm install
npm start
```

Rebuild the portable exe with `npm run build:win`. Build the installer with `npm run build:installer` (`dist\LedgerLocal-1.0.0-Setup.exe`).

## Data location

The SQLite file is stored in the Electron user data directory, typically:

`%APPDATA%\accounting-software\accounting.sqlite`

Authoritative tables: `clients`, `expenses`, `invoices`, `invoice_items`, `invoice_status_history`, `invoice_audit_events`. Create/edit/delete flush to that file (soft-delete via `deleted_at`).
