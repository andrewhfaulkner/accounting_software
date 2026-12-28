# Versa Python core

Ledger, CRM, and invoice rules for the same SQLite schema the Electron app uses. The desktop portable does not run this package.

```bash
cd python
python3 -m unittest discover -s tests -v
python3 -m versa /path/to/ledger-local.sqlite
```

`Books.open(path)` copies the file, then applies numbered migrations. Migration 1 brings the file to the current Versa schema.

## Localhost HTTPS API

Phase 2 serves that core on localhost. Electron still writes SQLite directly and does not call this API.

```bash
cd python
python3 -m versa.api /path/to/ledger-local.sqlite
```

The server listens on `https://127.0.0.1:8443`. Start options, curl examples, and routes are in `docs/api.md`.
