# Versa localhost HTTPS API

The Python core is behind HTTPS on localhost. Reads and writes go through SQLAlchemy models for the current books schema. The models work on local SQLite now. The same models can target Postgres later; a personal server and the cloud differ only by host. This release does not add Postgres hosting, sign-in, or a desktop/cloud switch.

The desktop Electron app starts this API on localhost when it opens and stops it when it quits. The desktop reads and writes the books through the API. The API is the only writer of the SQLite books file. The Windows portable bundles Python 3, the API sources, and the Python packages, and creates the localhost certificate with those packages. Opening the portable does not require a separate Python or OpenSSL install.

The API opens the same SQLite schema, copies the file before migrate, and sends every read and write through `python/versa`.

## Start

From source, Python 3 and the packages in `python/requirements.txt` are required. Those packages include `cryptography`, which writes the localhost certificate. A separate OpenSSL install is not required. From the project folder:

```bash
cd python
python3 -m pip install -r requirements.txt
python3 -m versa.api /path/to/ledger-local.sqlite
```

That binds `https://127.0.0.1:8443`. The first start writes a localhost certificate under `~/.versa/api-certs/`. Pass `--port`, `--cert`, and `--key` to use another port or your own files. The process refuses a host other than localhost.

```bash
python3 -m versa.api /path/to/ledger-local.sqlite --port 8443
```

## Call

The self-signed certificate is not in the system trust store, so curl needs `-k`. Bodies are JSON.

```bash
# Health
curl -k https://127.0.0.1:8443/health

# Customer count, open invoices, trial balance
curl -k https://127.0.0.1:8443/reports

# Create a customer. A blank account number is assigned. A duplicate is refused.
curl -k -X POST https://127.0.0.1:8443/customers \
  -H 'Content-Type: application/json' \
  -d '{"name":"Alpha LLC","notes":"Onboarded"}'

# Find a customer by account number
curl -k https://127.0.0.1:8443/customers/account/1001

# Keep a note typed before the customer is saved
curl -k -X POST https://127.0.0.1:8443/customers/with-note \
  -H 'Content-Type: application/json' \
  -d '{"name":"Note Co","notes":"Typed before save","note":{"subject":"Kickoff","body":"Bring the brand kit"}}'

# Add a note after the customer exists
curl -k -X POST https://127.0.0.1:8443/customers/1/notes \
  -H 'Content-Type: application/json' \
  -d '{"subject":"Follow up","body":"Send the estimate"}'

# Draft, sent, or paid invoice
curl -k -X POST https://127.0.0.1:8443/invoices \
  -H 'Content-Type: application/json' \
  -d '{"customer_id":1,"status":"sent","items":[{"description":"Design","quantity":2,"unit_price":150}]}'

# Mark a sent invoice paid. Status only; posted lines stay locked.
curl -k -X POST https://127.0.0.1:8443/invoices/1/payments

# A posted invoice cannot change its lines
curl -k -X PUT https://127.0.0.1:8443/invoices/1 \
  -H 'Content-Type: application/json' \
  -d '{"items":[{"description":"Changed","quantity":1,"unit_price":10}]}'

# Expense, journal, chart account
curl -k -X POST https://127.0.0.1:8443/expenses \
  -H 'Content-Type: application/json' \
  -d '{"amount":40,"category":"Software","notes":"Tools"}'

# List chart accounts, then post a balanced journal using those ids
curl -k https://127.0.0.1:8443/accounts
curl -k -X POST https://127.0.0.1:8443/journals \
  -H 'Content-Type: application/json' \
  -d '{"memo":"Owner cash in","lines":[{"account_id":CASH_ID,"debit":25,"credit":0},{"account_id":REVENUE_ID,"debit":0,"credit":25}]}'

# Vendor, product, deal, quote
curl -k -X POST https://127.0.0.1:8443/vendors \
  -H 'Content-Type: application/json' \
  -d '{"name":"Paper Co"}'
curl -k -X POST https://127.0.0.1:8443/products \
  -H 'Content-Type: application/json' \
  -d '{"name":"Retainer plan","default_price":500}'
curl -k -X POST https://127.0.0.1:8443/deals \
  -H 'Content-Type: application/json' \
  -d '{"customer_id":1,"name":"Website","estimated_value":500}'
curl -k -X POST https://127.0.0.1:8443/quotes \
  -H 'Content-Type: application/json' \
  -d '{"customer_id":1,"items":[{"description":"Retainer plan","quantity":1,"unit_price":500}]}'

# Work log, retainer advance, contract
curl -k -X POST https://127.0.0.1:8443/work-logs \
  -H 'Content-Type: application/json' \
  -d '{"customer_id":1,"description":"Kickoff","hours":1.5}'
curl -k -X POST https://127.0.0.1:8443/work/engagements \
  -H 'Content-Type: application/json' \
  -d '{"customer_id":1,"name":"Monthly retainer","engagement_type":"retainer","monthly_amount":500}'
curl -k -X POST https://127.0.0.1:8443/work/retainers/receipts \
  -H 'Content-Type: application/json' \
  -d '{"customer_id":1,"engagement_id":1,"amount":500}'
curl -k -X POST https://127.0.0.1:8443/contracts \
  -H 'Content-Type: application/json' \
  -d '{"customer_id":1,"type":"retainer","value":500}'

# Invoice PDF, company profile, tax calendar, Excel, backup
curl -k https://127.0.0.1:8443/invoices/1/pdf
curl -k https://127.0.0.1:8443/company
curl -k https://127.0.0.1:8443/tax
curl -k https://127.0.0.1:8443/export/excel
curl -k -X POST https://127.0.0.1:8443/backup \
  -H 'Content-Type: application/json' \
  -d '{"dest_dir":"/tmp"}'
```

A rule the core refuses returns HTTP 400 and `{"error":"..."}`. A missing row returns 404.

Account number is the customer key. `customers.id` stays the row id.

## Routes

| Method | Path | Core call |
| --- | --- | --- |
| GET | `/health` | Process check |
| GET | `/reports` | Customer count, open invoices, trial balance, journals balanced |
| GET | `/customers` | List customers |
| POST | `/customers` | Create customer |
| POST | `/customers/with-note` | Create customer and keep a draft note |
| GET | `/customers/account/{account_number}` | Customer by account number |
| GET PUT DELETE | `/customers/{id}` | Read, update, or delete a customer |
| GET POST | `/customers/{id}/notes` | List or add notes |
| GET POST | `/notes` | List or add activities |
| PUT DELETE | `/notes/{id}` | Update or delete a note |
| GET | `/invoices` | List invoices |
| POST | `/invoices` | Create invoice |
| GET PUT DELETE | `/invoices/{id}` | Read, update a draft, or delete |
| POST | `/invoices/{id}/payments` | Mark sent invoice paid |
| GET | `/invoices/{id}/pdf` | Invoice PDF. An issued PDF stays frozen as first written |
| GET POST | `/expenses` | List or create expenses |
| GET PUT DELETE | `/expenses/{id}` | Read, update links, or delete |
| GET POST | `/journals` | List or post a balanced journal |
| GET | `/journals/{id}` | One journal entry |
| GET POST | `/accounts` | List or create chart accounts |
| PUT | `/accounts/{id}` | Update a chart account |
| GET POST | `/vendors` | List or create vendors |
| GET | `/vendors/1099` | Vendor pay totals and 1099 watch |
| GET PUT DELETE | `/vendors/{id}` | Read, update, or delete a vendor |
| GET POST | `/products` | List or create products |
| GET PUT DELETE | `/products/{id}` | Read, update, or delete a product |
| GET POST | `/deals` | List or create deals |
| GET PUT DELETE | `/deals/{id}` | Read, update, or delete a deal |
| POST | `/deals/{id}/convert` | Won deal creates a draft invoice |
| GET POST | `/quotes` | List or create quotes |
| GET PUT | `/quotes/{id}` | Read or update a quote |
| POST | `/quotes/{id}/accept` | Accept a quote and create a draft invoice |
| POST | `/quotes/{id}/decline` | Decline a quote |
| GET POST | `/work-logs` | List or create customer work logs |
| DELETE | `/work-logs/{id}` | Delete a work log |
| GET POST | `/work/members` | List or create team members |
| GET PUT DELETE | `/work/members/{id}` | Read, update, or delete a team member |
| GET POST | `/work/engagements` | List or create client-work engagements |
| GET PUT DELETE | `/work/engagements/{id}` | Read, update, or delete an engagement |
| GET POST | `/work/tasks` | List or create engagement tasks |
| PUT DELETE | `/work/tasks/{id}` | Update or delete a task |
| GET POST | `/work/time` | List or create time entries |
| PUT DELETE | `/work/time/{id}` | Update or delete a time entry |
| POST | `/work/time/approve` | Approve time |
| POST | `/work/time/start` | Start a timer |
| POST | `/work/time/{id}/stop` | Stop a timer |
| GET | `/work/time/running` | Running timer |
| POST | `/work/retainers/receipts` | Record a retainer advance. Cash debit, Deferred Revenue credit |
| POST | `/work/retainers/recognitions` | Recognize a retainer. Deferred Revenue debit, income credit |
| POST | `/work/passthrough` | Record a pass-through cost and post that expense journal |
| POST | `/work/invoices` | Draft a work invoice from time, a retainer, a fixed amount, or pass-through costs |
| GET | `/work/profitability` | Client-work profitability |
| GET POST | `/contracts` | List or create contracts |
| GET | `/contracts/reminders` | Open contract reminders |
| POST | `/contracts/reminders/{id}/dismiss` | Dismiss a reminder |
| GET PUT DELETE | `/contracts/{id}` | Read, update, or delete a contract |
| POST | `/contracts/{id}/status` | Move a contract through its status rules |
| GET | `/contracts/{id}/pdf` | Contract summary PDF |
| GET PUT | `/company` | Read or update the company profile |
| PUT DELETE | `/company/logo` | Set or clear the company logo |
| GET | `/tax` | Tax calendar and worksheets for a year |
| PUT | `/tax/compliance/{id}` | Set a compliance item to `open`, `done`, or `na` |
| GET | `/export/excel` | Excel workbook as base64 |
| GET | `/backup` | Backup state |
| POST | `/backup` | Write a timestamped SQLite snapshot |
| POST | `/restore` | Restore from a backup path. Writes a safety copy first |

Invoice PDFs, Excel export, and contract PDFs return JSON with `base64`. Restore takes `{"path":"..."}` of a local SQLite backup. The desktop starts this API itself; do not open a second writer on the same books file.

## Prove

```bash
cd python
python3 -m unittest discover -s tests -v
```

`tests/test_schema_proof.py` copies fixture books and checks that customer count, open invoices, and trial balance match the current file.
