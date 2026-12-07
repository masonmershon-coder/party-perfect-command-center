/**
 * Pure rental-math checks. No network, no Redis.
 *   node --experimental-strip-types scripts/test-rental-calc.ts
 */
import assert from "node:assert/strict";
import {
  addDays,
  availabilityForRequest,
  availabilitySummary,
  collectHolds,
  computeRentalTotals,
  rangesOverlap,
  rentalWindow,
  statusFromPorStat,
  type HoldLine,
} from "../lib/rental-calc.ts";

function eq(actual: unknown, expected: unknown, label: string) {
  assert.deepEqual(actual, expected, label);
  console.log("ok", label);
}

const windowed = rentalWindow({
  eventStart: "2026-09-12",
  eventEnd: "2026-09-12",
  fulfillment: "delivery",
});
assert.ok(!("error" in windowed));
if ("error" in windowed) throw new Error("window");
eq(windowed.outDate, "2026-09-11", "delivery buffer starts the day before");
eq(windowed.backDate, "2026-09-13", "delivery buffer ends the day after");
eq(addDays("2026-03-01", -1), "2026-02-28", "buffer crosses February");

const pickup = rentalWindow({
  eventStart: "2026-09-12",
  fulfillment: "pickup",
});
assert.ok(!("error" in pickup));
if ("error" in pickup) throw new Error("pickup");
eq(pickup.outDate, "2026-09-12", "customer pickup has no default buffer");
eq(pickup.backDate, "2026-09-12", "customer pickup ends on the event day");

eq(rangesOverlap("2026-09-11", "2026-09-14", "2026-09-14", "2026-09-14"), true, "inclusive overlap on the last day");
eq(rangesOverlap("2026-09-11", "2026-09-14", "2026-09-15", "2026-09-16"), false, "the next day does not overlap");

eq(statusFromPorStat("RI"), "reserved", "RI is a firm reservation");
eq(statusFromPorStat("O"), "out", "O is out on rent");
eq(statusFromPorStat("Q"), "quote", "Q is a quote");
eq(statusFromPorStat("Cancelled"), "cancelled", "cancelled releases the hold");

const totals = computeRentalTotals({
  lines: [{ qty: 10, unitRate: 1.75, kind: "product" }],
  deliveryFee: 75,
  paid: 50,
});
eq(totals.productSubtotal, 17.5, "merchandise subtotal");
eq(totals.serviceSubtotal, 75, "delivery sits with services");
eq(totals.salesTax, 7.88, "Tulsa tax on items plus delivery");
eq(totals.damageWaiver, 0.88, "waiver is 5% of merchandise only");
eq(totals.total, 101.26, "total");
eq(totals.depositDue, 50.63, "half down");
eq(totals.balanceDue, 51.26, "balance after a $50 payment");
eq(totals.depositRemaining, 0.63, "deposit still short of 50%");

const waived = computeRentalTotals({
  lines: [{ qty: 10, unitRate: 1.75, kind: "product" }],
  waiveDamageWaiver: true,
});
eq(waived.damageWaiver, 0, "waiver can be turned off");

const holds: HoldLine[] = [
  {
    itemKey: "1000",
    qty: 120,
    firm: true,
    outDate: "2026-09-11",
    backDate: "2026-09-14",
  },
  {
    itemKey: "1000",
    qty: 100,
    firm: true,
    outDate: "2026-09-17",
    backDate: "2026-09-19",
  },
  {
    itemKey: "1000",
    qty: 40,
    firm: false,
    outDate: "2026-09-11",
    backDate: "2026-09-13",
  },
];

const lines = availabilityForRequest({
  lines: [{ porNum: "1000", description: "Brown chair", qty: 200, kind: "product" }],
  outDate: "2026-09-11",
  backDate: "2026-09-13",
  qtyOnHandByNum: new Map([["1000", 289]]),
  qtyOnHandByKey: new Map(),
  qtyOnHandById: new Map(),
  nameByNum: new Map([["1000", "Brown Plastic Folding Chair"]]),
  nameByKey: new Map(),
  holds,
});
eq(lines[0].firmHeld, 120, "only the overlapping firm hold counts");
eq(lines[0].softHeld, 40, "overlapping quote is a soft hold");
eq(lines[0].available, 169, "owned minus firm");
eq(lines[0].overbooked, true, "200 is more than 169");
eq(lines[0].shortBy, 31, "short by 31");

const later = availabilityForRequest({
  lines: [{ porNum: "1000", qty: 50, kind: "product", description: "Brown chair" }],
  outDate: "2026-09-20",
  backDate: "2026-09-21",
  qtyOnHandByNum: new Map([["1000", 289]]),
  qtyOnHandByKey: new Map(),
  qtyOnHandById: new Map(),
  nameByNum: new Map(),
  nameByKey: new Map(),
  holds,
});
eq(later[0].overbooked, false, "a later weekend does not see September 11 holds");
eq(later[0].available, 289, "full owned qty when nothing overlaps");

const fromBook = collectHolds({
  includePorHolds: true,
  porReservations: [
    { itemKey: "1003", qty: 10, delivery: "2026-10-01", pickup: "2026-10-02", firm: true },
  ],
  bookings: [
    {
      id: "native",
      status: "reserved",
      outDate: "2026-10-01",
      backDate: "2026-10-02",
      lines: [{ porNum: "1003", qty: 4, kind: "product" }],
    },
    {
      id: "imported",
      status: "reserved",
      porCntr: "999",
      outDate: "2026-10-01",
      backDate: "2026-10-02",
      lines: [{ porNum: "1003", qty: 10, kind: "product" }],
    },
  ],
});
const native = fromBook.filter((h) => h.qty === 4);
const imported = fromBook.filter((h) => h.altKey == null && h.qty === 10 && h.itemKey === "1003");
eq(native.length, 1, "a Command Center reservation counts on top of POR");
eq(imported.length, 1, "the imported copy is not added again while POR holds are on");

const summary = availabilitySummary(lines, "2026-09-11", "2026-09-13");
eq(summary.ok, false, "summary blocks a short reservation");

console.log("rental calc checks passed");
