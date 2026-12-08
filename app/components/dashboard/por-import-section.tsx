"use client";

import { PageHeader } from "@/app/components/dashboard/page-header";
import type { PorImportReviewPayload } from "@/lib/por-import-types";
import { FormEvent, useEffect, useState } from "react";

function money(amount: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount);
}

export function PorImportSection({ showFinancials }: { showFinancials: boolean }) {
  const [query, setQuery] = useState("");
  const [draft, setDraft] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<PorImportReviewPayload | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetch(`/api/por/import/review?q=${encodeURIComponent(query)}`, {
      credentials: "include",
    })
      .then(async (response) => {
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error || "Could not load the TEST import.");
        }
        return (await response.json()) as PorImportReviewPayload;
      })
      .then((payload) => {
        if (cancelled) return;
        setReview(payload);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (cancelled) return;
        setError(reason instanceof Error ? reason.message : "Could not load the TEST import.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [query]);

  function onSearch(event: FormEvent) {
    event.preventDefault();
    const next = draft.trim();
    if (next === query) return;
    setLoading(true);
    setError(null);
    setQuery(next);
  }

  const counts = review?.meta?.counts;
  const validation = review?.meta?.validation;

  return (
    <div>
      <PageHeader
        eyebrow="Point of Rental"
        title="POR import"
        description="Spot-check the TEST copy before anyone promotes it. This page never reads live keys."
      />

      <div className="mb-4 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-950 dark:text-amber-100">
        {review?.appDataTarget === "test"
          ? "This deployment is also showing the TEST copy on Inventory, Quoting, and Bookkeeping. Live keys stay unchanged until you promote."
          : "Inventory, Quoting, and Bookkeeping on this site still use live data. Set POR_DATA_TARGET=test on a preview (or locally) to click through the TEST copy in those screens."}
        {!showFinancials && " Balances and payment amounts are hidden until an owner unlocks."}
      </div>

      <form onSubmit={onSearch} className="mb-4 flex flex-wrap items-end gap-2">
        <label className="flex min-w-[16rem] flex-1 flex-col gap-1 text-xs font-semibold uppercase tracking-wide text-[var(--pp-text-muted)]" htmlFor="por-import-search">
          Search the TEST import
        <input
          id="por-import-search"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Customer, contract, or item"
          className="rounded-xl border border-[var(--pp-border)] bg-[var(--pp-panel)] px-3 py-2 text-sm font-normal normal-case tracking-normal text-[var(--pp-text)]"
        />
        </label>
        <button type="submit" className="pp-btn-secondary px-4 py-2 text-sm">
          Search
        </button>
      </form>

      {loading && <p className="text-sm text-[var(--pp-text-muted)]">Loading TEST import…</p>}
      {error && (
        <p className="text-sm text-red-600" role="alert">
          {error}
        </p>
      )}

      {!loading && review && !review.present && (
        <p className="text-sm text-[var(--pp-text-muted)]">
          No TEST import yet. Dry-run the export, import with target test, then validate. The runbook is in docs/POR_IMPORT.md.
        </p>
      )}

      {review?.present && (
        <div className="space-y-6">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label="Customers" value={counts?.customers ?? review.customerTotal} />
            <Stat label="Rentable items" value={counts?.rentableItems ?? "—"} />
            <Stat
              label="Orders"
              value={`${counts?.ordersUpcoming ?? "—"} upcoming · ${counts?.ordersRecent ?? "—"} recent`}
            />
            <Stat
              label="Validation"
              value={validation?.ok ? "Passed" : "Failed"}
            />
          </div>

          {review.meta?.promotedAt && (
            <p className="text-xs text-[var(--pp-text-muted)]">
              Last promoted {review.meta.promotedAt}.
            </p>
          )}

          {showFinancials && review.meta?.money && (
            <p className="text-sm text-[var(--pp-text)]">
              Open AR {money(review.meta.money.arOpenBalance)} across{" "}
              {review.meta.money.arCustomerCount} customers. Payments on the as-of day:{" "}
              {review.meta.money.paymentsLast24h.count} / {money(review.meta.money.paymentsLast24h.volume)}.
            </p>
          )}

          {validation && validation.problems && validation.problems.length > 0 && (
            <ul className="space-y-1 text-xs text-[var(--pp-text-muted)]">
              {validation.problems.slice(0, 20).map((problem, index) => (
                <li key={`${problem.code}-${index}`}>
                  {problem.level.toUpperCase()} [{problem.code}] {problem.detail}
                </li>
              ))}
            </ul>
          )}

          <section>
            <h3 className="mb-2 text-sm font-semibold">Categories</h3>
            <div className="overflow-x-auto rounded-xl border border-[var(--pp-border)]">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-[var(--pp-panel)] text-xs uppercase tracking-wide text-[var(--pp-text-muted)]">
                  <tr>
                    <th className="px-3 py-2" scope="col">Category</th>
                    <th className="px-3 py-2" scope="col">Items</th>
                    <th className="px-3 py-2" scope="col">Qty</th>
                    <th className="px-3 py-2" scope="col">Available</th>
                  </tr>
                </thead>
                <tbody>
                  {review.categories.map((category) => (
                    <tr key={category.name} className="border-t border-[var(--pp-border)]">
                      <td className="px-3 py-2">{category.name}</td>
                      <td className="px-3 py-2">{category.itemCount}</td>
                      <td className="px-3 py-2">{category.quantity}</td>
                      <td className="px-3 py-2">{category.available}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold">
              Customers ({review.customers.length} shown of {review.customerTotal})
            </h3>
            <div className="overflow-x-auto rounded-xl border border-[var(--pp-border)]">
              <table className="min-w-full text-left text-sm">
                <thead className="bg-[var(--pp-panel)] text-xs uppercase tracking-wide text-[var(--pp-text-muted)]">
                  <tr>
                    <th className="px-3 py-2" scope="col">Name</th>
                    <th className="px-3 py-2" scope="col">City</th>
                    <th className="px-3 py-2" scope="col">Phone</th>
                    {showFinancials && (
                      <th className="px-3 py-2" scope="col">Balance</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {review.customers.map((customer) => (
                    <tr key={customer.id} className="border-t border-[var(--pp-border)]">
                      <td className="px-3 py-2">
                        {customer.name}
                        {customer.inactive ? " (inactive)" : ""}
                      </td>
                      <td className="px-3 py-2">{customer.city}</td>
                      <td className="px-3 py-2">{customer.phone}</td>
                      {showFinancials && (
                        <td className="px-3 py-2">
                          {customer.balance == null ? "—" : money(customer.balance)}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold">Orders</h3>
            <div className="space-y-2">
              {review.orders.map((order) => (
                <article
                  key={order.contractNumber}
                  className="rounded-xl border border-[var(--pp-border)] px-3 py-3 text-sm"
                >
                  <p className="font-medium">
                    {order.contractNumber} · {order.status} · {order.window}
                    {order.customerName ? ` · ${order.customerName}` : ""}
                  </p>
                  <p className="text-xs text-[var(--pp-text-muted)]">
                    Out {order.delivery || "—"} · back {order.pickup || "—"}
                    {order.firm ? " · firm hold" : " · quote"}
                  </p>
                  <ul className="mt-1 text-xs text-[var(--pp-text)]">
                    {order.lines.slice(0, 8).map((line, index) => (
                      <li key={`${order.contractNumber}-${line.itemKey}-${index}`}>
                        {line.qty} × {line.itemName || line.itemKey}
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </div>
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold">Payments</h3>
            <ul className="space-y-1 text-sm">
              {review.payments.map((payment) => (
                <li key={payment.id}>
                  {payment.date || "—"}
                  {payment.contractNumber ? ` · contract ${payment.contractNumber}` : ""}
                  {showFinancials && payment.amount != null ? ` · ${money(payment.amount)}` : ""}
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded-xl border border-[var(--pp-border)] bg-[var(--pp-panel)] px-3 py-3">
      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--pp-text-muted)]">
        {label}
      </p>
      <p className="mt-1 text-sm font-semibold text-[var(--pp-text)]">{value}</p>
    </div>
  );
}
