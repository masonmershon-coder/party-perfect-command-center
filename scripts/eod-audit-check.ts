import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildEodAudit,
  businessDate,
  mergeEodHistory,
  presentEodAudit,
  type EodAuditSource,
  type EodSnapshotView,
} from "../lib/eod-audit.ts";
import type { EodAudit, PorReservation } from "../lib/types.ts";

function snapshot(partial: Partial<EodSnapshotView> = {}): EodSnapshotView {
  return {
    syncedAt: "2026-12-08T01:30:00.000Z",
    openContracts: 4,
    deliveriesToday: 2,
    returnsDueToday: 1,
    arOpenBalance: 1200,
    arCustomerCount: 3,
    aging: {
      current: 200,
      days30: 0,
      days60: 0,
      days90: 0,
      days120Plus: 1000,
    },
    paymentsLast24h: { count: 2, volume: 450 },
    unitsOut: 40,
    categories: [{ name: "Chairs", quantity: 100, available: 60 }],
    ...partial,
  };
}

function source(overrides: Partial<EodAuditSource> = {}): EodAuditSource {
  return {
    now: new Date("2026-12-08T02:00:00.000Z"),
    generatedBy: "preview",
    snapshot: snapshot(),
    reservations: [],
    reservationsSyncedAt: "2026-12-08T01:40:00.000Z",
    catalogNames: { "1000": "White Chair" },
    quotes: [],
    bills: [],
    closedWithBalance: [],
    ...overrides,
  };
}

function line(
  partial: Partial<PorReservation> & Pick<PorReservation, "itemKey" | "status" | "delivery" | "pickup">,
): PorReservation {
  return {
    qty: 2,
    firm: partial.status.startsWith("Q") ? false : true,
    ...partial,
  };
}

function ids(audit: { findings: { id: string }[] }) {
  return audit.findings.map((finding) => finding.id);
}

const evening = new Date("2026-12-08T02:00:00.000Z");
assert.equal(businessDate(evening), "2026-12-07");
assert.equal(businessDate(new Date("2026-12-08T06:30:00.000Z")), "2026-12-08");

const fresh = buildEodAudit(
  source({
    reservations: [
      line({
        itemKey: "1000",
        status: "OI",
        delivery: "2026-12-07",
        pickup: "2026-12-07",
        contractNumber: "501",
        hasSignature: false,
        hasPhotos: false,
        qty: 10,
      }),
      line({
        itemKey: "1000",
        status: "O",
        delivery: "2026-12-01",
        pickup: "2026-12-05",
        qty: 4,
      }),
      line({
        itemKey: "1000",
        status: "R",
        delivery: "2026-12-02",
        pickup: "2026-12-09",
        qty: 3,
      }),
      line({
        itemKey: "9",
        status: "Q",
        delivery: "2026-12-07",
        pickup: "2026-12-08",
        firm: false,
        qty: 1,
      }),
      line({
        itemKey: "1000",
        status: "R",
        delivery: "2026-12-08",
        pickup: "2026-12-07",
        qty: 1,
      }),
    ],
    quotes: [
      {
        id: "q1",
        status: "draft",
        customerName: "Ada",
        eventDate: "2026-12-07",
        fulfillment: "delivery",
        overbooked: false,
      },
    ],
    bills: [
      {
        vendor: "Tent Supply Co.",
        description: "Frame tent maintenance & replacement parts",
        amount: 2450,
        status: "overdue",
        dueDate: "2026-03-20",
        seeded: true,
      },
      {
        vendor: "Real Linen Co",
        description: "Rush napkins",
        amount: 80,
        status: "overdue",
        dueDate: "2026-12-01",
        seeded: false,
      },
    ],
    closedWithBalance: [
      {
        contractNumber: "88",
        customerName: "Jordan",
        balance: 40,
        status: "I",
      },
    ],
  }),
);

assert.equal(fresh.businessDate, "2026-12-07");
assert.equal(fresh.summary.outLines, 1);
assert.equal(fresh.summary.outQty, 10);
assert.equal(fresh.lines.find((row) => row.kind === "out")?.name, "White Chair");
assert.ok(ids(fresh).includes("overdue"));
assert.ok(ids(fresh).includes("not-out-late"));
assert.ok(ids(fresh).includes("due-back-out"));
assert.ok(ids(fresh).includes("quotes-por"));
assert.ok(ids(fresh).includes("missing-signature"));
assert.ok(ids(fresh).includes("missing-photos"));
assert.ok(ids(fresh).includes("bad-dates"));
assert.ok(ids(fresh).includes("ar-old"));
assert.ok(ids(fresh).includes("closed-balance"));
assert.ok(ids(fresh).includes("showroom-quote"));
assert.ok(ids(fresh).includes("showroom-address"));
assert.ok(ids(fresh).includes("vendor-bills"));
assert.equal(
  fresh.findings.find((finding) => finding.id === "due-back-out")?.severity,
  "action",
);
assert.equal(fresh.summary.status, "attention");
assert.match(fresh.text, /\$1,000\.00|\$1000/);

const hidden = presentEodAudit(fresh, false);
assert.equal(hidden.summary.collected24h, null);
assert.equal(hidden.summary.openAr, null);
assert.equal(hidden.findings.some((finding) => finding.sensitive), false);
assert.ok(ids(hidden).includes("money-hidden"));
assert.doesNotMatch(hidden.text, /\$/);
assert.equal(
  hidden.findings.find((finding) => finding.id === "money-hidden")?.severity,
  "action",
);

const morning = buildEodAudit(
  source({
    now: new Date("2026-12-07T15:00:00.000Z"),
    reservationsSyncedAt: "2026-12-07T14:00:00.000Z",
    snapshot: snapshot({ syncedAt: "2026-12-07T14:30:00.000Z" }),
    reservations: [
      line({
        itemKey: "1000",
        status: "O",
        delivery: "2026-12-06",
        pickup: "2026-12-07",
        qty: 2,
      }),
    ],
  }),
);
assert.equal(morning.businessDate, "2026-12-07");
assert.equal(
  morning.findings.find((finding) => finding.id === "due-back-out")?.severity,
  "watch",
);

const stale = buildEodAudit(
  source({
    now: evening,
    reservationsSyncedAt: "2026-08-07T00:00:00.000Z",
    snapshot: null,
    reservations: [
      line({
        itemKey: "1000",
        status: "O",
        delivery: "2026-08-01",
        pickup: "2026-08-10",
        qty: 6,
      }),
      line({
        itemKey: "1000",
        status: "R",
        delivery: "2026-09-01",
        pickup: "2026-12-20",
        qty: 9,
      }),
    ],
  }),
);
assert.ok(ids(stale).includes("reservations-stale"));
assert.equal(ids(stale).includes("overdue"), false);
assert.equal(ids(stale).includes("not-out-late"), false);
assert.equal(stale.summary.overdueLines, 1);
assert.equal(stale.lines.some((row) => row.kind === "overdue"), false);

const checkedIn = buildEodAudit(
  source({
    snapshot: snapshot({
      returnsDueToday: 5,
      deliveriesToday: 0,
      aging: { current: 10, days30: 0, days60: 0, days90: 0, days120Plus: 0 },
      arOpenBalance: 10,
      categories: [],
    }),
    reservations: [],
  }),
);
assert.ok(ids(checkedIn).includes("reservations-empty"));

const quietClose = buildEodAudit(
  source({
    snapshot: snapshot({
      openContracts: 0,
      deliveriesToday: 0,
      returnsDueToday: 4,
      aging: { current: 0, days30: 0, days60: 0, days90: 0, days120Plus: 0 },
      arOpenBalance: 0,
      arCustomerCount: 0,
      paymentsLast24h: { count: 0, volume: 0 },
      categories: [],
    }),
    reservations: [],
  }),
);
assert.ok(ids(quietClose).includes("pickups-clear"));
assert.equal(ids(quietClose).includes("reservations-empty"), false);

const clearish = buildEodAudit(
  source({
    snapshot: snapshot({
      deliveriesToday: 0,
      returnsDueToday: 0,
      openContracts: 0,
      arOpenBalance: 0,
      arCustomerCount: 0,
      aging: { current: 0, days30: 0, days60: 0, days90: 0, days120Plus: 0 },
      paymentsLast24h: { count: 0, volume: 0 },
      categories: [{ name: "FEE - Delivery", quantity: 1, available: 50 }],
    }),
    reservations: [
      line({
        itemKey: "1000",
        status: "O",
        delivery: "2026-12-07",
        pickup: "2026-12-10",
        hasSignature: true,
        qty: 1,
      }),
    ],
  }),
);
assert.equal(ids(clearish).includes("missing-signature"), false);
assert.equal(ids(clearish).includes("inventory-qty"), false);
assert.equal(clearish.summary.status, "clear");
assert.ok(ids(clearish).includes("all-clear"));

const broken = buildEodAudit(
  source({
    snapshot: snapshot({
      categories: [{ name: "Glass", quantity: 10, available: 40 }],
      deliveriesToday: 0,
      returnsDueToday: 0,
      aging: { current: 0, days30: 0, days60: 0, days90: 0, days120Plus: 0 },
      arOpenBalance: 0,
      arCustomerCount: 0,
      paymentsLast24h: { count: 1, volume: 0 },
    }),
    reservations: [],
  }),
);
assert.ok(ids(broken).includes("inventory-qty"));
assert.ok(ids(broken).includes("payments-mismatch"));

const saved = buildEodAudit(source({ generatedBy: "manual" }));
const again = buildEodAudit(
  source({
    generatedBy: "cron",
    now: new Date("2026-12-08T02:10:00.000Z"),
  }),
);
const history = mergeEodHistory([saved as EodAudit], again);
assert.equal(history.length, 1);
assert.equal(history[0]?.generatedBy, "cron");

const raw = JSON.parse(
  readFileSync(new URL("../data/por-reservations.json", import.meta.url), "utf8"),
) as { syncedAt: string; reservations: PorReservation[] };
const fromFile = buildEodAudit(
  source({
    snapshot: null,
    reservations: raw.reservations,
    reservationsSyncedAt: raw.syncedAt,
    catalogNames: { "1000": "White Chair" },
  }),
);
assert.equal(fromFile.summary.reservationTrusted, false);
assert.equal(fromFile.summary.dueBackOpenLines, 7);
assert.equal(fromFile.summary.dueBackOpenQty, 27);
assert.equal(fromFile.summary.overdueLines, 115);
assert.equal(ids(fromFile).includes("overdue"), false);
assert.ok(ids(fromFile).includes("reservations-stale"));
assert.ok(fromFile.text.includes("end-of-day audit"));

console.log("eod audit checks passed");
