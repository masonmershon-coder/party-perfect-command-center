import assert from "node:assert/strict";
import {
  applyDeliveryAction,
  applyPorDeliveryPush,
  emptyBoard,
  isDriverFacingItem,
  parseItemLines,
  porActivityOnDate,
  porStopId,
  visibleStops,
} from "../lib/delivery";
import type { SavedQuote } from "../lib/types";

const now = "2026-12-07T18:00:00.000Z";

const quote = {
  id: "q_test",
  createdBy: "showroom",
  createdAt: now,
  updatedAt: now,
  status: "sent",
  customer: {
    customerName: "Ada Lovelace",
    customerPhone: "918-555-0100",
    customerEmail: "ada@example.com",
    eventDate: "2026-12-07",
    eventStartTime: "10:00",
    fulfillment: "delivery",
    deliveryAddress: "100 Riverside Dr, Tulsa OK",
    venue: "Back yard",
    notes: "Gate code 1234",
  },
  quote: {
    productLines: [
      {
        qty: 10,
        description: "60 inch round table",
        unitRate: 12,
        kind: "product",
        lineTotal: 120,
      },
    ],
    serviceLines: [
      {
        qty: 1,
        description: "Delivery Fee",
        unitRate: 50,
        kind: "service",
        lineTotal: 50,
      },
    ],
    totals: {
      productSubtotal: 120,
      serviceSubtotal: 50,
      subtotal: 170,
      salesTax: 0,
      damageWaiver: 0,
      total: 170,
      deposit: 0,
    },
    notes: [],
  },
  emailDraft: "",
  ticketText: "",
} as SavedQuote;

assert.equal(isDriverFacingItem("Delivery Fee"), false);
assert.deepEqual(parseItemLines("10 60 inch rounds\nchairs"), [
  { qty: 10, name: "60 inch rounds" },
  { qty: 1, name: "chairs" },
]);

let result = applyDeliveryAction(
  emptyBoard(),
  { action: "import-quote", quoteId: "q_test" },
  { now, quotes: [quote] },
);
assert.equal(result.error, undefined);
assert.equal(result.board.stops.length, 1);
assert.equal(result.board.stops[0].address, "100 Riverside Dr, Tulsa OK");
assert.equal(result.board.stops[0].items.length, 1);
assert.equal(result.board.stops[0].items[0].name, "60 inch round table");
assert.ok(result.board.stops[0].notes.includes("Gate code 1234"));

const stopId = result.board.stops[0].id;
result = applyDeliveryAction(
  result.board,
  { action: "patch", id: stopId, truckId: "isuzu-1", crew: ["Jorge A", "Jorge A", "Vince"] },
  { now },
);
assert.deepEqual(result.board.stops[0].crew, ["Jorge A", "Vince"]);
result = applyDeliveryAction(
  result.board,
  { action: "status", id: stopId, status: "loaded", by: "Jorge A" },
  { now },
);
assert.equal(result.board.stops[0].status, "loaded");

result = applyDeliveryAction(
  result.board,
  { action: "add", date: "2026-12-07", kind: "delivery", customerName: "No Address" },
  { now },
);
assert.match(result.error || "", /address/i);

result = applyDeliveryAction(
  result.board,
  {
    action: "add",
    date: "2026-12-07",
    kind: "pickup",
    customerName: "Grace Hopper",
    address: "200 Boston Ave, Tulsa OK",
    itemsText: "4 x bars",
  },
  { now },
);
assert.equal(result.error, undefined);
const pickupManual = result.board.stops.find((stop) => stop.customerName === "Grace Hopper");
assert.ok(pickupManual);
assert.equal(pickupManual?.items[0].qty, 4);

const ids = visibleStops(result.board, "2026-12-07")
  .filter((stop) => !stop.truckId)
  .map((stop) => stop.id);
assert.ok(ids.length >= 1);
result = applyDeliveryAction(
  result.board,
  { action: "reorder", date: "2026-12-07", truckId: null, ids: [...ids].reverse() },
  { now },
);
assert.equal(result.error, undefined);

result = applyDeliveryAction(
  result.board,
  {
    action: "issue",
    id: stopId,
    itemName: "60 inch round table",
    kind: "damaged",
    qty: 1,
    note: "Bent leg",
    by: "Jorge A",
  },
  { now },
);
assert.equal(result.board.stops.find((stop) => stop.id === stopId)?.status, "issue");
assert.equal(result.board.stops.find((stop) => stop.id === stopId)?.issues[0].kind, "damaged");

const por = applyPorDeliveryPush(
  result.board,
  {
    windowStart: "2026-12-06",
    windowEnd: "2026-12-28",
    jobs: [
      {
        contract: "5501",
        customerName: "Party at the park",
        phone: "918-555-0199",
        address: "1 River Parks Dr, Tulsa OK",
        deliveryDate: "2026-12-07",
        pickupDate: "2026-12-08",
        items: [
          { name: "Frame tent 20x20", qty: 1 },
          { name: "Delivery Fee", qty: 1 },
        ],
      },
    ],
  },
  now,
);
const porDelivery = por.stops.find((stop) => stop.id === porStopId("5501", "delivery"));
const porPickup = por.stops.find((stop) => stop.id === porStopId("5501", "pickup"));
assert.ok(porDelivery);
assert.equal(porDelivery?.date, "2026-12-07");
assert.equal(porDelivery?.items.length, 1);
assert.equal(porPickup?.date, "2026-12-08");
assert.equal(porPickup?.kind, "pickup");

const progressed = applyDeliveryAction(
  por,
  { action: "status", id: porDelivery!.id, status: "en_route", by: "Zach M" },
  { now },
);
const kept = applyPorDeliveryPush(
  progressed.board,
  {
    windowStart: "2026-12-06",
    windowEnd: "2026-12-28",
    jobs: [
      {
        contract: "5501",
        customerName: "Party at the park",
        address: "9 New St, Tulsa OK",
        deliveryDate: "2026-12-07",
        pickupDate: "2026-12-08",
        items: [{ name: "Frame tent 20x20", qty: 1 }],
      },
    ],
  },
  now,
);
const still = kept.stops.find((stop) => stop.id === porDelivery!.id);
assert.equal(still?.status, "en_route");
assert.equal(still?.address, "9 New St, Tulsa OK");
assert.equal(still?.statusBy, "Zach M");

const removed = applyDeliveryAction(kept, { action: "remove", id: porDelivery!.id }, { now });
assert.equal(
  removed.board.stops.find((stop) => stop.id === porDelivery!.id)?.hiddenBy,
  "staff",
);
const resurrect = applyPorDeliveryPush(
  removed.board,
  {
    windowStart: "2026-12-06",
    windowEnd: "2026-12-28",
    jobs: [
      {
        contract: "5501",
        customerName: "Party at the park",
        address: "9 New St, Tulsa OK",
        deliveryDate: "2026-12-07",
        items: [{ name: "Frame tent 20x20", qty: 1 }],
      },
    ],
  },
  now,
);
assert.equal(
  resurrect.stops.find((stop) => stop.id === porDelivery!.id)?.hiddenBy,
  "staff",
);

const counts = porActivityOnDate(
  [
    { itemKey: "1", qty: 4, delivery: "2026-12-07", pickup: "2026-12-07", status: "O", firm: true },
    { itemKey: "2", qty: 1, delivery: "2026-12-07", pickup: "2026-12-07", status: "Q", firm: false },
  ],
  "2026-12-07",
);
assert.equal(counts.firmOutLines, 1);
assert.equal(counts.firmOutQty, 4);
assert.equal(counts.softOutLines, 1);
assert.equal(counts.firmBackLines, 1);

const day = visibleStops(resurrect, "2026-12-07").map((stop) => stop.customerName);
assert.ok(day.includes("Ada Lovelace"));
assert.ok(!day.includes("Party at the park"));

console.log("delivery checks ok");
