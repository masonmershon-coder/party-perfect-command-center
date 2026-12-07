# Rental book (importer contract)

Command Center stores quotes and reservations in Upstash Redis (or the local `data/` folder) under these keys. The POR importer should **upsert** into them. Do not replace a whole file; a replace would wipe quotes the showroom just wrote.

| Redis / file key | Contents | Upsert key |
| --- | --- | --- |
| `rental-book-meta.json` | `{ version: 1, nextNumber, settings: { includePorHolds } }` | Written by the app |
| `rental-customers.json` | Customer rows | `porCusKey` (CustomerFile primary key) |
| `rental-items.json` | ItemFile overlay. Empty means “use the POR catalog mirror”. | `porKey` (ItemFile.KEY) or `porNum` (ItemFile.NUM) |
| `rental-bookings.json` | One contract: header + lines | `porCntr` (Transactions.CNTR). Command Center quotes have no `porCntr`. |
| `rental-payments.json` | Payments on a contract | `porPaymentId` |

`POST /api/bookings/import` accepts the JSON below. Authorize with the existing `POR_SYNC_SECRET` bearer token, or an owner session. No new API key. Send at most **2500** rows of each kind per call (`lib/rental-import.ts`).

## Customers ← CustomerFile

```json
{
  "porCusKey": "the CustomerFile primary key you already use",
  "name": "Jordan Lee",
  "company": "",
  "phone": "9185550100",
  "email": "jordan@example.com",
  "address": "",
  "city": "Tulsa",
  "state": "OK",
  "zip": "74103",
  "notes": ""
}
```

The sync script already reads `CustomerFile.Inactive`, `CurrentBalance`, and `AgeDate` for the AR snapshot. Name, phone, and email columns are not selected there yet — map whatever columns hold them into the fields above, and send the same `porCusKey` every time.

## Items ← ItemFile

Known columns from `por-sync-agent/Sync-PorSnapshot.ps1`:

| ItemFile | Field |
| --- | --- |
| `KEY` | `porKey` |
| `NUM` | `porNum` |
| `Name` | `name` |
| `Category` | `category` |
| `QTY` | `qtyOnHand` (owned quantity, not “available this weekend”) |
| `RATE1`, else `SELL` | `ratePerDay` |
| `Inactive` | `inactive` |

`kind` is `product`, `service`, or `fee`. Merchandise is `product`. Once a row exists here, its `qtyOnHand` wins over the catalog mirror for that NUM/KEY.

## Transactions ← Transactions + TransactionItems

```json
{
  "porCntr": "24547",
  "porStatus": "RI",
  "customerPorKey": "10021",
  "customerName": "Jordan Lee",
  "eventStart": "2026-09-12",
  "eventEnd": "2026-09-12",
  "deliveryDate": "2026-09-11",
  "pickupDate": "2026-09-14",
  "fulfillment": "delivery",
  "lines": [
    {
      "porNum": "1003",
      "description": "Black Plastic Folding Chairs",
      "qty": 80,
      "unitRate": 1.75,
      "kind": "product"
    }
  ],
  "deliveryFee": 75,
  "totals": { "salesTax": 0, "damageWaiver": 0, "total": 0, "depositDue": 0 }
}
```

| SQL | Field |
| --- | --- |
| `Transactions.CNTR` | `porCntr` |
| `Transactions.STAT` | `porStatus` |
| `Transactions.DeliveryDate` | `deliveryDate` (first day gear is out) |
| `Transactions.PickupDate` | `pickupDate` (last day gear is out) |
| `TransactionItems.ITEM` | `lines[].porNum` — this is ItemFile.NUM, the same join the live sync uses |
| `TransactionItems.QTY` | `lines[].qty` |

`porStatus` first letter, matching the live sync: **Q** quote (does not reduce firm stock), **R** reservation including `RI` (holds stock), **O** out on rent (still holds). Send `status: "returned"` or `"cancelled"` when you know the contract is closed; those do not hold stock.

`totals` is optional. When you send numbers POR already calculated, they are kept. When you omit them, Command Center applies 8.517% tax and 5% damage waiver.

Put the delivery charge in `deliveryFee` **or** as a service line, not both.

## Payments ← PaymentFile

The snapshot query uses `PaymentFile.Date` and `PaymentFile.Amount`. Send a row only when you can tie it to a contract number.

```json
{
  "porPaymentId": "payment primary key",
  "porCntr": "24547",
  "amount": 150,
  "method": "card",
  "kind": "deposit",
  "paidAt": "2026-09-01T15:00:00.000Z"
}
```

Payments whose contract is not in this book yet are skipped (`skippedPayments`).

## Availability while both systems are live

`settings.includePorHolds` defaults to **true**.

- Firm and quote holds in `por-reservations.json` (the ENTERPRISE sync) reduce availability.
- Command Center bookings **with** `porCntr` are not counted again, so an import does not double-hold.
- Command Center bookings **without** `porCntr` (typed on the Bookings screen) are counted on top.

After POR is no longer taking contracts, POST `{ "settings": { "includePorHolds": false } }` so only this book holds stock. Do that only after Transactions have been imported, or existing POR jobs will look free.

## Example

```http
POST /api/bookings/import
Authorization: Bearer <POR_SYNC_SECRET>
Content-Type: application/json

{ "customers": [], "items": [], "transactions": [], "payments": [] }
```

Response: `{ "ok": true, "customers": 0, "items": 0, "transactions": 0, "payments": 0, "skippedPayments": 0 }`.
