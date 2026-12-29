# Versa Python core

Ledger, CRM, and invoice rules for the same SQLite schema the Electron app uses. `npm start` launches this package as a localhost HTTPS API. The Windows portable ships this package with a bundled Python 3 runtime and the packages in `requirements.txt`. SQLAlchemy models in `versa/models.py` cover that schema. The models work with local SQLite now and can target Postgres later. Personal server and cloud would differ only by host. This package does not host Postgres.

```bash
cd python
python3 -m pip install -r requirements.txt
python3 -m unittest discover -s tests -v
python3 -m versa /path/to/ledger-local.sqlite
```

`Books.open(path)` copies the file, then applies numbered migrations. Migration 1 brings the file to the current Versa schema. After migrate, the core opens the file through SQLAlchemy.

## Localhost HTTPS API

The localhost API serves that core. The desktop app starts this API in the background and reads and writes books through it. The API is the only writer of the books file.

```bash
cd python
python3 -m pip install -r requirements.txt
python3 -m versa.api /path/to/ledger-local.sqlite
```

The server listens on `https://127.0.0.1:8443`. Start options, curl examples, and routes are in `docs/api.md`. Those routes now include vendors, products, deals, quotes, work logs, client-work retainers, contracts, invoice PDFs, company profile and logo, tax calendar, Excel export, backup, and restore.

Prove a copied books file with `python3 -m unittest tests.test_schema_proof -v`. Customer count, open invoices, and trial balance must match the current file.
