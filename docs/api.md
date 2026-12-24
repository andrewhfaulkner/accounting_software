# Versa localhost HTTPS API

Phase 2 puts the Python core behind HTTPS on localhost. The desktop Electron app still reads and writes SQLite directly. It does not call this API. The portable does not need Python.

The API opens the same SQLite schema, copies the file before migrate, and sends every read and write through `python/versa`.

## Start

Python 3 and OpenSSL are required. From the project folder:

```bash
cd python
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
```

A rule the core refuses returns HTTP 400 and `{"error":"..."}`. A missing row returns 404.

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
| GET POST | `/expenses` | List or create expenses |
| GET PUT DELETE | `/expenses/{id}` | Read, update links, or delete |
| GET POST | `/journals` | List or post a balanced journal |
| GET | `/journals/{id}` | One journal entry |
| GET POST | `/accounts` | List or create chart accounts |
| PUT | `/accounts/{id}` | Update a chart account |

## Not on this API yet

The desktop app still does these itself: vendors, products, deals, quotes, work logs, client-work retainers, contracts, invoice PDFs, company profile and logo, tax calendar, Excel export, backup, and restore. Those stay on the Electron SQLite path until a later phase.

## Prove

```bash
cd python
python3 -m unittest discover -s tests -v
```
