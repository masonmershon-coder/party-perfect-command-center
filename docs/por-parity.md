# Point of Rental parity

Honest snapshot of Command Center against the core of a rental counter (quotes, contracts, stock, money). Party Perfect is replacing Point of Rental. Until the importer has loaded history and the shop stops writing contracts in POR, availability still counts the live POR reservation mirror.

Statuses: **Have** / **Partial** / **Missing**.

| Piece | Status | Where it lives | What is still missing |
| --- | --- | --- | --- |
| Quotes | Have | Showroom builder: `app/components/dashboard/quoting-section.tsx`, `lib/quote-engine.ts`, `lib/quote-queue.ts`. Contract quotes: `app/components/dashboard/bookings-section.tsx`, `lib/rental-book.ts`. | The photo/ticket builder does not itself hold gear. Use **Hold inventory** to copy a showroom quote into Bookings. |
| Quote → reservation | Have | `reserveRentalBooking` in `lib/rental-book.ts`. Confirm on the Bookings screen. A quote is a warning only; a reservation holds quantity for the whole out/back window. | Confirming here does not write back into Point of Rental. During the overlap, do not also key the same job into POR or it will be held twice. |
| Inventory, quantity on hand | Partial | Owned qty comes from the ItemFile mirror `lib/por-catalog.ts` (`qty`, joined on `num`) or from imported rows in `rental-items.json`. The Inventory tab (`app/api/inventory/route.ts`, `app/components/dashboard/inventory-section.tsx`) is still a read-only POR snapshot when sync is present. | Warehouse counts are not edited in Command Center yet. The importer should upsert ItemFile into `rental-items.json` (see `docs/RENTAL_BOOK.md`). |
| Availability by date range | Have | `lib/rental-calc.ts` (`rentalWindow`, `rangesOverlap`) and `POST /api/bookings/availability`. Staff pick event start/end plus a delivery/pickup buffer. Delivery defaults to the day before and the day after; customer pickup defaults to the event days only. | The older Quoting check (`lib/por-availability.ts`, `POST /api/quote/availability`) is still a single event date. Bookings is the one that uses the full window. |
| Conflicts and overbooking | Have | Same availability call. Firm holds (POR status R/O, and Command Center reservations or out-on-rent) reduce what is left. Other quotes are a warning (`tight`) and do not block. Confirming when stock is short returns 409 unless someone types a reason (`overbookOverride` on the booking). | — |
| Deposits, payments, balance due | Have | On each booking: 50% deposit, payments, refunds, balance due. `addRentalPayment` in `lib/rental-book.ts`. Rates match `lib/quote-engine.ts`. | The Bookkeeping tab is still bills plus the POR accounts-receivable snapshot (`app/api/bookkeeping/route.ts`, `lib/storage.ts`). It is not this contract ledger. |
| Damage waiver and taxes | Have | 8.517% sales tax on items + delivery/services. 5% damage waiver on rental items only, with a checkbox to waive it. `computeRentalTotals` in `lib/rental-calc.ts`. | Still the same rates as the paper ticket. Confirm against a real POR PDF before treating them as final. |
| Pickup and return | Partial | On a reservation: **Mark picked up / out** keeps the hold; **Mark returned** or **Cancel** releases it. `setRentalBookingStatus` in `lib/rental-book.ts`. | No truck, route, or driver board. That is the separate delivery workflow. Today's delivery/return counts on the dashboard still come from the POR snapshot (`lib/por-snapshot.ts`). |
| Customer history | Have | Customers live in `rental-customers.json`. The same phone number reuses the customer. The booking screen lists their other jobs. | Not a full CRM. The importer upserts CustomerFile on `porCusKey`. |
| Reports | Partial | Weekly recap only: `app/api/reports/route.ts`, `lib/weekly-recap.ts`. POR money totals ride along on the snapshot. | No contract, utilization, or end-of-day rental report in this change. That work is the separate end-of-day audit. |

## What this change added

Bookings is the missing counter: date range, live availability against real on-hand quantity and other holds, quote vs reservation, tax, delivery fee, damage waiver, deposit, and balance due.

Showroom Quoting is unchanged as a proposal writer, plus a **Hold inventory** button that copies a saved quote into Bookings without reserving it yet.

## Left to other work on purpose

- End-of-day audit and rental reports
- Time clock
- Delivery routes and driver workflow
- The POR importer itself (it should load into the model in `docs/RENTAL_BOOK.md`, not into a second schema)
