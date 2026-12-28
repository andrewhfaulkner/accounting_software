# Versa ledger contract

This note freezes the writes and ledger rules of the current Electron app. Phase 0 lists every write. Phase 1 ports the ledger, CRM, and invoice rules to the Python core in `python/versa`. Phase 2 exposes that core as a localhost HTTPS API (`docs/api.md`). The SQLAlchemy schema and the remaining API routes cover the writes the desktop still owns. The desktop portable still writes SQLite directly and does not call the API. Do not open the same books file from the desktop and the API at the same time. This contract is not a user-facing change.

`docs/books-contract.md` still covers backup snapshots, restore, and the rule that two computers must not share one SQLite file over a network.

## Keys that stay the same

- `customers.id` is the internal row id. Foreign keys such as `invoices.customer_id`, `deals.customer_id`, and `expenses.customer_id` use that id.
- `customers.account_number` is the customer key across tables and on invoices. Live customers have a unique account number (`idx_customers_account_number` where `deleted_at IS NULL`).
- A blank account number is assigned on create, open, and save. Digits start at `1001`, or one past the highest live numeric number.
- `customer_accounts.account_number` is a billing or project label. It is indexed. It is not the customer key.
- Soft-deleted rows keep `deleted_at`. Live lists filter `deleted_at IS NULL`.

## Rules that must stay identical

- Posted invoice lines are locked. Once an invoice is posted (`journal_entry_id` is set, status sent or paid), amounts, dates, the customer, notes, and the lines stay as posted.
- Paid is status-only. Marking a sent invoice paid records the cash journal. It does not reopen the invoice or change its lines.
- Every journal entry is balanced. Debits equal credits, the amount is not zero, and at least two lines are required.
- Chart account `code` values are unique. Live customer account numbers are unique.
- A note typed on a new unsaved customer is saved with that customer. Profile notes go on `customers.notes`. A note or interaction typed on Notes & interactions is stored as an activity after the customer exists.
- Tax-exempt customers are not charged sales tax. Posted expenses cannot change amount, date, account, vendor, category, or notes. Customer, deal, and engagement links can still change.
- A journal posts when an expense is created, when an invoice is sent or paid (unless `suppress_journal` is set), when a retainer advance or recognition is recorded, and when a person posts a manual entry.

## Writes the desktop app makes today

### Customers and notes

| Write | What it changes |
| --- | --- |
| Create customer | Inserts the customer, contacts, and billing accounts. Assigns an account number. Opens a lead deal. |
| Update customer | Updates the customer, replaces contacts and billing accounts when those lists are sent. Keeps the stored account number when the save omits it. |
| Delete customer | Soft-deletes the customer, contacts, billing accounts, deals, activities, quotes, engagements, tasks, and time. |
| Profile notes | Saved on the customer row with create or update. |
| Draft note on a new customer | After create, an activity is added when subject or body was typed before save. |
| Create, update, complete, or delete activity | Notes, calls, emails, meetings, and tasks on a customer or deal. |
| Create or delete work log | Customer work rows. They do not post a journal. |

### Invoices, payments, and journals

| Write | What it changes |
| --- | --- |
| Create invoice | Draft stays unposted. Sent or paid posts accounts receivable, revenue, and sales tax when tax is charged. Paid also posts cash against AR. |
| Update draft invoice | Rewrites the draft and its lines. Sending posts the journal. |
| Mark sent invoice paid | Status-only. Posts the payment journal. Lines stay locked. |
| Delete invoice | Soft-deletes the invoice. Posted journals stay in the ledger. |
| Manual journal | Inserts a balanced entry and its lines. |
| Record issued or preview PDF | Writes `invoice_documents`. An issued PDF is kept as first written. |

A retainer draw invoice can set `suppress_journal`. A billed retainer can set `defer_on_post` and credit Deferred Revenue (2300) instead of income.

### Expenses, vendors, and accounts

| Write | What it changes |
| --- | --- |
| Create expense | Posts debit to the expense or COGS account and credit to Cash. |
| Update expense | Posted books fields stay locked. Links may change. |
| Delete expense | Soft-deletes the expense. The journal stays. |
| Create, update, or delete vendor | Payee record. No journal by itself. |
| Create or update chart account | Unique `code`. No delete in the current app. |

### CRM

| Write | What it changes |
| --- | --- |
| Create, update, or delete product | Catalog used on quotes and invoice lines. |
| Create, update, or delete deal | Pipeline. Creating a customer also creates a lead deal. |
| Convert a won deal or accept a quote | Creates a **draft** invoice. Finance still sends it. |
| Decline a quote | Status only, unless an invoice already exists. |
| Import customers | Creates or updates customers and contacts from a spreadsheet. |

### Client work and contracts

| Write | What it changes |
| --- | --- |
| Team members, engagements, tasks, time, timers | Work records. Approval and time do not post a journal. |
| Retainer receipt | Cash debit, Deferred Revenue credit. |
| Recognize retainer | Deferred Revenue debit, income credit. |
| Pass-through cost | Creates an expense and posts that expense journal. |
| Draft work invoice | Draft invoice, links time and pass-through rows, may recognize a draw. |
| Create, update, status, or delete contract | Contract row. Signed or active contracts can fire reminders. |
| Dismiss contract reminder | Sets `acknowledged_at`. |

Won deals and accepted quotes also create an engagement when none exists.

### Company, tax, backup, and links

| Write | What it changes |
| --- | --- |
| Update company profile | `entity_profile`. Syncs the compliance calendar. |
| Set or clear company logo | Logo bytes on `entity_profile`. |
| Open Tax for a year | May write `entity_profile.tax_year` and refresh `compliance_items`. |
| Update compliance item | Status `open`, `done`, or `na`. |
| Backup Now | Flushes the SQLite file, writes a timestamped copy, updates `backup_state`. |
| Restore | Safety copy, then replaces the books file and runs migrate. |
| Remote, Azure, and personal backup settings | `backup_state` and last-success or last-error. Tokens stay outside the books file. |
| Link, mark, unlink, or backup a linked database | `linked_databases`. A linked file is a copy, not the open books. |
| Schema migrate on open | Adds missing tables and columns, seeds the chart and company row, backfills account numbers. |

Opening a customer or a blank-number row can also write `account_number`. Tax worksheets that only read the books are not writes.

## What Phase 1 puts in Python

The Python core uses this same SQLite schema. Numbered migrations copy the database file before each migrate. The Electron portable does not run Python and keeps its current direct SQLite path.

Phase 1 proves customer count, open invoices, trial balance, unique account numbers, notes kept on a new customer, posted invoice lines locked, paid as status-only, and balanced journals. Client-work retainers, contracts, PDF freeze, tax calendar writes, and backup settings stay on the desktop path until a later phase. Invoice posting still honors `suppress_journal` and `defer_on_post` so those rows stay consistent if a copied books file already has them.

## What Phase 2 puts behind HTTPS

The localhost API in `python/versa/api.py` calls that Python core through SQLAlchemy models. It covers customers, notes, invoices, payments, expenses, journals, chart accounts, customer account numbers, vendors, products, deals, quotes, work logs, client-work retainers, contracts, invoice PDFs, company profile and logo, tax calendar, Excel export, backup, and restore. Posted invoice lines stay locked, paid stays status-only, journals stay balanced, account numbers stay unique, and notes stay with the customer. Account number is the customer key. `customers.id` stays the row id. The desktop app is not pointed at the API.
