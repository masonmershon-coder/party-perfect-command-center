/**
 * Pure rental math for the booking desk. No database, no Node APIs — the
 * Bookings screen imports this for a live preview and the server uses the
 * same functions when it saves.
 *
 * Tax, damage waiver, and deposit match lib/quote-engine.ts:
 *   subtotal → +8.517% sales tax → +5% damage waiver on merchandise only → total → 50% deposit.
 */

export const RENTAL_SALES_TAX_RATE = 0.08517;
export const RENTAL_DAMAGE_WAIVER_RATE = 0.05;
export const RENTAL_DEPOSIT_RATE = 0.5;

export type RentalLineKind = "product" | "service" | "fee";

export type RentalBookingStatus =
  | "quote"
  | "reserved"
  | "out"
  | "returned"
  | "cancelled";

export interface RentalMoneyLine {
  qty: number;
  unitRate: number;
  kind: RentalLineKind;
}

export interface RentalTotals {
  productSubtotal: number;
  serviceSubtotal: number;
  /** Included in serviceSubtotal. Shown on its own so the desk can edit it. */
  deliveryFee: number;
  subtotal: number;
  salesTax: number;
  salesTaxRate: number;
  damageWaiver: number;
  damageWaiverRate: number;
  damageWaiverWaived: boolean;
  total: number;
  /** 50% of total — the amount that reserves the date. */
  depositDue: number;
  /** Net of payments minus refunds. */
  paid: number;
  /** total − paid, never below zero. */
  balanceDue: number;
  /** depositDue − paid, never below zero. */
  depositRemaining: number;
}

export interface RentalWindow {
  eventStart: string;
  eventEnd: string;
  bufferDaysBefore: number;
  bufferDaysAfter: number;
  /** First day the gear is committed (event start minus the buffer). */
  outDate: string;
  /** Last day the gear is committed (event end plus the buffer). */
  backDate: string;
}

export interface AvailabilityRequestLine {
  porNum?: string;
  porKey?: string;
  itemId?: string;
  description?: string;
  qty: number;
  kind?: RentalLineKind;
}

export interface HoldLine {
  itemKey: string;
  altKey?: string;
  itemId?: string;
  qty: number;
  firm: boolean;
  outDate: string;
  backDate: string;
}

export interface RentalAvailabilityLine {
  identity: string;
  name: string;
  porNum: string;
  porKey: string;
  requested: number;
  qtyOnHand: number;
  firmHeld: number;
  softHeld: number;
  available: number;
  overbooked: boolean;
  /** Firm stock covers it, but unconfirmed quotes overlap the same dates. */
  tight: boolean;
  shortBy: number;
  /** No catalog or imported item matched this line, so on-hand qty is unknown. */
  unknownItem: boolean;
}

export interface HoldSourceLine {
  porNum?: string;
  porKey?: string;
  itemId?: string;
  qty: number;
  kind?: RentalLineKind;
}

export interface HoldSourceBooking {
  id: string;
  status: RentalBookingStatus;
  porCntr?: string;
  outDate: string;
  backDate: string;
  lines: HoldSourceLine[];
}

export interface PorHoldLine {
  itemKey: string;
  qty: number;
  delivery: string;
  pickup: string;
  firm: boolean;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export function roundMoney(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function clampInt(n: number, min: number, max: number): number {
  if (!Number.isFinite(n)) return min;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function isISODate(value: string): boolean {
  const m = DATE_RE.exec(value.trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  return (
    d.getUTCFullYear() === year &&
    d.getUTCMonth() === month - 1 &&
    d.getUTCDate() === day
  );
}

export function addDays(iso: string, days: number): string {
  const m = DATE_RE.exec(iso.trim());
  if (!m) return iso;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  d.setUTCDate(d.getUTCDate() + days);
  const y = d.getUTCFullYear();
  const mo = String(d.getUTCMonth() + 1).padStart(2, "0");
  const da = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${mo}-${da}`;
}

export function todayISO(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Inclusive date-range overlap. YYYY-MM-DD strings compare in calendar order. */
export function rangesOverlap(
  aStart: string,
  aEnd: string,
  bStart: string,
  bEnd: string,
): boolean {
  const as = (aStart || aEnd || "").trim();
  const ae = (aEnd || aStart || "").trim();
  const bs = (bStart || bEnd || "").trim();
  const be = (bEnd || bStart || "").trim();
  if (!as || !ae || !bs || !be) return false;
  return as <= be && bs <= ae;
}

export function defaultBuffers(fulfillment: "pickup" | "delivery"): {
  before: number;
  after: number;
} {
  // Delivery usually goes out the day before and comes back the day after.
  // Customer pickup holds only the event days unless staff add a buffer.
  if (fulfillment === "delivery") return { before: 1, after: 1 };
  return { before: 0, after: 0 };
}

export function rentalWindow(input: {
  eventStart: string;
  eventEnd?: string;
  fulfillment?: "pickup" | "delivery";
  bufferDaysBefore?: number;
  bufferDaysAfter?: number;
}): RentalWindow | { error: string } {
  const eventStart = String(input.eventStart || "").trim();
  const eventEnd = String(input.eventEnd || eventStart).trim();
  if (!isISODate(eventStart) || !isISODate(eventEnd)) {
    return { error: "Enter the event start and end as dates." };
  }
  if (eventEnd < eventStart) {
    return { error: "The event end is before the start." };
  }
  const defaults = defaultBuffers(input.fulfillment === "pickup" ? "pickup" : "delivery");
  const before = clampInt(
    input.bufferDaysBefore ?? defaults.before,
    0,
    14,
  );
  const after = clampInt(input.bufferDaysAfter ?? defaults.after, 0, 14);
  return {
    eventStart,
    eventEnd,
    bufferDaysBefore: before,
    bufferDaysAfter: after,
    outDate: addDays(eventStart, -before),
    backDate: addDays(eventEnd, after),
  };
}

export function lineTotal(qty: number, unitRate: number): number {
  const q = Math.max(0, qty || 0);
  const r = Math.max(0, unitRate || 0);
  return roundMoney(q * r);
}

export function computeRentalTotals(input: {
  lines: RentalMoneyLine[];
  deliveryFee?: number;
  waiveDamageWaiver?: boolean;
  paid?: number;
}): RentalTotals {
  let productSubtotal = 0;
  let serviceFromLines = 0;
  for (const line of input.lines || []) {
    const total = lineTotal(line.qty, line.unitRate);
    if (line.kind === "product") productSubtotal += total;
    else serviceFromLines += total;
  }
  productSubtotal = roundMoney(productSubtotal);
  const deliveryFee = roundMoney(Math.max(0, input.deliveryFee || 0));
  const serviceSubtotal = roundMoney(serviceFromLines + deliveryFee);
  const subtotal = roundMoney(productSubtotal + serviceSubtotal);
  const salesTax = roundMoney(subtotal * RENTAL_SALES_TAX_RATE);
  const waived = Boolean(input.waiveDamageWaiver);
  const damageWaiver = waived
    ? 0
    : roundMoney(productSubtotal * RENTAL_DAMAGE_WAIVER_RATE);
  const total = roundMoney(subtotal + salesTax + damageWaiver);
  const depositDue = roundMoney(total * RENTAL_DEPOSIT_RATE);
  const paid = roundMoney(input.paid || 0);
  return {
    productSubtotal,
    serviceSubtotal,
    deliveryFee,
    subtotal,
    salesTax,
    salesTaxRate: RENTAL_SALES_TAX_RATE,
    damageWaiver,
    damageWaiverRate: RENTAL_DAMAGE_WAIVER_RATE,
    damageWaiverWaived: waived,
    total,
    depositDue,
    paid,
    balanceDue: roundMoney(Math.max(0, total - paid)),
    depositRemaining: roundMoney(Math.max(0, depositDue - paid)),
  };
}

export function netPaid(
  payments: Array<{ bookingId: string; amount: number; kind: "deposit" | "payment" | "refund" }>,
  bookingId: string,
): number {
  let n = 0;
  for (const p of payments) {
    if (p.bookingId !== bookingId) continue;
    const amount = Math.max(0, p.amount || 0);
    n += p.kind === "refund" ? -amount : amount;
  }
  return roundMoney(n);
}

export function itemIdentity(line: {
  porNum?: string;
  porKey?: string;
  itemId?: string;
  description?: string;
}): string {
  const num = String(line.porNum || "").trim();
  if (num) return `num:${num}`;
  const key = String(line.porKey || "").trim();
  if (key) return `key:${key}`;
  const id = String(line.itemId || "").trim();
  if (id) return `id:${id}`;
  return `name:${String(line.description || "").trim().toLowerCase()}`;
}

export function holdCounts(status: RentalBookingStatus): "firm" | "soft" | "none" {
  if (status === "reserved" || status === "out") return "firm";
  if (status === "quote") return "soft";
  return "none";
}

/**
 * Map a Point of Rental STAT value onto a booking status.
 * The live sync treats the first letter: Q quote, R reservation, O out.
 * "RI" (seen on real reservation rows) stays a firm reservation.
 * Pass an explicit status from the importer when you know the contract is closed.
 */
export function statusFromPorStat(stat: string | undefined): RentalBookingStatus {
  const s = String(stat || "").trim().toUpperCase();
  if (!s) return "quote";
  if (s.startsWith("CAN") || s.startsWith("RET") || s === "CLOSED" || s === "VOID") {
    return s.startsWith("RET") || s === "CLOSED" ? "returned" : "cancelled";
  }
  const first = s[0];
  if (first === "X" || first === "V") return "cancelled";
  if (first === "O") return "out";
  if (first === "R") return "reserved";
  if (first === "Q") return "quote";
  return "quote";
}

export function bookingCountsTowardHolds(
  booking: { status: RentalBookingStatus; porCntr?: string },
  includePorHolds: boolean,
): boolean {
  if (holdCounts(booking.status) === "none") return false;
  // While the POR mirror is on, imported contracts are already in that mirror.
  if (includePorHolds && String(booking.porCntr || "").trim()) return false;
  return true;
}

export function collectHolds(input: {
  bookings: HoldSourceBooking[];
  porReservations: PorHoldLine[];
  includePorHolds: boolean;
  excludeBookingId?: string;
}): HoldLine[] {
  const holds: HoldLine[] = [];
  for (const booking of input.bookings) {
    if (booking.id && booking.id === input.excludeBookingId) continue;
    if (!bookingCountsTowardHolds(booking, input.includePorHolds)) continue;
    const firm = holdCounts(booking.status) === "firm";
    for (const line of booking.lines) {
      if (line.kind === "service" || line.kind === "fee") continue;
      const qty = Math.max(0, line.qty || 0);
      if (qty <= 0) continue;
      const itemKey = String(line.porNum || "").trim();
      const altKey = String(line.porKey || "").trim();
      const itemId = String(line.itemId || "").trim();
      if (!itemKey && !altKey && !itemId) continue;
      holds.push({
        itemKey,
        altKey: altKey || undefined,
        itemId: itemId || undefined,
        qty,
        firm,
        outDate: booking.outDate,
        backDate: booking.backDate,
      });
    }
  }
  if (input.includePorHolds) {
    for (const row of input.porReservations) {
      const itemKey = String(row.itemKey || "").trim();
      const qty = Math.max(0, row.qty || 0);
      if (!itemKey || qty <= 0) continue;
      holds.push({
        itemKey,
        qty,
        firm: Boolean(row.firm),
        outDate: row.delivery,
        backDate: row.pickup || row.delivery,
      });
    }
  }
  return holds;
}

function sameItem(
  line: AvailabilityRequestLine,
  hold: HoldLine,
): boolean {
  const num = String(line.porNum || "").trim();
  if (num && hold.itemKey && num === hold.itemKey) return true;
  const key = String(line.porKey || "").trim();
  if (key && hold.altKey && key === hold.altKey) return true;
  const id = String(line.itemId || "").trim();
  if (id && hold.itemId && id === hold.itemId) return true;
  return false;
}

export function availabilityForRequest(input: {
  lines: AvailabilityRequestLine[];
  outDate: string;
  backDate: string;
  qtyOnHandByNum: Map<string, number>;
  qtyOnHandByKey: Map<string, number>;
  qtyOnHandById: Map<string, number>;
  nameByNum: Map<string, string>;
  nameByKey: Map<string, string>;
  holds: HoldLine[];
}): RentalAvailabilityLine[] {
  const groups = new Map<
    string,
    { line: AvailabilityRequestLine; requested: number }
  >();
  for (const line of input.lines) {
    if (line.kind === "service" || line.kind === "fee") continue;
    const requested = Math.max(0, Math.round(line.qty || 0));
    if (requested <= 0) continue;
    const identity = itemIdentity(line);
    const prev = groups.get(identity);
    if (prev) prev.requested += requested;
    else groups.set(identity, { line, requested });
  }

  const out: RentalAvailabilityLine[] = [];
  for (const [identity, group] of groups) {
    const line = group.line;
    const num = String(line.porNum || "").trim();
    const key = String(line.porKey || "").trim();
    const id = String(line.itemId || "").trim();
    let qtyOnHand = 0;
    let known = false;
    if (id && input.qtyOnHandById.has(id)) {
      qtyOnHand = input.qtyOnHandById.get(id) || 0;
      known = true;
    } else if (num && input.qtyOnHandByNum.has(num)) {
      qtyOnHand = input.qtyOnHandByNum.get(num) || 0;
      known = true;
    } else if (key && input.qtyOnHandByKey.has(key)) {
      qtyOnHand = input.qtyOnHandByKey.get(key) || 0;
      known = true;
    }
    let firmHeld = 0;
    let softHeld = 0;
    for (const hold of input.holds) {
      if (!sameItem(line, hold)) continue;
      if (!rangesOverlap(input.outDate, input.backDate, hold.outDate, hold.backDate)) {
        continue;
      }
      if (hold.firm) firmHeld += hold.qty;
      else softHeld += hold.qty;
    }
    firmHeld = roundMoney(firmHeld);
    softHeld = roundMoney(softHeld);
    const available = Math.max(0, roundMoney(qtyOnHand - firmHeld));
    const unknownItem = !known;
    const overbooked = unknownItem || group.requested > available;
    const tight =
      !overbooked && group.requested > roundMoney(available - softHeld);
    const name =
      (num && input.nameByNum.get(num)) ||
      (key && input.nameByKey.get(key)) ||
      String(line.description || "").trim() ||
      key ||
      num ||
      "Item";
    out.push({
      identity,
      name,
      porNum: num,
      porKey: key,
      requested: group.requested,
      qtyOnHand,
      firmHeld,
      softHeld,
      available,
      overbooked,
      tight,
      shortBy: overbooked ? Math.max(0, roundMoney(group.requested - available)) : 0,
      unknownItem,
    });
  }
  return out;
}

export function availabilitySummary(
  lines: RentalAvailabilityLine[],
  outDate: string,
  backDate: string,
): { ok: boolean; summary: string } {
  const conflicts = lines.filter((l) => l.overbooked);
  const warnings = lines.filter((l) => l.tight);
  if (lines.length === 0) {
    return { ok: true, summary: "Add rental items to check these dates." };
  }
  if (conflicts.length === 0 && warnings.length === 0) {
    const held = lines.some((line) => line.firmHeld > 0);
    return {
      ok: true,
      summary: held
        ? `These dates work from ${outDate} through ${backDate}. Other reservations already have some of this gear, and this order still fits.`
        : `All ${lines.length} item(s) are free from ${outDate} through ${backDate}.`,
    };
  }
  if (conflicts.length === 0) {
    return {
      ok: true,
      summary: `Enough firm stock for ${outDate} through ${backDate}, but ${warnings.length} item(s) also sit on other quotes.`,
    };
  }
  const detail = conflicts
    .map((c) =>
      c.unknownItem
        ? `${c.name} is not in inventory`
        : `${c.name} is short ${c.shortBy}`,
    )
    .join("; ");
  return {
    ok: false,
    summary: `Overbooked ${outDate} through ${backDate}: ${detail}.`,
  };
}
