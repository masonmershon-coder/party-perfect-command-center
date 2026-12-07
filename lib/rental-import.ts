import { writeDurableJson } from "@/lib/durable-json";
import { getSavedQuote } from "@/lib/quote-queue";
import type { PorCatalogItem, QuoteLine } from "@/lib/types";
import {
  isISODate,
  netPaid,
  roundMoney,
  statusFromPorStat,
  type RentalBookingStatus,
  type RentalLineKind,
  type RentalTotals,
} from "@/lib/rental-calc";
import {
  RENTAL_BOOKINGS_KEY,
  RENTAL_CUSTOMERS_KEY,
  RENTAL_ITEMS_KEY,
  RENTAL_PAYMENTS_KEY,
  RentalBookError,
  clip,
  createRentalBooking,
  loadRentalContext,
  moneyFor,
  normalizeLines,
  saveRentalMeta,
  upsertCustomer,
  type BookingDraftLine,
  type RentalBookSettings,
  type RentalBooking,
  type RentalCustomer,
  type RentalItem,
  type RentalPayment,
} from "@/lib/rental-book";

/** Importer batch cap. Send the next slice in another POST. */
export const RENTAL_IMPORT_BATCH = 2500;

export interface PorCustomerImport {
  porCusKey: string;
  name: string;
  company?: string;
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  state?: string;
  zip?: string;
  notes?: string;
}

export interface PorItemImport {
  /** ItemFile.KEY */
  porKey?: string;
  /** ItemFile.NUM */
  porNum?: string;
  name: string;
  category?: string;
  /** ItemFile.QTY */
  qtyOnHand: number;
  /** ItemFile.RATE1, or SELL when RATE1 is empty */
  ratePerDay: number;
  kind?: RentalLineKind;
  inactive?: boolean;
}

export interface PorTransactionLineImport {
  /** TransactionItems.ITEM, which matches ItemFile.NUM */
  porNum?: string;
  porKey?: string;
  description: string;
  qty: number;
  unitRate: number;
  kind?: "product" | "service";
}

export interface PorTransactionImport {
  /** Transactions.CNTR */
  porCntr: string;
  /** Transactions.STAT (Q, R, O, RI, …). */
  porStatus?: string;
  /** Wins over porStatus. Use for returned or cancelled history. */
  status?: RentalBookingStatus;
  customerPorKey?: string;
  customerName?: string;
  eventStart?: string;
  eventEnd?: string;
  /** Transactions.DeliveryDate */
  deliveryDate?: string;
  /** Transactions.PickupDate */
  pickupDate?: string;
  fulfillment?: "pickup" | "delivery";
  salesRep?: string;
  venue?: string;
  deliveryAddress?: string;
  notes?: string;
  lines: PorTransactionLineImport[];
  /**
   * Put the delivery charge here OR as a service line, not both.
   * A service line whose name contains "deliver" is still just a service line
   * on import — the desk's delivery field is this number.
   */
  deliveryFee?: number;
  waiveDamageWaiver?: boolean;
  totals?: Partial<Pick<RentalTotals, "salesTax" | "damageWaiver" | "total" | "depositDue">>;
}

export interface PorPaymentImport {
  porPaymentId: string;
  /** Transactions.CNTR this payment belongs to. Skip the row if you cannot tell. */
  porCntr: string;
  amount: number;
  method?: RentalPayment["method"];
  kind?: RentalPayment["kind"];
  paidAt?: string;
  note?: string;
}

export interface RentalImportPayload {
  customers?: PorCustomerImport[];
  items?: PorItemImport[];
  transactions?: PorTransactionImport[];
  payments?: PorPaymentImport[];
  settings?: Partial<RentalBookSettings>;
}

export interface RentalImportResult {
  customers: number;
  items: number;
  transactions: number;
  payments: number;
  skippedPayments: number;
}

function assertBatch(name: string, rows: unknown[] | undefined) {
  if (rows && rows.length > RENTAL_IMPORT_BATCH) {
    throw new RentalBookError(
      `${name} batch is ${rows.length}. Send at most ${RENTAL_IMPORT_BATCH} at a time.`,
      "invalid",
    );
  }
}

function reclose(totals: RentalTotals, paid: number): RentalTotals {
  return {
    ...totals,
    paid,
    balanceDue: roundMoney(Math.max(0, totals.total - paid)),
    depositRemaining: roundMoney(Math.max(0, totals.depositDue - paid)),
  };
}

export async function importRentalBook(
  payload: RentalImportPayload,
): Promise<RentalImportResult> {
  assertBatch("customers", payload.customers);
  assertBatch("items", payload.items);
  assertBatch("transactions", payload.transactions);
  assertBatch("payments", payload.payments);

  const ctx = await loadRentalContext();
  let customers: RentalCustomer[] = ctx.customers;
  const items: RentalItem[] = ctx.items;
  let bookings: RentalBooking[] = ctx.bookings;
  let payments: RentalPayment[] = ctx.payments;
  const result: RentalImportResult = {
    customers: 0,
    items: 0,
    transactions: 0,
    payments: 0,
    skippedPayments: 0,
  };
  const now = new Date().toISOString();

  for (const row of payload.customers || []) {
    const porCusKey = clip(row.porCusKey, 80);
    const name = clip(row.name, 160);
    if (!porCusKey || !name) continue;
    const linked = upsertCustomer(customers, { ...row, porCusKey, name });
    customers = linked.customers;
    result.customers += 1;
  }

  for (const row of payload.items || []) {
    const porKey = clip(row.porKey, 80);
    const porNum = clip(row.porNum, 80);
    const name = clip(row.name, 200);
    if ((!porKey && !porNum) || !name) continue;
    const kind: RentalLineKind =
      row.kind === "service" || row.kind === "fee" ? row.kind : "product";
    const next: RentalItem = {
      id: "",
      porKey: porKey || undefined,
      porNum: porNum || undefined,
      name,
      category: clip(row.category, 80) || undefined,
      qtyOnHand: roundMoney(Math.max(0, Number(row.qtyOnHand) || 0)),
      ratePerDay: roundMoney(Math.max(0, Number(row.ratePerDay) || 0)),
      kind,
      inactive: Boolean(row.inactive),
      updatedAt: now,
    };
    const idx = items.findIndex(
      (item) =>
        (porKey && item.porKey === porKey) || (porNum && item.porNum === porNum),
    );
    if (idx >= 0) {
      next.id = items[idx].id;
      items[idx] = next;
    } else {
      next.id = `itm_${porKey || porNum}`;
      items.push(next);
    }
    result.items += 1;
  }

  for (const row of payload.transactions || []) {
    const porCntr = clip(row.porCntr, 80);
    if (!porCntr) continue;
    const status = row.status || statusFromPorStat(row.porStatus);
    const delivery = clip(row.deliveryDate, 10);
    const pickup = clip(row.pickupDate, 10);
    const eventStart = clip(row.eventStart, 10) || (isISODate(delivery) ? delivery : "") || (isISODate(pickup) ? pickup : "");
    if (!isISODate(eventStart)) continue;
    const eventEnd = isISODate(clip(row.eventEnd, 10)) ? clip(row.eventEnd, 10) : eventStart;
    const outDate = isISODate(delivery) ? delivery : eventStart;
    let backDate = isISODate(pickup) ? pickup : eventEnd;
    if (backDate < outDate) backDate = outDate;
    const lines = normalizeLines(row.lines || []);
    const linked = upsertCustomer(customers, {
      porCusKey: clip(row.customerPorKey, 80) || undefined,
      name: clip(row.customerName, 160) || `POR ${porCntr}`,
    });
    customers = linked.customers;
    let totals = moneyFor(
      lines,
      { deliveryFee: row.deliveryFee, waiveDamageWaiver: row.waiveDamageWaiver },
      0,
    );
    if (row.totals) {
      if (typeof row.totals.salesTax === "number") totals.salesTax = roundMoney(row.totals.salesTax);
      if (typeof row.totals.damageWaiver === "number") {
        totals.damageWaiver = roundMoney(row.totals.damageWaiver);
      }
      if (typeof row.totals.total === "number") totals.total = roundMoney(row.totals.total);
      totals.depositDue =
        typeof row.totals.depositDue === "number"
          ? roundMoney(row.totals.depositDue)
          : roundMoney(totals.total * 0.5);
      totals = reclose(totals, 0);
    }
    const prev = bookings.find((b) => b.porCntr === porCntr);
    const booking: RentalBooking = {
      id: prev?.id || `bk_por_${porCntr}`,
      number: prev?.number || `POR-${porCntr}`,
      porCntr,
      porStatus: clip(row.porStatus, 20) || undefined,
      status,
      customerId: linked.customer.id,
      salesRep: clip(row.salesRep, 80) || prev?.salesRep,
      eventStart,
      eventEnd,
      bufferDaysBefore: 0,
      bufferDaysAfter: 0,
      outDate,
      backDate,
      fulfillment: row.fulfillment === "pickup" ? "pickup" : "delivery",
      venue: clip(row.venue, 200) || undefined,
      deliveryAddress: clip(row.deliveryAddress, 240) || undefined,
      notes: clip(row.notes, 2000) || undefined,
      lines,
      totals,
      createdAt: prev?.createdAt || now,
      updatedAt: now,
      createdBy: prev?.createdBy || "por-import",
      convertedAt: status === "quote" ? prev?.convertedAt : prev?.convertedAt || now,
      savedQuoteId: prev?.savedQuoteId,
      source: "por-import",
      overbookOverride: prev?.overbookOverride,
    };
    bookings = prev
      ? bookings.map((b) => (b.id === prev.id ? booking : b))
      : [booking, ...bookings];
    result.transactions += 1;
  }

  const methods = ["card", "cash", "check", "other"] as const;
  const kinds = ["deposit", "payment", "refund"] as const;
  for (const row of payload.payments || []) {
    const porPaymentId = clip(row.porPaymentId, 80);
    const porCntr = clip(row.porCntr, 80);
    const amount = roundMoney(Number(row.amount) || 0);
    const booking = porCntr ? bookings.find((b) => b.porCntr === porCntr) : undefined;
    if (!porPaymentId || !booking || amount === 0) {
      result.skippedPayments += 1;
      continue;
    }
    const payment: RentalPayment = {
      id: `pay_${porPaymentId}`,
      bookingId: booking.id,
      customerId: booking.customerId,
      amount: Math.abs(amount),
      method: methods.includes(row.method as (typeof methods)[number])
        ? (row.method as RentalPayment["method"])
        : "other",
      kind:
        amount < 0
          ? "refund"
          : kinds.includes(row.kind as (typeof kinds)[number])
            ? (row.kind as RentalPayment["kind"])
            : "payment",
      note: clip(row.note, 240) || undefined,
      paidAt:
        row.paidAt && !Number.isNaN(Date.parse(row.paidAt))
          ? new Date(row.paidAt).toISOString()
          : now,
      porPaymentId,
    };
    const idx = payments.findIndex((p) => p.porPaymentId === porPaymentId);
    if (idx >= 0) payments[idx] = { ...payment, id: payments[idx].id };
    else payments = [payment, ...payments];
    result.payments += 1;
  }

  const importedCntrs = new Set(
    (payload.transactions || []).map((t) => clip(t.porCntr, 80)).filter(Boolean),
  );
  bookings = bookings.map((b) => {
    const paid = netPaid(payments, b.id);
    if (paid === b.totals.paid && !importedCntrs.has(b.porCntr || "")) return b;
    if (paid === 0 && !importedCntrs.has(b.porCntr || "") && b.totals.paid === 0) return b;
    return { ...b, totals: reclose(b.totals, paid) };
  });

  await writeDurableJson(RENTAL_CUSTOMERS_KEY, customers);
  await writeDurableJson(RENTAL_ITEMS_KEY, items);
  await writeDurableJson(RENTAL_BOOKINGS_KEY, bookings);
  await writeDurableJson(RENTAL_PAYMENTS_KEY, payments);
  await saveRentalMeta(ctx.meta, {
    settings: {
      includePorHolds:
        payload.settings?.includePorHolds != null
          ? Boolean(payload.settings.includePorHolds)
          : ctx.meta.settings.includePorHolds,
    },
  });
  return result;
}

function isDeliveryDescription(description: string): boolean {
  return /deliver|pick[\s-]*up convenience/i.test(description);
}

function takeLine(
  line: QuoteLine,
  bySku: Map<string, PorCatalogItem>,
  byNum: Map<string, PorCatalogItem>,
  bucket: BookingDraftLine[],
): number {
  if (line.kind === "service" && isDeliveryDescription(line.description)) {
    return roundMoney(line.lineTotal || 0);
  }
  const rawId = String(line.porItemId || "").trim();
  const catalogItem = (rawId && bySku.get(rawId)) || (rawId && byNum.get(rawId)) || undefined;
  bucket.push({
    porKey: catalogItem?.sku || rawId || undefined,
    porNum: catalogItem?.num || undefined,
    description: line.porItemName || line.description,
    qty: line.qty,
    unitRate: line.unitRate,
    kind: line.kind === "service" ? "service" : "product",
  });
  return 0;
}

/**
 * Copy a showroom quote into the booking desk as a quote (soft hold).
 * Staff confirm it there, which is what actually reserves the gear.
 * Calling this twice returns the same booking.
 */
export async function bookingFromSavedQuote(savedQuoteId: string, actor: string) {
  const ctx = await loadRentalContext();
  const existing = ctx.bookings.find(
    (b) => b.savedQuoteId === savedQuoteId && b.status !== "cancelled",
  );
  if (existing) {
    return { booking: existing, already: true };
  }
  const saved = await getSavedQuote(savedQuoteId);
  if (!saved) throw new RentalBookError("Quote not found.", "invalid");
  if (!saved.customer.eventDate) {
    throw new RentalBookError("That quote has no event date.", "invalid");
  }
  const bySku = new Map(ctx.catalog.map((i) => [i.sku, i]));
  const byNum = new Map(ctx.catalog.filter((i) => i.num).map((i) => [String(i.num), i]));
  const lines: BookingDraftLine[] = [];
  let deliveryFee = 0;
  for (const line of saved.quote.productLines || []) {
    deliveryFee = roundMoney(deliveryFee + takeLine(line, bySku, byNum, lines));
  }
  for (const line of saved.quote.serviceLines || []) {
    deliveryFee = roundMoney(deliveryFee + takeLine(line, bySku, byNum, lines));
  }
  const created = await createRentalBooking(
    {
      customer: {
        name: saved.customer.customerName,
        phone: saved.customer.customerPhone,
        email: saved.customer.customerEmail,
        address: saved.customer.customerAddress,
      },
      eventStart: saved.customer.eventDate,
      eventEnd: saved.customer.eventDate,
      eventStartTime: saved.customer.eventStartTime,
      fulfillment: saved.customer.fulfillment === "delivery" ? "delivery" : "pickup",
      venue: saved.customer.venue,
      deliveryAddress: saved.customer.deliveryAddress,
      guestCount: saved.customer.guestCount,
      notes: saved.customer.notes,
      salesRep: saved.customer.salesRep,
      deliveryFee,
      lines,
      createdBy: actor,
    },
    actor,
  );
  const fresh = await loadRentalContext();
  const tagged = fresh.bookings.map((b) =>
    b.id === created.booking.id ? { ...b, savedQuoteId } : b,
  );
  await writeDurableJson(RENTAL_BOOKINGS_KEY, tagged);
  const booking = tagged.find((b) => b.id === created.booking.id) || created.booking;
  return { booking, already: false, availability: created.availability };
}
