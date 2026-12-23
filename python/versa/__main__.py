"""Open a books file, migrate it, and print customer count, open invoices, and trial balance."""

from __future__ import annotations

import argparse
import json

from .books import Books


def main() -> None:
    parser = argparse.ArgumentParser(description="Versa Python ledger core")
    parser.add_argument("books", help="Path to a Versa SQLite books file")
    parser.add_argument("--year", type=int, default=None)
    args = parser.parse_args()
    books = Books.open(args.books)
    try:
        payload = {
            "customer_count": books.customer_count(),
            "open_invoices": books.open_invoices(),
            "trial_balance": books.trial_balance(year=args.year),
        }
        print(json.dumps(payload, indent=2, default=str))
    finally:
        books.close()


if __name__ == "__main__":
    main()
