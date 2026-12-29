# Versa

Simple free desktop accounting MVP for Windows. Track expenses and invoices offline with a local SQLite database. The CRM lives in the same books: customers are the billing companies, and deals, quotes, and activities sit beside invoices and expenses.

## Features

- **Clients**: onboard name, contact, address, notes; pick saved clients on invoices
- **Expenses**: add / edit / delete, amount, date, category, notes, list + search/category filter
- **Invoices**: create / edit / delete, saved client + line items, totals, status (`draft` / `sent` / `paid`), list + search/status filter
- **Export Excel**: real `.xlsx` workbook with Expenses, Invoices, and Invoice Lines sheets
- **Invoice PDF**: generate a local PDF for any invoice row (ready to send for payment)
- **CRM**: pipeline (lead → won/lost), products with taxability and income accounts, quotes, tasks and activity history, customer dedupe/import
- **Deal to invoice**: a won deal or an accepted quote creates a draft invoice. Sending and paying it posts the ledger and updates the deal.
- Local persistence via SQLite under the Electron user data folder (`ledger-local.sqlite`). The desktop starts a localhost HTTPS API and reads and writes books through that API.
- **Backup**: timestamped SQLite snapshots. Backup Now can upload that snapshot to Azure Blob and to a personal backup address. Restore replaces the local file from a backup file, Azure, or that address. The books stay in the local file, including offline.

## Requirements

- Node.js 18+ (20 or 22 recommended)
- npm

## Run (Windows exe)

Install on another Windows PC with `Versa-1.0.0-Setup.exe` (NSIS). It adds a Start menu and desktop shortcut named Versa and does not delete the books on uninstall.

Double-click the portable app with no install:

- `C:\Users\andre\Desktop\Versa-1.0.0-portable.exe`
- or `dist\Versa-1.0.0-portable.exe`

## Run (from source)

```bash
cd "c:\Users\andre\Desktop\code\Accounting Software"
npm install
npm start
```

Rebuild the portable exe with `npm run build:win`. That command downloads the Windows embeddable Python runtime and installs the books packages into it. Build the installer with `npm run build:installer` (`dist\Versa-1.0.0-Setup.exe`).

## Data location

The SQLite file stays in the existing Electron user data directory:

`%APPDATA%\ledger-local\ledger-local.sqlite`

Authoritative tables: `clients`, `expenses`, `invoices`, `invoice_items`, `invoice_status_history`, `invoice_audit_events`. Create/edit/delete flush to that file (soft-delete via `deleted_at`).

The ledger rules are in `docs/books-contract.md`. The write inventory and keys that must stay identical are in `docs/ledger-contract.md`. Do not open that SQLite file over a network share.

The Python core in `python/versa` ports those ledger, CRM, and invoice rules to the same SQLite schema. SQLAlchemy models map that schema. `npm start` starts the localhost HTTPS API and points the desktop at it. The Windows portable ships a bundled Python 3 runtime, the `python/` sources, and the packages in `python/requirements.txt`, so opening the portable does not require a separate Python or OpenSSL install. Prove the core with `cd python && python3 -m pip install -r requirements.txt && python3 -m unittest discover -s tests -v`.

A localhost HTTPS API can also be started by hand with `cd python && python3 -m versa.api /path/to/ledger-local.sqlite`. How to call the API is in `docs/api.md`. The API is the only writer of the books file.

## Personal backup box

A tiny receiver stores backup snapshots. It is not a live ledger server.

From the project folder:

```bash
node backup/versa-backup-box.js --dir ./versa-snapshots --port 8787
```

The same file is copied beside the portable app as `versa-backup-box.js`.

That command serves plain HTTP on localhost. For HTTPS, pass `--cert` and `--key`. Optional `--token` must match the token saved in Versa under Settings, Database Backup. Point the personal backup URL at the box, for example `http://127.0.0.1:8787`. Backup Now PUTs a timestamped `.sqlite` copy. Restore downloads `GET /latest`.
