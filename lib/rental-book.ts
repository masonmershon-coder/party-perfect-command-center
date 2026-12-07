import { readDurableJson, writeDurableJson } from "@/lib/durable-json";
import { getPorCatalog, scoreName } from "@/lib/por-catalog";
import { getReservations } from "@/lib/por-availability";
import type { PorCatalogItem } from "@/lib/types";
import {
  availabilityForRequest,
  availabilitySummary,
  collectHolds,
  computeRentalTotals,
  isISODate,
  lineTotal,
  netPaid,
  rentalWindow,
  roundMoney,
  type HoldSourceBooking,
  type RentalAvailabilityLine,
  type RentalBookingStatus,
  type RentalLineKind,
  type RentalTotals,
  type RentalWindow,
} from "@/lib/rental-calc";

/**
 * Command Center rental book. Durable keys (see docs/RENTAL_BOOK.md):
 *   rental-book-meta.json
 *   rental-customers.json
 *   rental-items.json      ItemFile overlay. Empty → use the POR catalog mirror.
 *   rental-bookings.json   Transactions + TransactionItems
 *   rental-payments.json
 */

export const RENTAL_META_KEY = "rental-book-meta.json";
export const RENTAL_CUSTOMERS_KEY = "rental-customers.json";
export const RENTAL_ITEMS_KEY = "rental-items.json";
export const RENTAL_BOOKINGS_KEY = "rental-bookings.json";
export const RENTAL_PAYMENTS_KEY = "rental-payments.json";

export type { RentalAvailabilityLine, RentalBookingStatus, RentalTotals };

export class RentalBookError extends Error {
  code: "overbooked" | "invalid";
  availability?: AvailabilityReport;
  constructor(
    message: string,
    code: "overbooked" | "invalid",
    availability?: AvailabilityReport,
  ) {
    super(message);
    this.name = "RentalBookError";
    this.code = code;
    this.availability = availability;
  }
}

export interface RentalBookSettings {
  /**
   * When true, contracts still living in the POR reservation mirror reduce
   * availability. Bookings with porCntr are not counted a second time.
   * Turn off after Point of Rental stops taking contracts.
   */
  includePorHolds: boolean;
}

export interface RentalBookMeta {
  version: 1;
  updatedAt: string;
  nextNumber: number;
  settings: RentalBookSettings;
}

export interface RentalCustomer {
  id: string;
  /** CustomerFile primary key. Importer upserts on this. */
  porCusKey?: string;
  name: string;
  company?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RentalItem {
  id: string;
  /** ItemFile.KEY */
  porKey?: string;
  /** ItemFile.NUM — TransactionItems.ITEM joins here */
  porNum?: string;
  name: string;
  category?: string;
  /** Owned quantity (ItemFile.QTY), not "left this weekend". */
  qtyOnHand: number;
  ratePerDay: number;
  kind: RentalLineKind;
  inactive?: boolean;
  updatedAt: string;
}

export interface RentalBookingLine {
  id: string;
  itemId?: string;
  porKey?: string;
  porNum?: string;
  description: string;
  qty: number;
  unitRate: number;
  kind: "product" | "service";
  lineTotal: number;
}

export interface RentalPayment {
  id: string;
  bookingId: string;
  customerId: string;
  amount: number;
  method: "card" | "cash" | "check" | "other";
  kind: "deposit" | "payment" | "refund";
  note?: string;
  paidAt: string;
  /** PaymentFile id. Importer upserts on this. */
  porPaymentId?: string;
}

export interface RentalOverbookOverride {
  reason: string;
  by: string;
  at: string;
  summary: string;
}

export interface RentalBooking {
  id: string;
  /** Q-1042 while it is a quote, R-1042 once it holds inventory. */
  number: string;
  /** Transactions.CNTR when the importer loaded this contract. */
  porCntr?: string;
  /** Raw STAT from Point of Rental (Q, R, O, RI, …). */
  porStatus?: string;
  status: RentalBookingStatus;
  customerId: string;
  salesRep?: string;
  eventStart: string;
  eventEnd: string;
  eventStartTime?: string;
  bufferDaysBefore: number;
  bufferDaysAfter: number;
  outDate: string;
  backDate: string;
  fulfillment: "pickup" | "delivery";
  venue?: string;
  deliveryAddress?: string;
  guestCount?: string;
  notes?: string;
  lines: RentalBookingLine[];
  totals: RentalTotals;
  createdAt: string;
  updatedAt: string;
  createdBy: string;
  convertedAt?: string;
  /** Showroom queue id, so Hold inventory does not create a second copy. */
  savedQuoteId?: string;
  source: "command-center" | "por-import";
  overbookOverride?: RentalOverbookOverride;
}

export interface RentalItemHit {
  itemId?: string;
  porKey: string;
  porNum: string;
  name: string;
  category?: string;
  qtyOnHand: number;
  ratePerDay: number;
  kind: RentalLineKind;
  source: "book" | "catalog";
  score: number;
}

export interface BookingDraftLine {
  porKey?: string;
  porNum?: string;
  itemId?: string;
  description: string;
  qty: number;
  unitRate: number;
  kind?: "product" | "service";
}

export interface BookingCustomerInput {
  id?: string;
  porCusKey?: string;
  name?: string;
  company?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  notes?: string;
}

export interface BookingWriteInput {
  customer: BookingCustomerInput;
  eventStart: string;
  eventEnd?: string;
  eventStartTime?: string;
  fulfillment?: "pickup" | "delivery";
  bufferDaysBefore?: number;
  bufferDaysAfter?: number;
  venue?: string;
  deliveryAddress?: string;
  guestCount?: string;
  notes?: string;
  salesRep?: string;
  deliveryFee?: number;
  waiveDamageWaiver?: boolean;
  lines: BookingDraftLine[];
  createdBy?: string;
}

export interface AvailabilityReport {
  ok: boolean;
  summary: string;
  outDate: string;
  backDate: string;
  lines: RentalAvailabilityLine[];
}

export interface RentalContext {
  meta: RentalBookMeta;
  customers: RentalCustomer[];
  items: RentalItem[];
  bookings: RentalBooking[];
  payments: RentalPayment[];
  catalog: PorCatalogItem[];
  porReservations: Array<{
    itemKey: string;
    qty: number;
    delivery: string;
    pickup: string;
    firm: boolean;
  }>;
}

function newId(prefix: string) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function clip(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

function phoneDigits(value: string | undefined): string {
  return String(value || "").replace(/\D/g, "");
}

function emptyMeta(): RentalBookMeta {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    nextNumber: 1001,
    settings: { includePorHolds: true },
  };
}

async function readMeta(): Promise<RentalBookMeta> {
  const raw = await readDurableJson<RentalBookMeta>(RENTAL_META_KEY, emptyMeta());
  return {
    ...emptyMeta(),
    ...raw,
    version: 1,
    nextNumber:
      typeof raw?.nextNumber === "number" && raw.nextNumber >= 1000
        ? Math.round(raw.nextNumber)
        : 1001,
    settings: { includePorHolds: raw?.settings?.includePorHolds !== false },
  };
}

async function readList<T>(key: string): Promise<T[]> {
  const raw = await readDurableJson<T[]>(key, []);
  return Array.isArray(raw) ? raw : [];
}

export async function saveRentalMeta(
  meta: RentalBookMeta,
  patch?: Partial<RentalBookMeta>,
) {
  const next: RentalBookMeta = {
    ...meta,
    ...patch,
    version: 1,
    updatedAt: new Date().toISOString(),
    settings: patch?.settings || meta.settings,
  };
  await writeDurableJson(RENTAL_META_KEY, next);
  return next;
}

export function normalizeLines(lines: BookingDraftLine[]): RentalBookingLine[] {
  return (Array.isArray(lines) ? lines : [])
    .slice(0, 200)
    .map((line) => {
      const kind = line.kind === "service" ? "service" : "product";
      const qty = Math.max(0, Math.min(100000, Math.round(Number(line.qty) || 0)));
      const unitRate = roundMoney(
        Math.max(0, Math.min(100000, Number(line.unitRate) || 0)),
      );
      return {
        id: newId("ln"),
        itemId: clip(line.itemId, 80) || undefined,
        porKey: clip(line.porKey, 80) || undefined,
        porNum: clip(line.porNum, 80) || undefined,
        description: clip(line.description, 200) || "Item",
        qty,
        unitRate,
        kind,
        lineTotal: lineTotal(qty, unitRate),
      } satisfies RentalBookingLine;
    })
    .filter((line) => line.qty > 0);
}

export function moneyFor(
  lines: RentalBookingLine[],
  input: { deliveryFee?: number; waiveDamageWaiver?: boolean },
  paid: number,
): RentalTotals {
  return computeRentalTotals({
    lines: lines.map((l) => ({ qty: l.qty, unitRate: l.unitRate, kind: l.kind })),
    deliveryFee: input.deliveryFee,
    waiveDamageWaiver: input.waiveDamageWaiver,
    paid,
  });
}

function buildStockMaps(catalog: PorCatalogItem[], items: RentalItem[]) {
  const qtyOnHandByNum = new Map<string, number>();
  const qtyOnHandByKey = new Map<string, number>();
  const qtyOnHandById = new Map<string, number>();
  const nameByNum = new Map<string, string>();
  const nameByKey = new Map<string, string>();
  for (const item of catalog) {
    const num = String(item.num || "").trim();
    const key = String(item.sku || "").trim();
    if (num) {
      qtyOnHandByNum.set(num, item.qty || 0);
      nameByNum.set(num, item.name);
    }
    if (key) {
      qtyOnHandByKey.set(key, item.qty || 0);
      nameByKey.set(key, item.name);
    }
  }
  // Imported ItemFile rows replace the sync mirror for that SKU.
  for (const item of items) {
    if (item.inactive) continue;
    const num = String(item.porNum || "").trim();
    const key = String(item.porKey || "").trim();
    if (num) {
      qtyOnHandByNum.set(num, item.qtyOnHand || 0);
      nameByNum.set(num, item.name);
    }
    if (key) {
      qtyOnHandByKey.set(key, item.qtyOnHand || 0);
      nameByKey.set(key, item.name);
    }
    qtyOnHandById.set(item.id, item.qtyOnHand || 0);
  }
  return { qtyOnHandByNum, qtyOnHandByKey, qtyOnHandById, nameByNum, nameByKey };
}

export async function loadRentalContext(): Promise<RentalContext> {
  const [meta, customers, items, bookings, payments, catalog, reservations] =
    await Promise.all([
      readMeta(),
      readList<RentalCustomer>(RENTAL_CUSTOMERS_KEY),
      readList<RentalItem>(RENTAL_ITEMS_KEY),
      readList<RentalBooking>(RENTAL_BOOKINGS_KEY),
      readList<RentalPayment>(RENTAL_PAYMENTS_KEY),
      getPorCatalog(),
      getReservations(),
    ]);
  return {
    meta,
    customers,
    items,
    bookings,
    payments,
    catalog: catalog.items || [],
    porReservations: reservations.reservations || [],
  };
}

export function availabilityFromContext(
  ctx: RentalContext,
  input: {
    lines: BookingDraftLine[];
    outDate: string;
    backDate: string;
    excludeBookingId?: string;
  },
): AvailabilityReport {
  if (!isISODate(input.outDate) || !isISODate(input.backDate)) {
    return {
      ok: true,
      summary: "Enter the event dates to check availability.",
      outDate: input.outDate,
      backDate: input.backDate,
      lines: [],
    };
  }
  const holds = collectHolds({
    bookings: ctx.bookings as HoldSourceBooking[],
    porReservations: ctx.porReservations,
    includePorHolds: ctx.meta.settings.includePorHolds,
    excludeBookingId: input.excludeBookingId,
  });
  const lines = availabilityForRequest({
    lines: input.lines,
    outDate: input.outDate,
    backDate: input.backDate,
    holds,
    ...buildStockMaps(ctx.catalog, ctx.items),
  });
  const summary = availabilitySummary(lines, input.outDate, input.backDate);
  return { ...summary, outDate: input.outDate, backDate: input.backDate, lines };
}

export async function checkRentalAvailability(input: {
  lines: BookingDraftLine[];
  outDate: string;
  backDate: string;
  excludeBookingId?: string;
}): Promise<AvailabilityReport> {
  const ctx = await loadRentalContext();
  return availabilityFromContext(ctx, input);
}

export function upsertCustomer(
  customers: RentalCustomer[],
  input: BookingCustomerInput,
): { customers: RentalCustomer[]; customer: RentalCustomer } {
  const now = new Date().toISOString();
  const name = clip(input.name, 160);
  const phone = clip(input.phone, 40);
  const email = clip(input.email, 160);
  const porCusKey = clip(input.porCusKey, 80);
  let found: RentalCustomer | undefined;
  if (input.id) found = customers.find((c) => c.id === input.id);
  if (!found && porCusKey) found = customers.find((c) => c.porCusKey === porCusKey);
  const digits = phoneDigits(phone);
  if (!found && digits.length >= 10) {
    const last10 = digits.slice(-10);
    found = customers.find((c) => phoneDigits(c.phone).slice(-10) === last10);
  }
  if (found) {
    const next: RentalCustomer = {
      ...found,
      name: name || found.name,
      company: clip(input.company, 160) || found.company,
      phone: phone || found.phone,
      email: email || found.email,
      address: clip(input.address, 200) || found.address,
      city: clip(input.city, 80) || found.city,
      state: clip(input.state, 40) || found.state,
      zip: clip(input.zip, 20) || found.zip,
      notes: input.notes != null ? clip(input.notes, 2000) : found.notes,
      porCusKey: found.porCusKey || porCusKey || undefined,
      updatedAt: now,
    };
    return {
      customer: next,
      customers: customers.map((c) => (c.id === found!.id ? next : c)),
    };
  }
  if (!name) throw new RentalBookError("Customer name is required.", "invalid");
  const created: RentalCustomer = {
    id: newId("cus"),
    porCusKey: porCusKey || undefined,
    name,
    company: clip(input.company, 160) || undefined,
    phone: phone || undefined,
    email: email || undefined,
    address: clip(input.address, 200) || undefined,
    city: clip(input.city, 80) || undefined,
    state: clip(input.state, 40) || undefined,
    zip: clip(input.zip, 20) || undefined,
    notes: clip(input.notes, 2000) || undefined,
    createdAt: now,
    updatedAt: now,
  };
  return { customer: created, customers: [created, ...customers] };
}

function windowOrThrow(input: BookingWriteInput): RentalWindow {
  const windowed = rentalWindow({
    eventStart: input.eventStart,
    eventEnd: input.eventEnd,
    fulfillment: input.fulfillment,
    bufferDaysBefore: input.bufferDaysBefore,
    bufferDaysAfter: input.bufferDaysAfter,
  });
  if ("error" in windowed) throw new RentalBookError(windowed.error, "invalid");
  return windowed;
}

export interface BookingListRow {
  booking: RentalBooking;
  customerName: string;
  customerPhone?: string;
}

export async function listRentalBookings(): Promise<{
  rows: BookingListRow[];
  settings: RentalBookSettings;
}> {
  const ctx = await loadRentalContext();
  const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);
  const byId = new Map(ctx.customers.map((c) => [c.id, c]));
  const rows = ctx.bookings
    .filter((b) => {
      if (b.status === "quote" || b.status === "reserved" || b.status === "out") {
        return true;
      }
      return (b.backDate || b.updatedAt.slice(0, 10)) >= cutoff;
    })
    .sort(
      (a, b) =>
        a.eventStart.localeCompare(b.eventStart) ||
        b.updatedAt.localeCompare(a.updatedAt),
    )
    .map((booking) => ({
      booking,
      customerName: byId.get(booking.customerId)?.name || "Customer",
      customerPhone: byId.get(booking.customerId)?.phone,
    }));
  return { rows, settings: ctx.meta.settings };
}

export async function getRentalBooking(id: string) {
  const ctx = await loadRentalContext();
  const booking = ctx.bookings.find((b) => b.id === id);
  if (!booking) return null;
  const customer = ctx.customers.find((c) => c.id === booking.customerId) || null;
  const payments = ctx.payments
    .filter((p) => p.bookingId === booking.id)
    .sort((a, b) => b.paidAt.localeCompare(a.paidAt));
  const history = ctx.bookings
    .filter((b) => b.customerId === booking.customerId && b.id !== booking.id)
    .sort((a, b) => b.eventStart.localeCompare(a.eventStart))
    .slice(0, 50)
    .map((b) => ({
      id: b.id,
      number: b.number,
      status: b.status,
      eventStart: b.eventStart,
      eventEnd: b.eventEnd,
      totals: b.totals,
    }));
  return { booking, customer, payments, history };
}

export async function searchRentalCustomers(query: string) {
  const q = query.trim().toLowerCase();
  const digits = phoneDigits(query);
  if (q.length < 2 && digits.length < 4) return [];
  const ctx = await loadRentalContext();
  return ctx.customers
    .filter((c) => {
      if (digits.length >= 4 && phoneDigits(c.phone).includes(digits)) return true;
      const blob = `${c.name} ${c.company || ""} ${c.email || ""}`.toLowerCase();
      return q.length >= 2 && blob.includes(q);
    })
    .slice(0, 8)
    .map((c) => ({
      ...c,
      recent: ctx.bookings
        .filter((b) => b.customerId === c.id)
        .sort((a, b) => b.eventStart.localeCompare(a.eventStart))
        .slice(0, 8)
        .map((b) => ({
          id: b.id,
          number: b.number,
          status: b.status,
          eventStart: b.eventStart,
          totals: b.totals,
        })),
    }));
}

export async function searchRentalItems(query: string, limit = 8): Promise<RentalItemHit[]> {
  const q = query.trim();
  if (q.length < 2) return [];
  const ctx = await loadRentalContext();
  const hits: RentalItemHit[] = [];
  const seen = new Set<string>();
  for (const item of ctx.items) {
    if (item.inactive) continue;
    const score = Math.max(
      scoreName(q, item.name),
      item.porKey ? scoreName(q, item.porKey) : 0,
    );
    if (score < 30) continue;
    const identity = item.porNum
      ? `num:${item.porNum}`
      : item.porKey
        ? `key:${item.porKey}`
        : item.id;
    seen.add(identity);
    hits.push({
      itemId: item.id,
      porKey: item.porKey || "",
      porNum: item.porNum || "",
      name: item.name,
      category: item.category,
      qtyOnHand: item.qtyOnHand,
      ratePerDay: item.ratePerDay,
      kind: item.kind,
      source: "book",
      score: score + 1,
    });
  }
  for (const item of ctx.catalog) {
    const num = String(item.num || "").trim();
    const key = String(item.sku || "").trim();
    if (seen.has(num ? `num:${num}` : `key:${key}`)) continue;
    const cat = (item.category || "").toUpperCase();
    if (cat.startsWith("FEE") || cat.startsWith("DISCOUNT")) continue;
    const score = Math.max(
      scoreName(q, item.name),
      item.category ? scoreName(q, item.category) * 0.6 : 0,
    );
    if (score < 30) continue;
    hits.push({
      porKey: key,
      porNum: num,
      name: item.name,
      category: item.category,
      qtyOnHand: item.qty || 0,
      ratePerDay: item.ratePerDay || 0,
      kind: "product",
      source: "catalog",
      score,
    });
  }
  hits.sort((a, b) => b.score - a.score || b.qtyOnHand - a.qtyOnHand);
  return hits.slice(0, Math.min(20, Math.max(1, limit)));
}

async function persistBookingWrite(
  meta: RentalBookMeta,
  customers: RentalCustomer[],
  bookings: RentalBooking[],
  nextNumber?: number,
) {
  await writeDurableJson(RENTAL_CUSTOMERS_KEY, customers);
  await writeDurableJson(RENTAL_BOOKINGS_KEY, bookings);
  await saveRentalMeta(meta, nextNumber != null ? { nextNumber } : undefined);
}

function draftBooking(
  input: BookingWriteInput,
  windowed: RentalWindow,
  lines: RentalBookingLine[],
  customerId: string,
  number: string,
  actor: string,
): RentalBooking {
  const now = new Date().toISOString();
  const booking: RentalBooking = {
    id: newId("bk"),
    number,
    status: "quote",
    customerId,
    salesRep: clip(input.salesRep, 80) || undefined,
    ...windowed,
    eventStartTime: clip(input.eventStartTime, 20) || undefined,
    fulfillment: input.fulfillment === "pickup" ? "pickup" : "delivery",
    venue: clip(input.venue, 200) || undefined,
    deliveryAddress: clip(input.deliveryAddress, 240) || undefined,
    guestCount: clip(input.guestCount, 40) || undefined,
    notes: clip(input.notes, 2000) || undefined,
    lines,
    totals: moneyFor(lines, input, 0),
    createdAt: now,
    updatedAt: now,
    createdBy: clip(actor, 80) || "showroom",
    source: "command-center",
  };
  return booking;
}

export async function createRentalBooking(input: BookingWriteInput, actor: string) {
  const windowed = windowOrThrow(input);
  const lines = normalizeLines(input.lines);
  if (!lines.some((l) => l.kind === "product")) {
    throw new RentalBookError("Add at least one rental item.", "invalid");
  }
  const ctx = await loadRentalContext();
  const linked = upsertCustomer(ctx.customers, input.customer);
  const booking = draftBooking(
    input,
    windowed,
    lines,
    linked.customer.id,
    `Q-${ctx.meta.nextNumber}`,
    actor,
  );
  await persistBookingWrite(
    ctx.meta,
    linked.customers,
    [booking, ...ctx.bookings],
    ctx.meta.nextNumber + 1,
  );
  const availability = availabilityFromContext(
    { ...ctx, customers: linked.customers, bookings: [booking, ...ctx.bookings] },
    { lines: booking.lines, outDate: booking.outDate, backDate: booking.backDate, excludeBookingId: booking.id },
  );
  return { booking, availability };
}

export async function updateRentalBooking(id: string, input: BookingWriteInput) {
  const ctx = await loadRentalContext();
  const prev = ctx.bookings.find((b) => b.id === id);
  if (!prev) throw new RentalBookError("Booking not found.", "invalid");
  if (prev.status === "returned" || prev.status === "cancelled") {
    throw new RentalBookError("This contract is closed.", "invalid");
  }
  const windowed = windowOrThrow(input);
  const lines = normalizeLines(input.lines);
  if (!lines.some((l) => l.kind === "product")) {
    throw new RentalBookError("Add at least one rental item.", "invalid");
  }
  const linked = upsertCustomer(ctx.customers, {
    ...input.customer,
    id: input.customer.id || prev.customerId,
  });
  const paid = netPaid(ctx.payments, prev.id);
  const next: RentalBooking = {
    ...prev,
    customerId: linked.customer.id,
    salesRep: clip(input.salesRep, 80) || undefined,
    ...windowed,
    eventStartTime: clip(input.eventStartTime, 20) || undefined,
    fulfillment: input.fulfillment === "pickup" ? "pickup" : "delivery",
    venue: clip(input.venue, 200) || undefined,
    deliveryAddress: clip(input.deliveryAddress, 240) || undefined,
    guestCount: clip(input.guestCount, 40) || undefined,
    notes: clip(input.notes, 2000) || undefined,
    lines,
    totals: moneyFor(lines, input, paid),
    updatedAt: new Date().toISOString(),
  };
  const availability = availabilityFromContext(ctx, {
    lines: next.lines,
    outDate: next.outDate,
    backDate: next.backDate,
    excludeBookingId: id,
  });
  if ((next.status === "reserved" || next.status === "out") && !availability.ok) {
    throw new RentalBookError(availability.summary, "overbooked", availability);
  }
  await persistBookingWrite(
    ctx.meta,
    linked.customers,
    ctx.bookings.map((b) => (b.id === id ? next : b)),
  );
  return { booking: next, availability };
}

export async function reserveRentalBooking(
  id: string,
  actor: string,
  override?: { force?: boolean; reason?: string },
) {
  const ctx = await loadRentalContext();
  const prev = ctx.bookings.find((b) => b.id === id);
  if (!prev) throw new RentalBookError("Booking not found.", "invalid");
  const availability = availabilityFromContext(ctx, {
    lines: prev.lines,
    outDate: prev.outDate,
    backDate: prev.backDate,
    excludeBookingId: prev.id,
  });
  if (prev.status === "reserved" || prev.status === "out") {
    return { booking: prev, availability };
  }
  if (prev.status !== "quote") {
    throw new RentalBookError("Only a quote can be confirmed.", "invalid");
  }
  let overbookOverride: RentalOverbookOverride | undefined;
  if (!availability.ok) {
    const reason = clip(override?.reason, 400);
    if (!override?.force || reason.length < 8) {
      throw new RentalBookError(availability.summary, "overbooked", availability);
    }
    overbookOverride = {
      reason,
      by: clip(actor, 80) || "showroom",
      at: new Date().toISOString(),
      summary: availability.summary,
    };
  }
  const number = prev.number.startsWith("Q-") ? `R-${prev.number.slice(2)}` : prev.number;
  const next: RentalBooking = {
    ...prev,
    status: "reserved",
    number: number.startsWith("R-") || number.startsWith("POR-") ? number : `R-${number}`,
    convertedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    overbookOverride,
  };
  await writeDurableJson(
    RENTAL_BOOKINGS_KEY,
    ctx.bookings.map((b) => (b.id === id ? next : b)),
  );
  await saveRentalMeta(ctx.meta);
  return { booking: next, availability };
}

export async function setRentalBookingStatus(
  id: string,
  status: "out" | "returned" | "cancelled" | "quote",
) {
  const ctx = await loadRentalContext();
  const prev = ctx.bookings.find((b) => b.id === id);
  if (!prev) throw new RentalBookError("Booking not found.", "invalid");
  if (status === "out" && prev.status !== "reserved" && prev.status !== "out") {
    throw new RentalBookError("Confirm the reservation before marking it out.", "invalid");
  }
  if (status === "returned" && prev.status !== "out" && prev.status !== "reserved") {
    throw new RentalBookError("Only a confirmed reservation can be returned.", "invalid");
  }
  if (status === "quote" && prev.status !== "reserved" && prev.status !== "cancelled") {
    throw new RentalBookError("That contract cannot go back to a quote.", "invalid");
  }
  const number =
    status === "quote" && prev.number.startsWith("R-")
      ? `Q-${prev.number.slice(2)}`
      : prev.number;
  const next: RentalBooking = {
    ...prev,
    status,
    number,
    updatedAt: new Date().toISOString(),
    overbookOverride: status === "quote" ? undefined : prev.overbookOverride,
  };
  await writeDurableJson(
    RENTAL_BOOKINGS_KEY,
    ctx.bookings.map((b) => (b.id === id ? next : b)),
  );
  await saveRentalMeta(ctx.meta);
  return next;
}

export async function addRentalPayment(
  bookingId: string,
  input: {
    amount: number;
    method?: RentalPayment["method"];
    kind?: RentalPayment["kind"];
    note?: string;
    paidAt?: string;
  },
) {
  const amount = roundMoney(Number(input.amount) || 0);
  if (amount <= 0) throw new RentalBookError("Enter a payment amount.", "invalid");
  if (amount > 1_000_000) throw new RentalBookError("That amount is too large.", "invalid");
  const ctx = await loadRentalContext();
  const prev = ctx.bookings.find((b) => b.id === bookingId);
  if (!prev) throw new RentalBookError("Booking not found.", "invalid");
  if (prev.status === "cancelled") {
    throw new RentalBookError("This contract is cancelled.", "invalid");
  }
  const methods = ["card", "cash", "check", "other"] as const;
  const kinds = ["deposit", "payment", "refund"] as const;
  const payment: RentalPayment = {
    id: newId("pay"),
    bookingId,
    customerId: prev.customerId,
    amount,
    method: methods.includes(input.method as (typeof methods)[number])
      ? (input.method as RentalPayment["method"])
      : "card",
    kind: kinds.includes(input.kind as (typeof kinds)[number])
      ? (input.kind as RentalPayment["kind"])
      : "payment",
    note: clip(input.note, 240) || undefined,
    paidAt:
      input.paidAt && !Number.isNaN(Date.parse(input.paidAt))
        ? new Date(input.paidAt).toISOString()
        : new Date().toISOString(),
  };
  const payments = [payment, ...ctx.payments];
  const paid = netPaid(payments, bookingId);
  const next: RentalBooking = {
    ...prev,
    updatedAt: new Date().toISOString(),
    totals: {
      ...prev.totals,
      paid,
      balanceDue: roundMoney(Math.max(0, prev.totals.total - paid)),
      depositRemaining: roundMoney(Math.max(0, prev.totals.depositDue - paid)),
    },
  };
  await writeDurableJson(RENTAL_PAYMENTS_KEY, payments);
  await writeDurableJson(
    RENTAL_BOOKINGS_KEY,
    ctx.bookings.map((b) => (b.id === bookingId ? next : b)),
  );
  await saveRentalMeta(ctx.meta);
  return { booking: next, payment };
}

export function rentalErrorBody(err: unknown): {
  status: number;
  body: { error: string; code?: string; availability?: AvailabilityReport };
} {
  if (err instanceof RentalBookError) {
    return {
      status: err.code === "overbooked" ? 409 : 400,
      body: { error: err.message, code: err.code, availability: err.availability },
    };
  }
  return {
    status: 400,
    body: { error: err instanceof Error ? err.message : "Booking failed." },
  };
}
