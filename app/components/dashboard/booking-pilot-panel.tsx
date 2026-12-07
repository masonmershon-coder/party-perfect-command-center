"use client";

import { useEffect, useState } from "react";

type Snapshot = {
  sku: string; start: string; end: string; available: number; capacity: number;
  quotes: { id: string; quantity: number; status: "draft" | "reserved" | "needs_resolution" | "cancelled";
    resolution: { shortage_now:number|null; days_until_first_day:number; alternatives:{sku:string;label:string;available:number}[] } | null }[];
};
const endpoint = "/api/quotes/booking-pilot";

export function BookingPilotPanel() {
  const [stock, setStock] = useState<Snapshot | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void fetch(endpoint, { signal: controller.signal, cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((data: Snapshot | null) => { if (data) setStock(data); })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  if (!stock) return null;

  async function run(id?: string, action?: "reserve" | "cancel") {
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(endpoint, id ? {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action }),
      } : { cache: "no-store" });
      const payload = await response.json() as Snapshot & { error?: string };
      if (Array.isArray(payload.quotes)) setStock(payload);
      if (!response.ok) setNotice(payload.error || "Booking pilot unavailable.");
      else if (id) {
        const status = payload.quotes.find((q) => q.id === id)?.status;
        setNotice(status === "needs_resolution"
          ? `Test quote ${id} kept in the queue. No inventory held.`
          : `Test quote ${id}: ${status ?? "updated"}.`);
      }
    } catch {
      setNotice("Could not reach the local booking pilot.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="my-4 space-y-3 rounded-xl border p-4" aria-label="Fictional booking pilot">
      <h2 className="font-semibold">Local booking pilot · fictional only</h2>
      <p>{stock.sku} · {stock.start} to {stock.end} · {stock.available} of {stock.capacity} available</p>
      <button className="pp-btn-secondary px-3 py-2" type="button" disabled={busy} onClick={() => void run()}>
        Refresh test stock
      </button>
      <ul className="space-y-2">
        {stock.quotes.map((quote) => (
          <li key={quote.id} className="flex flex-wrap items-center gap-3">
            <span>{quote.id} · {quote.quantity} chairs · {quote.status === "needs_resolution" ? "Needs resolution" : quote.status}</span>
            {quote.status === "needs_resolution" && quote.resolution && (
              <div className="basis-full text-sm">
                <p>{quote.resolution.shortage_now
                  ? `${quote.resolution.shortage_now} short for these dates.`
                  : "Enough stock is now available. Recheck and reserve to confirm."}
                  {" "}{quote.resolution.days_until_first_day >= 0
                    ? `${quote.resolution.days_until_first_day} calendar days until first rental day.`
                    : "First rental day has passed."}</p>
                {!!quote.resolution.shortage_now && quote.resolution.alternatives.length > 0 && (
                  <ul aria-label="Available substitutes">
                    {quote.resolution.alternatives.map(a => <li key={a.sku}>{a.label}: {a.available} available</li>)}
                  </ul>
                )}
                {!!quote.resolution.shortage_now && <p>Check supplier lead time before promising stock. No purchase is placed.</p>}
              </div>
            )}
            {quote.status !== "cancelled" && (
              <button type="button" className="pp-btn-secondary px-3 py-2" disabled={busy}
                onClick={() => void run(quote.id, quote.status === "reserved" ? "cancel" : "reserve")}>
                {quote.status === "reserved" ? "Cancel" : quote.status === "needs_resolution" ? "Recheck and reserve" : "Reserve"} {quote.id}
              </button>
            )}
            {quote.status === "needs_resolution" && (
              <button type="button" className="pp-btn-secondary px-3 py-2" disabled={busy}
                onClick={() => void run(quote.id, "cancel")}>Close request {quote.id}</button>
            )}
          </li>
        ))}
      </ul>
      <p role="status">{notice}</p>
    </section>
  );
}
