# POR CSV import

Party Perfect is replacing Point of Rental. This import reads a **read-only** SQL Server export (one CSV per table, plus a manifest of row counts and checksums) and loads the tables Command Center already understands.

The export stays on your machine. This script never connects to SQL Server and never uploads the CSV folder.

Column names come from `por-sync-agent/Sync-PorSnapshot.ps1`. That script is the source of truth. Optional columns below are used only when the CSV header includes them.

## What lands in Command Center

| Command Center | Redis documents | Built from |
| --- | --- | --- |
| Inventory totals, categories, top items | `por-snapshot.json` | `ItemFile` |
| Full catalog (quoting / Madison) | `por-catalog.json` | `ItemFile` |
| Availability holds | `por-reservations.json` | `Transactions` + `TransactionItems` |
| AR, aging, payment totals | `por-snapshot.json` → `money` | `CustomerFile`, `PaymentFile` |
| Open quotes / reservations | `por-snapshot.json` → `sales` and `ops` | `ContractFile` when that table exists, otherwise `Transactions` |
| Customers, orders, payments for spot-check | `por-import/customers/*`, `por-import/orders/*`, `por-import/payments/*`, `por-import/review.json` | see mapping |

Fee and discount categories are excluded from stock totals the same way the live sync does. `QTY` / `QYOT` above 100,000 are stored as 0 (POR uses those fields as junk counters on fee lines).

Reservation lines join **`TransactionItems.ITEM` = `ItemFile.NUM`**, not `ItemFile.KEY`.

## Column mapping

### ItemFile → catalog item, category, quantity

Confirmed by the sync agent:

| POR column | Command Center |
| --- | --- |
| `KEY` | Catalog `sku`. Snapshot item id `por-item-{KEY}` |
| `Name` | `name`. Blank names are skipped |
| `Category` | `category` and `categoryCode`. Categories are the distinct values, not a separate lookup |
| `NUM` | `num`. Availability join key |
| `QTY` | Owned quantity |
| `QYOT` | Out on rent. Available = QTY − QYOT, never below 0 |
| `RATE1`, else `SELL` | `ratePerDay` / `pricePerDay` |
| `Inactive` | `1` drops the row from the catalog |

`FEE…` and `DISCOUNT…` categories stay in the catalog but are not counted as rentable stock.

### CustomerFile → customer and balance

Confirmed by the sync agent:

| POR column | Command Center |
| --- | --- |
| `CurrentBalance` | Balance. Only active customers with a balance above 0 count toward open AR |
| `AgeDate` | Aging buckets: current (0–30), 31–60, 61–90, 91–120, 120+ |
| `Inactive` | Skips the customer in AR when `1` |
| `QtyOut` | Stored on the customer. Not used as the open-contract count |

Used when the header exists (the sync agent does not select these, but staff need them to spot-check):

| POR column | Command Center |
| --- | --- |
| `KEY` (also `CusKey`, `CustKey`, `CustomerKey`, `CusNo`) | Customer id |
| `Name` (also `CustName`, `Company`, `CompanyName`, `BillName`) | Display name |
| `Phone`, `Email`, `City` | Spot-check only |

Street address, notes, card, bank, and password columns are not stored. Duplicate `KEY` values collapse to the last row.

`Customer.csv` is accepted only when `CustomerFile.csv` is not in the manifest. **`CustomerEdit` is not applied.** `CustomerFile` is the current row.

### Transactions + TransactionItems → orders and holds

Confirmed by the sync agent:

| POR column | Command Center |
| --- | --- |
| `Transactions.CNTR` | Contract number |
| `Transactions.STAT` | Status. First letter `R` or `O` is a firm hold. `Q` is a quote (soft) |
| `Transactions.DeliveryDate` | Out date |
| `Transactions.PickupDate` | Return date |
| `Transactions.EventEndDate` | Used as the out date when delivery is empty |
| `Transactions.Archived`, `Cancelled` | Archived or cancelled rows are not holds |
| `TransactionItems.CNTR` | Line’s contract |
| `TransactionItems.ITEM` | `itemKey` (this is `ItemFile.NUM`) |
| `TransactionItems.QTY` | Line quantity. Holds keep qty from 1 through 100,000 |
| `TransactionItems.Archived` | Archived lines are dropped |

`CusKey` / `CustKey` / `CustomerKey` on `Transactions` links the order to a customer when that column exists.

**Upcoming** orders match the sync: not archived, not cancelled, status R/O/Q, and pickup is empty or on/after the as-of date.

**Recent** orders are the rest whose delivery, pickup, or event end falls in the last 180 days (`--recent-days` to change). Older history is counted in the manifest check and not stored. Cancelled contracts are not stored.

### ContractFile → quote and reservation counts

This database does not have `ContractFile`. `Contract.csv` is one row of contract legal text (store settings), not a list of jobs. `ContractDetail` and `ContractHeader` are lookup text. None of those are loaded as contracts.

When `ContractFile.csv` really is present, its columns are:

| POR column | Command Center |
| --- | --- |
| `Status` | `Q` open quote, `R` open reservation, `R` or `O` open contract |
| `BegDate` | Quotes whose begin date is within 14 days of the as-of date |
| `CNTR` | Contract number |

When it is absent, those counts come from `Transactions`: not archived, not cancelled, status R/O/Q, and at least one of BegDate, delivery, pickup, or event end on or after the as-of date (a row with no dates still counts as open). Quotes within 14 days use `BegDate`, then `DeliveryDate`, then `EventEndDate`.

### PaymentFile → payments and revenue

| POR column | Command Center |
| --- | --- |
| `Date` | Payment day |
| `Amount` | Dollars. Totals use every row with a readable date |

Optional link columns: `CNTR`, `CusKey`.

The snapshot’s “payments today”, last 7 days, month-to-date, last 30 days, and year-to-date use **every** payment row. The spot-check list stores payments from the last 365 days, plus any payment tied to an imported order. Card and bank columns are ignored and never written.

### Not loaded

These files are still checksummed and row-counted when the manifest lists them. They are not written into Command Center:

| Table | Why |
| --- | --- |
| `CustomerEdit`, `ItemEdit` | Edit history. Current rows are `CustomerFile` and `ItemFile` |
| `CallLog` | No call-log screen in Command Center |
| `Contract`, `ContractDetail`, `ContractHeader` | Legal text and lookup descriptions, not jobs |
| Any other of the ~521 tables | Not read by the app |

## Manifest

The export’s `manifest.json` looks like this:

```json
{
  "created_at": "2026-12-07T00:00:00.000Z",
  "source": { "host": "ENTERPRISE", "port": 1433, "database": "POR" },
  "read_only_enforced": true,
  "tables": [
    {
      "table": "ItemFile",
      "group": "inventory",
      "status": "exported",
      "source_rows": 9000,
      "written_rows": 9000,
      "columns_exported": ["KEY", "Name", "QTY"]
    }
  ]
}
```

Row checks use `written_rows` (the CSV). If that field is missing, `source_rows` is used, then the older `rows` field. A blank value is not treated as zero. `written_rows: 0` is a real empty table.

Tables whose `status` is not `exported` are not read. A required table (ItemFile, CustomerFile, Transactions, TransactionItems, PaymentFile) that was not exported fails the run. Other not-exported tables are one summary warning.

`row_counts.csv` (`table,status,source_rows,written_rows,match`) fills in a count only when the manifest entry has none.

Checksums are optional. If the manifest has none, that is one warning and row counts are still checked. When a checksum is present it is SHA-256 of the raw file bytes.

An older manifest with `rows` and `sha256` still works:

```json
{
  "database": "POR",
  "tables": [
    { "table": "ItemFile", "file": "ItemFile.csv", "rows": 7, "sha256": "<hex>" }
  ]
}
```

`manifest.csv` with columns `schema,table,file,rows,sha256` works too. `rows` is the number of data rows under the header. A newline inside quotes counts as one row, not two.

CSV files may be named `ItemFile.csv`, `dbo.ItemFile.csv`, or `dbo_ItemFile.csv`. UTF-8. UTF-16 is rejected.

Only `ItemFile`, `CustomerFile`, `Transactions`, `TransactionItems`, `PaymentFile`, and `ContractFile` are parsed into rows. Every other file in the manifest, including large ones such as `ItemPicture.csv`, is hashed and row-counted from a stream. The file is never loaded into one string.

## Where TEST and LIVE live

No new database and no new API key.

| Target | Where it writes | When |
| --- | --- | --- |
| **TEST** (default) | Same Upstash Redis, keys prefixed `pp:por-test:json:` | Every normal import |
| **TEST on another Redis** | `POR_IMPORT_REDIS_REST_URL` + `POR_IMPORT_REDIS_REST_TOKEN` if you already have a second database. Still uses the `pp:por-test:json:` prefix | Only when both vars are set |
| **TEST files** | `data/por-import-test/` (gitignored) | Only when Redis is not configured. Live keys are not touched |
| **LIVE** | Existing app prefix `pp:json:` | `--promote --confirm-live`, or `--target live --confirm-live` |

Re-running an import replaces those documents. It does not append. Duplicate keys inside a file collapse to the last row. Leftover chunk files from a previous run are deleted. Unrelated keys (email, hiring, jobs) are left alone.

The as-of date defaults to today in America/Chicago. Pass `--as-of YYYY-MM-DD` to rehearse a specific day. The sample fixture expects `2026-12-07`.

## Runbook

From the repo, with Redis credentials in `.env.local` (`UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`). Point `--dir` at the real export folder. The sample below uses the fake fixture.

**1. Dry-run** (prints counts and problems only, writes nothing):

```bash
node --env-file=.env.local scripts/import-por-export.mjs --dir fixtures/por-export --dry-run --as-of 2026-12-07
```

Real export (drop `--as-of` to use today):

```bash
node --env-file=.env.local scripts/import-por-export.mjs --dir /path/to/por-export --dry-run
```

Fix any `ERROR` lines before importing. A checksum or row-count mismatch means the file and the manifest disagree. Warnings (duplicate keys, fee quantities capped) do not block the import.

**2. Import to TEST:**

```bash
node --env-file=.env.local scripts/import-por-export.mjs --dir /path/to/por-export --target test
```

`--target` defaults to `test` if you leave it off. This does not write live keys.

**3. Validate** (compares the manifest with what was stored, writes nothing):

```bash
node --env-file=.env.local scripts/import-por-export.mjs --dir /path/to/por-export --target test --validate
```

Pass means: every exported table’s file row count matches `written_rows`, checksums match when the manifest has them, and reading the stored customers / orders / payments back matches the import counts. Stored orders will be lower than `Transactions` rows because cancelled and old contracts are not kept. Inactive and blank-name item rows are not all shown as rentable items.

These warnings do not fail the import. They match the live sync rules:

- CSV files sitting in the folder but not listed in the manifest are not read.
- `ItemFile` rows with `QTY` or `QYOT` over 100,000 are stored as 0 (fee lines use those fields as junk counters).
- `TransactionItems` rows with qty outside 1–100,000 are left off availability holds.
- Upcoming contracts with no `DeliveryDate` and no `EventEndDate` are kept on the order list and are not availability holds.

**4. Spot-check in the app**

- Sign in and open **POR import**. That screen always reads the TEST copy, including on production, and does not switch Inventory for everyone else. Owners see balances. Employees see names, orders, and items without dollar amounts.
- To click through Inventory, Quoting, and Bookkeeping on the TEST copy, set `POR_DATA_TARGET=test` on a **Preview** deployment (or in local `.env.local`) and redeploy/restart. A banner says the screen is the test copy. Leave this unset in Production.
- Local file import (no Redis): the same `POR_DATA_TARGET=test` reads `data/por-import-test/`.

**5. Promote to live**

Pause the ENTERPRISE “POR sync” scheduled task first. The next sync overwrites `por-snapshot.json`, `por-catalog.json`, and `por-reservations.json`. Customer and order documents under `por-import/` are not touched by that sync.

```bash
node --env-file=.env.local scripts/import-por-export.mjs --promote --confirm-live
```

Promote copies the TEST documents onto the live prefix and then checks the counts again. It refuses to run if the TEST import failed validation. It will not run without `--confirm-live`. Run it again later only if you imported a newer TEST copy; it replaces the same keys instead of duplicating them.

Direct live import (skips the TEST copy) is possible and also requires the flag:

```bash
node --env-file=.env.local scripts/import-por-export.mjs --dir /path/to/por-export --target live --confirm-live
```

Prefer TEST, spot-check, then promote.

## Sample data

`fixtures/por-export/` is fake data for the tests (not Party Perfect customers). Try the dry-run command above. Tests:

```bash
npm run por:import:test
```

## Output rules

The script prints table names, row counts, and validation codes. It does not print names, phones, emails, addresses, notes, or card numbers. Do not redirect a CSV into the terminal.
