# Versa books contract

This note locks the ledger rules for Versa. Phase 1 implements backup and restore against these rules. Live sync, multi-device use, a hosted cloud, and a web client are later work. They are recorded here and are not built now.

## One company, one books file

Each company has one SQLite books file. Versa opens that file on the computer that is keeping the books:

`%APPDATA%\ledger-local\ledger-local.sqlite`

The local file is the working ledger, including when the computer is offline. Daily entry, posting, reports, and tax worksheets read and write that file. A network address, a linked Azure SQL database, Azure Blob, and a personal backup address are copies or checks. They do not become the open books.

## Posted documents

Posted journals stay balanced. A journal entry is refused unless its debits equal its credits and the amount is not zero.

Once an invoice is posted (sent or paid), its line items cannot be edited. Amounts, dates, the customer, and the lines stay as posted.

Paid is a status-only payment. Marking a sent invoice paid records the payment in the ledger. It does not reopen the invoice or change its lines.

## Backup and restore

A backup is a file snapshot of that SQLite file. Backup Now flushes pending changes, then writes a timestamped copy of the saved books file.

Restore replaces the local books file with a chosen snapshot. Versa writes a safety copy of the current file first. Close every other copy of Versa before a restore.

Do not open the same SQLite file over a network share. Two computers writing one shared file can corrupt the books. A second machine gets its own local copy by restore, not by opening the first machine's file across the network.

## Secrets

Azure tokens and a personal backup token stay outside the books file. They are stored on the computer, in Versa's local secret store. They are not written into the SQLite ledger.

## Conflict policy for later sync

Sync is not part of this release. When sync is built later, these rules apply:

- Last write wins only for drafts.
- Posted documents are never overwritten by a sync.

A later sync must not unbalance a posted journal, rewrite posted invoice lines, or replace a posted document with another device's copy. Drafts may take the latest write. Posted records stay as posted until a person changes them in the app under the rules above.
