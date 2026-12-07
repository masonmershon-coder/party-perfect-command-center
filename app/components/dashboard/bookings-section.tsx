"use client";

import { PageHeader } from "@/app/components/dashboard/page-header";
import {
  BookingOverbookedError,
  checkBookingAvailability,
  createBooking,
  fetchBooking,
  fetchBookings,
  recordBookingPayment,
  reserveBooking,
  saveBooking,
  searchBookingCustomers,
  searchBookingItems,
  setBookingStatus,
  type BookingAvailability,
  type BookingRecord,
  type BookingWriteBody,
} from "@/lib/client-api";
import {
  computeRentalTotals,
  defaultBuffers,
  itemIdentity,
  rentalWindow,
  roundMoney,
} from "@/lib/rental-calc";
import { formatCurrency } from "@/lib/ui";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

type StatusFilter = "open" | "quote" | "reserved" | "out" | "closed";

type DraftLine = {
  key: string;
  porKey: string;
  porNum: string;
  itemId: string;
  description: string;
  qty: number;
  unitRate: number;
  kind: "product" | "service";
};

type Draft = {
  id: string | null;
  number: string;
  status: BookingRecord["status"] | "new";
  customerId: string;
  customerName: string;
  customerPhone: string;
  customerEmail: string;
  eventStart: string;
  eventEnd: string;
  eventStartTime: string;
  fulfillment: "pickup" | "delivery";
  bufferBefore: number;
  bufferAfter: number;
  buffersTouched: boolean;
  venue: string;
  deliveryAddress: string;
  guestCount: string;
  notes: string;
  salesRep: string;
  deliveryFee: number;
  waiveWaiver: boolean;
  lines: DraftLine[];
};

type HistoryRow = {
  id: string;
  number: string;
  status: BookingRecord["status"];
  eventStart: string;
  totals: BookingRecord["totals"];
};

function lineKey() {
  return `l_${Math.random().toString(36).slice(2, 9)}`;
}

function blankDraft(): Draft {
  const buffers = defaultBuffers("delivery");
  return {
    id: null,
    number: "",
    status: "new",
    customerId: "",
    customerName: "",
    customerPhone: "",
    customerEmail: "",
    eventStart: "",
    eventEnd: "",
    eventStartTime: "",
    fulfillment: "delivery",
    bufferBefore: buffers.before,
    bufferAfter: buffers.after,
    buffersTouched: false,
    venue: "",
    deliveryAddress: "",
    guestCount: "",
    notes: "",
    salesRep: "",
    deliveryFee: 0,
    waiveWaiver: false,
    lines: [],
  };
}

function draftFromBooking(
  booking: BookingRecord,
  customer: { id: string; name: string; phone?: string; email?: string } | null,
): Draft {
  return {
    id: booking.id,
    number: booking.number,
    status: booking.status,
    customerId: customer?.id || booking.customerId,
    customerName: customer?.name || "",
    customerPhone: customer?.phone || "",
    customerEmail: customer?.email || "",
    eventStart: booking.eventStart,
    eventEnd: booking.eventEnd,
    eventStartTime: booking.eventStartTime || "",
    fulfillment: booking.fulfillment,
    bufferBefore: booking.bufferDaysBefore,
    bufferAfter: booking.bufferDaysAfter,
    buffersTouched: true,
    venue: booking.venue || "",
    deliveryAddress: booking.deliveryAddress || "",
    guestCount: booking.guestCount || "",
    notes: booking.notes || "",
    salesRep: booking.salesRep || "",
    deliveryFee: booking.totals.deliveryFee,
    waiveWaiver: booking.totals.damageWaiverWaived,
    lines: booking.lines.map((line) => ({
      key: line.id || lineKey(),
      porKey: line.porKey || "",
      porNum: line.porNum || "",
      itemId: line.itemId || "",
      description: line.description,
      qty: line.qty,
      unitRate: line.unitRate,
      kind: line.kind,
    })),
  };
}

function statusLabel(status: BookingRecord["status"] | "new") {
  if (status === "reserved") return "Reservation";
  if (status === "out") return "Out on rent";
  if (status === "returned") return "Returned";
  if (status === "cancelled") return "Cancelled";
  if (status === "quote") return "Quote";
  return "New quote";
}

function statusClass(status: BookingRecord["status"] | "new") {
  if (status === "reserved") return "border-emerald-500/40 bg-emerald-500/10 text-emerald-700";
  if (status === "out") return "border-amber-500/40 bg-amber-500/10 text-amber-800";
  if (status === "returned") return "border-[var(--pp-border)] bg-[var(--pp-accent-muted)] text-[var(--pp-text-muted)]";
  if (status === "cancelled") return "border-red-500/30 bg-red-500/10 text-red-600";
  return "border-[var(--pp-accent)] bg-[var(--pp-accent-soft)] text-[var(--pp-accent)]";
}

function toBody(draft: Draft): BookingWriteBody {
  return {
    customer: {
      id: draft.customerId || undefined,
      name: draft.customerName,
      phone: draft.customerPhone,
      email: draft.customerEmail,
    },
    eventStart: draft.eventStart,
    eventEnd: draft.eventEnd || draft.eventStart,
    eventStartTime: draft.eventStartTime || undefined,
    fulfillment: draft.fulfillment,
    bufferDaysBefore: draft.bufferBefore,
    bufferDaysAfter: draft.bufferAfter,
    venue: draft.venue || undefined,
    deliveryAddress: draft.deliveryAddress || undefined,
    guestCount: draft.guestCount || undefined,
    notes: draft.notes || undefined,
    salesRep: draft.salesRep || undefined,
    deliveryFee: draft.deliveryFee,
    waiveDamageWaiver: draft.waiveWaiver,
    lines: draft.lines.map((line) => ({
      porKey: line.porKey || undefined,
      porNum: line.porNum || undefined,
      itemId: line.itemId || undefined,
      description: line.description,
      qty: line.qty,
      unitRate: line.unitRate,
      kind: line.kind,
    })),
  };
}

export function BookingsSection() {
  const searchParams = useSearchParams();
  const openParam = searchParams.get("booking");
  const [rows, setRows] = useState<
    Array<{ booking: BookingRecord; customerName: string; customerPhone?: string }>
  >([]);
  const [includePor, setIncludePor] = useState(true);
  const [filter, setFilter] = useState<StatusFilter>("open");
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [openedId, setOpenedId] = useState<string | null>(null);

  const refresh = useCallback(() => {
    return fetchBookings()
      .then((payload) => {
        setRows(payload.rows);
        setIncludePor(payload.settings.includePorHolds);
        setListError(null);
      })
      .catch((err: Error) => setListError(err.message))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    let cancelled = false;
    void fetchBookings()
      .then((payload) => {
        if (cancelled) return;
        setRows(payload.rows);
        setIncludePor(payload.settings.includePorHolds);
        setListError(null);
      })
      .catch((err: Error) => {
        if (!cancelled) setListError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const openBooking = useCallback((id: string) => {
    return fetchBooking(id).then((detail) => {
      setDraft(draftFromBooking(detail.booking, detail.customer));
      setOpenedId(id);
      return detail;
    });
  }, []);

  useEffect(() => {
    if (!openParam || openParam === openedId) return;
    let cancelled = false;
    void fetchBooking(openParam)
      .then((detail) => {
        if (cancelled) return;
        setDraft(draftFromBooking(detail.booking, detail.customer));
        setOpenedId(openParam);
      })
      .catch((err: Error) => {
        if (!cancelled) setListError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [openParam, openedId]);

  const visible = rows.filter(({ booking }) => {
    if (filter === "open") {
      return booking.status === "quote" || booking.status === "reserved" || booking.status === "out";
    }
    if (filter === "closed") return booking.status === "returned" || booking.status === "cancelled";
    return booking.status === filter;
  });

  if (draft) {
    return (
      <BookingEditor
        draft={draft}
        includePor={includePor}
        onChange={setDraft}
        onClose={() => {
          setDraft(null);
          void refresh();
        }}
        onSaved={(booking, customerName) => {
          setDraft(draftFromBooking(booking, {
            id: booking.customerId,
            name: customerName,
            phone: draft.customerPhone,
            email: draft.customerEmail,
          }));
          setOpenedId(booking.id);
        }}
      />
    );
  }

  return (
    <div>
      <PageHeader
        eyebrow="Contracts"
        title="Bookings"
        description="Quote a date range, see what is actually free, and confirm a reservation that holds the gear."
        action={
          <button
            type="button"
            className="pp-btn-primary min-h-11 w-full px-5 py-3 text-sm sm:w-auto"
            onClick={() => setDraft(blankDraft())}
          >
            New quote
          </button>
        }
      />
      <p className="mb-4 text-sm leading-6 text-[var(--pp-text-muted)]">
        {includePor
          ? "Availability counts contracts still in Point of Rental, plus reservations confirmed here. A quote warns you. Confirming a reservation holds the inventory."
          : "Availability counts Command Center reservations only. Point of Rental holds are turned off."}
      </p>
      <div className="mb-4 flex gap-2 overflow-x-auto pb-1">
        {(
          [
            ["open", "Open"],
            ["quote", "Quotes"],
            ["reserved", "Reserved"],
            ["out", "Out"],
            ["closed", "Closed"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            onClick={() => setFilter(id)}
            className={`shrink-0 rounded-full border px-4 py-2 text-sm font-medium ${
              filter === id
                ? "border-[var(--pp-accent)] bg-[var(--pp-accent-soft)] text-[var(--pp-accent)]"
                : "border-[var(--pp-border)] text-[var(--pp-text-muted)]"
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      {listError ? (
        <p className="mb-4 text-sm text-red-600" role="alert">
          {listError}
        </p>
      ) : null}
      {loading ? (
        <p className="text-sm text-[var(--pp-text-muted)]">Loading bookings…</p>
      ) : visible.length === 0 ? (
        <div className="pp-panel rounded-2xl p-8 text-center text-sm text-[var(--pp-text-muted)]">
          No bookings in this list yet. Start a quote, or open one from the Quoting tab with Hold inventory.
        </div>
      ) : (
        <ul className="space-y-3">
          {visible.map(({ booking, customerName, customerPhone }) => (
            <li key={booking.id}>
              <button
                type="button"
                onClick={() => void openBooking(booking.id).catch((err: Error) => setListError(err.message))}
                className="pp-panel flex w-full flex-col gap-2 rounded-2xl p-4 text-left transition hover:border-[var(--pp-accent)]"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold text-[var(--pp-text)]">
                    {customerName}{" "}
                    <span className="font-normal text-[var(--pp-text-muted)]">{booking.number}</span>
                  </p>
                  <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${statusClass(booking.status)}`}>
                    {statusLabel(booking.status)}
                  </span>
                </div>
                <p className="text-sm text-[var(--pp-text-muted)]">
                  Event {booking.eventStart}
                  {booking.eventEnd !== booking.eventStart ? ` – ${booking.eventEnd}` : ""}
                  {" · "}
                  Gear {booking.outDate} – {booking.backDate}
                  {customerPhone ? ` · ${customerPhone}` : ""}
                </p>
                <p className="text-sm">
                  <span className="font-medium">{formatCurrency(booking.totals.total)}</span>
                  <span className="text-[var(--pp-text-muted)]">
                    {" "}
                    · balance {formatCurrency(booking.totals.balanceDue)}
                    {booking.totals.depositRemaining > 0
                      ? ` · deposit still ${formatCurrency(booking.totals.depositRemaining)}`
                      : ""}
                  </span>
                </p>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BookingEditor({
  draft,
  includePor,
  onChange,
  onClose,
  onSaved,
}: {
  draft: Draft;
  includePor: boolean;
  onChange: (next: Draft) => void;
  onClose: () => void;
  onSaved: (booking: BookingRecord, customerName: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<
    Array<{
      itemId?: string;
      porKey: string;
      porNum: string;
      name: string;
      qtyOnHand: number;
      ratePerDay: number;
      category?: string;
    }>
  >([]);
  const [availability, setAvailability] = useState<BookingAvailability | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const [showOverride, setShowOverride] = useState(false);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [payAmount, setPayAmount] = useState("");
  const [payMethod, setPayMethod] = useState("card");
  const [payKind, setPayKind] = useState("deposit");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const closed = draft.status === "returned" || draft.status === "cancelled";

  const windowed = useMemo(
    () =>
      rentalWindow({
        eventStart: draft.eventStart,
        eventEnd: draft.eventEnd || draft.eventStart,
        fulfillment: draft.fulfillment,
        bufferDaysBefore: draft.bufferBefore,
        bufferDaysAfter: draft.bufferAfter,
      }),
    [draft.eventStart, draft.eventEnd, draft.fulfillment, draft.bufferBefore, draft.bufferAfter],
  );

  const preview = useMemo(
    () =>
      computeRentalTotals({
        lines: draft.lines,
        deliveryFee: draft.deliveryFee,
        waiveDamageWaiver: draft.waiveWaiver,
        paid: 0,
      }),
    [draft.lines, draft.deliveryFee, draft.waiveWaiver],
  );

  useEffect(() => {
    if (query.trim().length < 2) return;
    const handle = window.setTimeout(() => {
      void searchBookingItems(query)
        .then((payload) => setHits(payload.items))
        .catch(() => setHits([]));
    }, 250);
    return () => window.clearTimeout(handle);
  }, [query]);

  const availKey = JSON.stringify({
    id: draft.id,
    eventStart: draft.eventStart,
    eventEnd: draft.eventEnd,
    fulfillment: draft.fulfillment,
    bufferBefore: draft.bufferBefore,
    bufferAfter: draft.bufferAfter,
    lines: draft.lines.map((line) => ({
      porNum: line.porNum,
      porKey: line.porKey,
      itemId: line.itemId,
      description: line.description,
      qty: line.qty,
      kind: line.kind,
    })),
  });

  useEffect(() => {
    if ("error" in windowed || draft.lines.length === 0) return;
    const handle = window.setTimeout(() => {
      void checkBookingAvailability({
        ...toBody(draft),
        excludeBookingId: draft.id || undefined,
      })
        .then(setAvailability)
        .catch((err: Error) => setError(err.message));
    }, 300);
    return () => window.clearTimeout(handle);
    // availKey is the serialized date/line input. draft is read from this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [availKey]);

  function patch(partial: Partial<Draft>) {
    onChange({ ...draft, ...partial });
  }

  function setFulfillment(fulfillment: "pickup" | "delivery") {
    if (draft.buffersTouched) {
      patch({ fulfillment });
      return;
    }
    const buffers = defaultBuffers(fulfillment);
    patch({
      fulfillment,
      bufferBefore: buffers.before,
      bufferAfter: buffers.after,
    });
  }

  async function lookupCustomer(value: string) {
    if (value.trim().length < 2) {
      setHistory([]);
      return;
    }
    try {
      const payload = await searchBookingCustomers(value);
      const match = payload.customers[0];
      if (!match) {
        setHistory([]);
        return;
      }
      setHistory(match.recent.filter((row) => row.id !== draft.id));
      if (!draft.customerId) {
        patch({
          customerId: match.id,
          customerName: draft.customerName || match.name,
          customerPhone: draft.customerPhone || match.phone || "",
          customerEmail: draft.customerEmail || match.email || "",
        });
      }
    } catch {
      setHistory([]);
    }
  }

  function addHit(hit: (typeof hits)[number]) {
    const exists = draft.lines.find(
      (line) =>
        (hit.porNum && line.porNum === hit.porNum) ||
        (hit.porKey && line.porKey === hit.porKey),
    );
    if (exists) {
      patch({
        lines: draft.lines.map((line) =>
          line.key === exists.key ? { ...line, qty: line.qty + 1 } : line,
        ),
      });
    } else {
      patch({
        lines: [
          ...draft.lines,
          {
            key: lineKey(),
            porKey: hit.porKey,
            porNum: hit.porNum,
            itemId: hit.itemId || "",
            description: hit.name,
            qty: 1,
            unitRate: hit.ratePerDay,
            kind: "product",
          },
        ],
      });
    }
    setQuery("");
    setHits([]);
  }

  async function persist(): Promise<BookingRecord> {
    const body = toBody(draft);
    if (draft.id) {
      const result = await saveBooking(draft.id, body);
      return result.booking;
    }
    const result = await createBooking(body);
    return result.booking;
  }

  async function onSave() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const booking = await persist();
      onSaved(booking, draft.customerName);
      setNotice(`Saved ${booking.number} as a quote. It does not hold inventory until you confirm it.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onReserve(force = false) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await persist();
      onSaved(saved, draft.customerName);
      const result = await reserveBooking(saved.id, force ? {
        forceOverride: true,
        overrideReason: overrideReason,
      } : undefined);
      onSaved(result.booking, draft.customerName);
      setShowOverride(false);
      setNotice(`${result.booking.number} is reserved. Those quantities are held for ${result.booking.outDate} through ${result.booking.backDate}.`);
    } catch (err) {
      if (err instanceof BookingOverbookedError) {
        setShowOverride(true);
        setError(err.message);
        if (err.availability) setAvailability(err.availability);
      } else {
        setError((err as Error).message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function onStatus(action: "out" | "returned" | "cancelled" | "quote") {
    if (!draft.id) return;
    setBusy(true);
    setError(null);
    try {
      const result = await setBookingStatus(draft.id, action);
      onSaved(result.booking, draft.customerName);
      setConfirmCancel(false);
      setNotice(
        action === "out"
          ? "Marked out on rent. The hold stays until it is returned."
          : action === "returned"
            ? "Returned. The gear is free for other dates."
            : action === "cancelled"
              ? "Cancelled. The hold is released."
              : "Back to a quote. The firm hold is released.",
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onPay() {
    if (!draft.id) return;
    setBusy(true);
    setError(null);
    try {
      const result = await recordBookingPayment(draft.id, {
        amount: Number(payAmount),
        method: payMethod,
        kind: payKind,
      });
      onSaved(result.booking, draft.customerName);
      setPayAmount("");
      setNotice("Payment recorded.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const liveAvailability =
    "error" in windowed || draft.lines.length === 0 ? null : availability;
  const availByIdentity = new Map(
    (liveAvailability?.lines || []).map((line) => [line.identity, line]),
  );
  const outLabel = "error" in windowed ? "" : `${windowed.outDate} through ${windowed.backDate}`;

  return (
    <div className="space-y-4 pb-24">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" className="text-sm font-semibold text-[var(--pp-accent)]" onClick={onClose}>
          ← All bookings
        </button>
        <span className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider ${statusClass(draft.status)}`}>
          {draft.number ? `${draft.number} · ` : ""}
          {statusLabel(draft.status)}
        </span>
      </div>
      <PageHeader
        eyebrow="Booking"
        title={draft.customerName || "New quote"}
        description={
          outLabel
            ? `Gear is committed ${outLabel}. ${includePor ? "Other Point of Rental contracts count." : ""}`
            : "Pick the event dates. Delivery holds the day before and the day after unless you change the buffer."
        }
      />

      {error ? (
        <p className="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-700" role="alert">
          {error}
        </p>
      ) : null}
      {notice ? (
        <p className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-800">
          {notice}
        </p>
      ) : null}
      {liveAvailability && !liveAvailability.ok ? (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-800">
          <p className="font-semibold">Not enough inventory for these dates</p>
          <p className="mt-1">{liveAvailability.summary}</p>
        </div>
      ) : null}
      {liveAvailability?.ok && liveAvailability.lines.some((line) => line.tight) ? (
        <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-900">
          {liveAvailability.summary}
        </p>
      ) : null}

      <section className="pp-panel space-y-3 rounded-2xl p-4">
        <h3 className="text-sm font-semibold">Customer</h3>
        <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
          Name
          <input
            className="pp-input mt-1 w-full px-3 py-3 text-base"
            value={draft.customerName}
            onChange={(e) => patch({ customerName: e.target.value, customerId: "" })}
            autoComplete="name"
          />
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
            Phone
            <input
              className="pp-input mt-1 w-full px-3 py-3 text-base"
              value={draft.customerPhone}
              inputMode="tel"
              onChange={(e) => patch({ customerPhone: e.target.value })}
              onBlur={(e) => void lookupCustomer(e.target.value)}
            />
          </label>
          <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
            Email
            <input
              className="pp-input mt-1 w-full px-3 py-3 text-base"
              value={draft.customerEmail}
              inputMode="email"
              onChange={(e) => patch({ customerEmail: e.target.value })}
            />
          </label>
        </div>
        {history.length > 0 ? (
          <div className="rounded-xl bg-[var(--pp-accent-muted)] px-3 py-3 text-sm">
            <p className="font-medium">Past jobs for this customer</p>
            <ul className="mt-2 space-y-1 text-[var(--pp-text-muted)]">
              {history.map((row) => (
                <li key={row.id}>
                  {row.number} · {row.eventStart} · {statusLabel(row.status)} · {formatCurrency(row.totals.total)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <section className="pp-panel space-y-3 rounded-2xl p-4">
        <h3 className="text-sm font-semibold">Dates</h3>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
            Event start
            <input
              type="date"
              className="pp-input mt-1 w-full px-3 py-3 text-base"
              value={draft.eventStart}
              onChange={(e) =>
                patch({
                  eventStart: e.target.value,
                  eventEnd: draft.eventEnd && draft.eventEnd < e.target.value ? e.target.value : draft.eventEnd || e.target.value,
                })
              }
            />
          </label>
          <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
            Event end
            <input
              type="date"
              className="pp-input mt-1 w-full px-3 py-3 text-base"
              value={draft.eventEnd || draft.eventStart}
              onChange={(e) => patch({ eventEnd: e.target.value })}
            />
          </label>
          <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
            Start time
            <input
              className="pp-input mt-1 w-full px-3 py-3 text-base"
              placeholder="5:00 PM"
              value={draft.eventStartTime}
              onChange={(e) => patch({ eventStartTime: e.target.value })}
            />
          </label>
          <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
            How it goes out
            <select
              className="pp-input mt-1 w-full px-3 py-3 text-base"
              value={draft.fulfillment}
              onChange={(e) => setFulfillment(e.target.value === "pickup" ? "pickup" : "delivery")}
            >
              <option value="delivery">Delivery</option>
              <option value="pickup">Customer pickup</option>
            </select>
          </label>
          <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
            Days before event (buffer)
            <input
              type="number"
              min={0}
              max={14}
              className="pp-input mt-1 w-full px-3 py-3 text-base"
              value={draft.bufferBefore}
              onChange={(e) => patch({ bufferBefore: Number(e.target.value), buffersTouched: true })}
            />
          </label>
          <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
            Days after event (buffer)
            <input
              type="number"
              min={0}
              max={14}
              className="pp-input mt-1 w-full px-3 py-3 text-base"
              value={draft.bufferAfter}
              onChange={(e) => patch({ bufferAfter: Number(e.target.value), buffersTouched: true })}
            />
          </label>
        </div>
        <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
          Venue / delivery address
          <input
            className="pp-input mt-1 w-full px-3 py-3 text-base"
            value={draft.fulfillment === "delivery" ? draft.deliveryAddress : draft.venue}
            onChange={(e) =>
              patch(
                draft.fulfillment === "delivery"
                  ? { deliveryAddress: e.target.value }
                  : { venue: e.target.value },
              )
            }
          />
        </label>
      </section>

      <section className="pp-panel space-y-3 rounded-2xl p-4">
        <h3 className="text-sm font-semibold">Items</h3>
        <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
          Search the catalog
          <input
            className="pp-input mt-1 w-full px-3 py-3 text-base"
            placeholder="Folding chairs, tent, linen…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {(query.trim().length >= 2 ? hits : []).length > 0 ? (
          <ul className="overflow-hidden rounded-xl border border-[var(--pp-border)]">
            {(query.trim().length >= 2 ? hits : []).map((hit) => (
              <li key={`${hit.porNum}-${hit.porKey}`}>
                <button
                  type="button"
                  className="flex min-h-11 w-full items-center justify-between gap-3 border-t border-[var(--pp-border)] px-3 py-3 text-left first:border-t-0"
                  onClick={() => addHit(hit)}
                >
                  <span>
                    <span className="block font-medium">{hit.name}</span>
                    <span className="text-xs text-[var(--pp-text-muted)]">
                      {hit.qtyOnHand} owned · {formatCurrency(hit.ratePerDay)}
                    </span>
                  </span>
                  <span className="text-sm font-semibold text-[var(--pp-accent)]">Add</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {draft.lines.length === 0 ? (
          <p className="text-sm text-[var(--pp-text-muted)]">No items yet.</p>
        ) : (
          <ul className="space-y-3">
            {draft.lines.map((line) => {
              const avail = availByIdentity.get(
                itemIdentity({
                  porNum: line.porNum,
                  porKey: line.porKey,
                  itemId: line.itemId,
                  description: line.description,
                }),
              );
              return (
                <li key={line.key} className="rounded-xl border border-[var(--pp-border)] p-3">
                  <div className="flex items-start justify-between gap-3">
                    <p className="font-medium">{line.description}</p>
                    <button
                      type="button"
                      className="text-xs font-semibold text-red-600"
                      onClick={() => patch({ lines: draft.lines.filter((row) => row.key !== line.key) })}
                    >
                      Remove
                    </button>
                  </div>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <label className="text-xs text-[var(--pp-text-muted)]">
                      Qty
                      <input
                        type="number"
                        min={1}
                        className="pp-input mt-1 w-full px-3 py-2 text-base"
                        value={line.qty}
                        onChange={(e) =>
                          patch({
                            lines: draft.lines.map((row) =>
                              row.key === line.key ? { ...row, qty: Number(e.target.value) } : row,
                            ),
                          })
                        }
                      />
                    </label>
                    <label className="text-xs text-[var(--pp-text-muted)]">
                      Rate
                      <input
                        type="number"
                        min={0}
                        step="0.01"
                        className="pp-input mt-1 w-full px-3 py-2 text-base"
                        value={line.unitRate}
                        onChange={(e) =>
                          patch({
                            lines: draft.lines.map((row) =>
                              row.key === line.key ? { ...row, unitRate: Number(e.target.value) } : row,
                            ),
                          })
                        }
                      />
                    </label>
                  </div>
                  {avail ? (
                    <p className={`mt-2 text-xs font-medium ${avail.overbooked ? "text-red-700" : avail.tight ? "text-amber-800" : "text-emerald-700"}`}>
                      {avail.unknownItem
                        ? "Not in inventory — this line cannot be reserved without an override."
                        : avail.overbooked
                          ? `Short ${avail.shortBy}. ${avail.available} left (${avail.firmHeld} already reserved of ${avail.qtyOnHand}).`
                          : `${avail.available} available of ${avail.qtyOnHand}${avail.softHeld ? ` · ${avail.softHeld} on other quotes` : ""}.`}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="pp-panel space-y-3 rounded-2xl p-4">
        <h3 className="text-sm font-semibold">Fees and total</h3>
        <label className="block text-xs font-medium text-[var(--pp-text-muted)]">
          Delivery fee
          <input
            type="number"
            min={0}
            step="0.01"
            className="pp-input mt-1 w-full px-3 py-3 text-base"
            value={draft.deliveryFee}
            onChange={(e) => patch({ deliveryFee: Number(e.target.value) })}
          />
        </label>
        <label className="flex min-h-11 items-center gap-3 text-sm">
          <input
            type="checkbox"
            checked={!draft.waiveWaiver}
            onChange={(e) => patch({ waiveWaiver: !e.target.checked })}
          />
          Damage waiver (5% of rental items)
        </label>
        <dl className="space-y-1 text-sm">
          <Tot label="Rental items" value={preview.productSubtotal} />
          <Tot label="Delivery and services" value={preview.serviceSubtotal} />
          <Tot label="Sales tax (8.517%)" value={preview.salesTax} />
          <Tot label="Damage waiver" value={preview.damageWaiver} />
          <Tot label="Total" value={preview.total} strong />
          <Tot label="Deposit to reserve (50%)" value={preview.depositDue} />
        </dl>
        <p className="text-xs text-[var(--pp-text-muted)]">
          Balance due is the total minus payments. Tax is on items plus delivery. The waiver is on rental items only.
        </p>
      </section>

      {draft.id && draft.status !== "new" ? (
        <section className="pp-panel space-y-3 rounded-2xl p-4">
          <h3 className="text-sm font-semibold">Deposit and balance</h3>
          <BalanceNote
            draftId={draft.id}
            refreshKey={notice || ""}
            previewTotal={preview.total}
            previewDeposit={preview.depositDue}
          />
          <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto_auto]">
            <input
              type="number"
              min={0}
              step="0.01"
              placeholder="Amount"
              className="pp-input px-3 py-3 text-base"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
            />
            <select className="pp-input px-3 py-3 text-base" value={payKind} onChange={(e) => setPayKind(e.target.value)}>
              <option value="deposit">Deposit</option>
              <option value="payment">Payment</option>
              <option value="refund">Refund</option>
            </select>
            <select className="pp-input px-3 py-3 text-base" value={payMethod} onChange={(e) => setPayMethod(e.target.value)}>
              <option value="card">Card</option>
              <option value="cash">Cash</option>
              <option value="check">Check</option>
              <option value="other">Other</option>
            </select>
            <button type="button" className="pp-btn-secondary min-h-11 px-4 py-3 text-sm" disabled={busy} onClick={() => void onPay()}>
              Record
            </button>
          </div>
        </section>
      ) : null}

      {showOverride ? (
        <label className="block text-sm">
          Reason to overbook (required)
          <textarea
            className="pp-input mt-1 w-full px-3 py-3 text-base"
            rows={3}
            value={overrideReason}
            onChange={(e) => setOverrideReason(e.target.value)}
            placeholder="Owner approved — extra chairs coming back from another job that morning"
          />
        </label>
      ) : null}

      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        {!closed ? (
          <button type="button" className="pp-btn-secondary min-h-11 px-4 py-3 text-sm" disabled={busy} onClick={() => void onSave()}>
            {draft.status === "reserved" || draft.status === "out" ? "Save changes" : "Save quote"}
          </button>
        ) : null}
        {draft.status === "new" || draft.status === "quote" ? (
          <button type="button" className="pp-btn-primary min-h-11 px-4 py-3 text-sm" disabled={busy} onClick={() => void onReserve(showOverride)}>
            {showOverride ? "Confirm anyway" : "Confirm reservation"}
          </button>
        ) : null}
        {draft.status === "reserved" ? (
          <button type="button" className="pp-btn-primary min-h-11 px-4 py-3 text-sm" disabled={busy} onClick={() => void onStatus("out")}>
            Mark picked up / out
          </button>
        ) : null}
        {draft.status === "reserved" || draft.status === "out" ? (
          <button type="button" className="pp-btn-secondary min-h-11 px-4 py-3 text-sm" disabled={busy} onClick={() => void onStatus("returned")}>
            Mark returned
          </button>
        ) : null}
        {draft.status === "reserved" ? (
          <button type="button" className="pp-btn-secondary min-h-11 px-4 py-3 text-sm" disabled={busy} onClick={() => void onStatus("quote")}>
            Back to quote
          </button>
        ) : null}
        {draft.id && draft.status !== "cancelled" && draft.status !== "returned" ? (
          <button type="button" className="min-h-11 px-4 py-3 text-sm font-semibold text-red-600" disabled={busy} onClick={() => setConfirmCancel(true)}>
            Cancel contract
          </button>
        ) : null}
      </div>
      {confirmCancel ? (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm">
          <p>Cancel this contract and release the hold?</p>
          <div className="mt-3 flex gap-2">
            <button type="button" className="pp-btn-primary min-h-11 px-4 py-2 text-sm" onClick={() => void onStatus("cancelled")}>
              Yes, cancel
            </button>
            <button type="button" className="pp-btn-secondary min-h-11 px-4 py-2 text-sm" onClick={() => setConfirmCancel(false)}>
              Keep it
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Tot({ label, value, strong }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-4 ${strong ? "text-base font-semibold" : ""}`}>
      <dt>{label}</dt>
      <dd>{formatCurrency(value)}</dd>
    </div>
  );
}

function BalanceNote({
  draftId,
  refreshKey,
  previewTotal,
  previewDeposit,
}: {
  draftId: string;
  refreshKey: string;
  previewTotal: number;
  previewDeposit: number;
}) {
  const [paid, setPaid] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    void fetchBooking(draftId)
      .then((detail) => {
        if (!cancelled) setPaid(detail.booking.totals.paid);
      })
      .catch(() => {
        if (!cancelled) setPaid(0);
      });
    return () => {
      cancelled = true;
    };
  }, [draftId, refreshKey]);
  if (paid == null) return null;
  const balance = roundMoney(Math.max(0, previewTotal - paid));
  const depositLeft = roundMoney(Math.max(0, previewDeposit - paid));
  return (
    <p className="text-sm font-medium">
      Paid {formatCurrency(paid)} · deposit still {formatCurrency(depositLeft)} · balance due{" "}
      {formatCurrency(balance)}
    </p>
  );
}
