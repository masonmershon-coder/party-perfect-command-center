"use client";

import { PageHeader } from "@/app/components/dashboard/page-header";
import {
  fetchEodAudit,
  saveEodAudit,
  type EodAuditPayload,
} from "@/lib/client-api";
import type { EodAudit, EodLine, EodLineKind, EodSeverity } from "@/lib/types";
import { useCallback, useEffect, useState } from "react";

const FILTERS: { id: "all" | EodLineKind; label: string }[] = [
  { id: "all", label: "All" },
  { id: "out", label: "Went out" },
  { id: "due-back", label: "Due back" },
  { id: "overdue", label: "Past due" },
  { id: "not-out", label: "Not marked out" },
  { id: "quote", label: "Quotes" },
];

function formatBusinessDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  if (!year || !month || !day) return isoDate;
  const noon = new Date(Date.UTC(year, month - 1, day, 12));
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(noon);
}

function formatWhen(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/Chicago",
  }).format(new Date(time));
}

function money(amount: number | null, includeMoney: boolean): string {
  if (!includeMoney) return "Owner";
  if (amount == null) return "—";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount);
}

function pieces(qty: number): string {
  const rounded = Math.round(qty * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return text;
}

const severityStyles: Record<EodSeverity, string> = {
  action: "border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-300",
  watch: "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200",
  info: "border-[var(--pp-border)] bg-[var(--pp-bg)] text-[var(--pp-text)]",
  ok: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
};

const severityLabel: Record<EodSeverity, string> = {
  action: "Handle",
  watch: "Review",
  info: "Note",
  ok: "OK",
};

export function EodAuditCard({ onOpen }: { onOpen: () => void }) {
  const [payload, setPayload] = useState<EodAuditPayload | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchEodAudit()
      .then((next) => {
        if (!cancelled) setPayload(next);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const audit = payload?.preview;
  const summary = audit?.summary;

  return (
    <button
      type="button"
      onClick={onOpen}
      className="pp-panel mt-6 w-full rounded-2xl p-5 text-left transition hover:border-[var(--pp-accent)]"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-[0.2em] text-[var(--pp-text-muted)]">
            End of day
          </p>
          <h3 className="mt-1 text-lg font-semibold text-[var(--pp-text)]">
            {summary?.headline ?? (failed ? "Audit unavailable" : "Loading tonight’s audit…")}
          </h3>
          <p className="mt-1 text-xs text-[var(--pp-text-muted)]">
            {audit
              ? `${formatBusinessDate(audit.businessDate)} · ${
                  payload?.savedToday
                    ? `Saved ${formatWhen(payload.savedToday.generatedAt)}`
                    : "Not saved yet"
                }`
              : "Jobs out, jobs back, and balances still open."}
          </p>
        </div>
        <span className="text-xs font-semibold pp-accent-text">Open</span>
      </div>
      {summary && (
        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <MiniStat label="Marked out" value={String(summary.outLines)} />
          <MiniStat label="Due back open" value={String(summary.dueBackOpenLines)} />
          <MiniStat
            label={summary.reservationTrusted ? "Past pickup" : "Past pickup (old copy)"}
            value={String(summary.overdueLines)}
          />
          <MiniStat
            label="Collected / owed"
            value={
              payload?.includeMoney
                ? `${money(summary.collected24h, true)} · ${money(summary.openAr, true)}`
                : "Owner"
            }
          />
        </div>
      )}
    </button>
  );
}

function MiniStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 py-2">
      <p className="text-[10px] uppercase tracking-wider text-[var(--pp-text-muted)]">
        {label}
      </p>
      <p className="mt-1 text-sm font-semibold text-[var(--pp-text)]">{value}</p>
    </div>
  );
}

export function EodAuditSection() {
  const [payload, setPayload] = useState<EodAuditPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [viewDate, setViewDate] = useState<string | null>(null);
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    const next = await fetchEodAudit();
    setPayload(next);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchEodAudit()
      .then((next) => {
        if (!cancelled) setPayload(next);
      })
      .catch((loadError: unknown) => {
        if (!cancelled) {
          setError(
            loadError instanceof Error
              ? loadError.message
              : "Could not load the audit.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const viewingSaved = viewDate != null;
  const savedMatch = payload?.history.find((audit) => audit.businessDate === viewDate);
  const audit: EodAudit | null = viewingSaved
    ? savedMatch ?? payload?.preview ?? null
    : payload?.preview ?? null;

  const lines =
    audit?.lines.filter((line) => filter === "all" || line.kind === filter) ?? [];

  async function handleSave() {
    setSaving(true);
    setError(null);
    setFeedback(null);
    try {
      const next = await saveEodAudit();
      setPayload(next);
      setViewDate(null);
      setFeedback("Tonight’s audit is saved.");
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : "Could not save the audit.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function handleCopy() {
    if (!audit) return;
    try {
      await navigator.clipboard.writeText(audit.text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Could not copy the summary.");
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="Close"
        title="End of Day"
        description="What went out, what is still out, and what is still owed. Saves automatically each evening. You can save again any time."
        action={
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleCopy()}
              disabled={!audit}
              className="pp-btn-secondary px-4 py-2 text-xs"
            >
              {copied ? "Copied" : "Copy summary"}
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={saving || loading || viewingSaved}
              className="pp-btn-primary px-4 py-2 text-xs"
            >
              {saving ? "Saving…" : "Save tonight’s audit"}
            </button>
          </div>
        }
      />

      {error && (
        <p className="mb-4 rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600" role="alert">
          {error}
        </p>
      )}
      {feedback && (
        <p className="mb-4 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-4 py-3 text-sm text-emerald-700" role="status">
          {feedback}
        </p>
      )}

      {loading && !audit ? (
        <p className="text-sm text-[var(--pp-text-muted)]">Building tonight’s audit…</p>
      ) : null}

      {audit && payload && (
        <>
          <StatusBanner
            audit={audit}
            savedToday={payload.savedToday}
            viewingSaved={viewingSaved}
            live={payload.preview}
          />

          <div className="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <Stat
              label="Marked out today"
              value={String(audit.summary.outLines)}
              hint={`${pieces(audit.summary.outQty)} pcs${
                audit.summary.deliveriesScheduled != null
                  ? ` · POR counted ${audit.summary.deliveriesScheduled}`
                  : ""
              }`}
            />
            <Stat
              label="Due back, still open"
              value={String(audit.summary.dueBackOpenLines)}
              hint={`${pieces(audit.summary.dueBackOpenQty)} pcs${
                audit.summary.pickupsScheduled != null
                  ? ` · POR counted ${audit.summary.pickupsScheduled}`
                  : ""
              }`}
            />
            <Stat
              label={
                audit.summary.reservationTrusted
                  ? "Still out past pickup"
                  : "Past pickup on the old copy"
              }
              value={String(audit.summary.overdueLines)}
              hint={
                audit.summary.reservationTrusted
                  ? `${pieces(audit.summary.overdueQty)} pcs`
                  : "Unconfirmed until sync is fresh"
              }
            />
            <Stat
              label="Collected / still owed"
              value={money(audit.summary.collected24h, payload.includeMoney)}
              hint={
                payload.includeMoney
                  ? `Open AR ${money(audit.summary.openAr, true)}${
                      audit.summary.arCustomers != null
                        ? ` · ${audit.summary.arCustomers} customers`
                        : ""
                    }`
                  : "Unlock owner to see balances"
              }
            />
          </div>

          <section className="pp-panel mt-6 p-4 sm:p-5">
            <h3 className="text-sm font-semibold text-[var(--pp-text)]">What to do</h3>
            <ul className="mt-3 space-y-2">
              {audit.findings.map((finding) => (
                <li
                  key={finding.id}
                  className={`rounded-xl border px-3 py-3 ${severityStyles[finding.severity]}`}
                >
                  <p className="text-[10px] font-semibold uppercase tracking-wider">
                    {severityLabel[finding.severity]}
                  </p>
                  <p className="mt-1 text-sm font-semibold">{finding.title}</p>
                  <p className="mt-1 text-sm leading-6 opacity-90">{finding.detail}</p>
                </li>
              ))}
            </ul>
          </section>

          <section className="pp-panel mt-6 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-sm font-semibold text-[var(--pp-text)]">Lines</h3>
              <div className="flex flex-wrap gap-1" role="group" aria-label="Filter lines">
                {FILTERS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={filter === item.id}
                    onClick={() => setFilter(item.id)}
                    className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                      filter === item.id
                        ? "bg-[var(--pp-accent)] text-white"
                        : "border border-[var(--pp-border)] text-[var(--pp-text-muted)]"
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>
            {lines.length === 0 ? (
              <p className="mt-4 text-sm text-[var(--pp-text-muted)]">
                Nothing in this list.
              </p>
            ) : (
              <ul className="mt-4 space-y-2">
                {lines.map((line, index) => (
                  <LineRow key={`${line.kind}-${line.itemKey}-${line.delivery}-${line.pickup}-${index}`} line={line} />
                ))}
              </ul>
            )}
            {!audit.summary.reservationTrusted && audit.summary.overdueLines > 0 && (
              <p className="mt-3 text-xs text-[var(--pp-text-muted)]">
                Past-due lines from an old reservation copy are counted above and left off this list.
              </p>
            )}
          </section>

          <section className="pp-panel mt-6 p-4 sm:p-5">
            <h3 className="text-sm font-semibold text-[var(--pp-text)]">Saved days</h3>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setViewDate(null);
                  setFilter("all");
                }}
                className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                  !viewingSaved
                    ? "bg-[var(--pp-accent)] text-white"
                    : "border border-[var(--pp-border)] text-[var(--pp-text-muted)]"
                }`}
              >
                Today, live
              </button>
              {payload.history.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => {
                    setViewDate(row.businessDate);
                    setFilter("all");
                  }}
                  className={`rounded-full px-3 py-1 text-[11px] font-semibold ${
                    viewDate === row.businessDate
                      ? "bg-[var(--pp-accent)] text-white"
                      : "border border-[var(--pp-border)] text-[var(--pp-text-muted)]"
                  }`}
                >
                  {row.businessDate}
                  {row.summary.actionCount > 0 ? ` · ${row.summary.actionCount}` : ""}
                </button>
              ))}
              {payload.history.length === 0 && (
                <p className="text-sm text-[var(--pp-text-muted)]">
                  No saved audit yet. The evening run stores one, or save this one now.
                </p>
              )}
            </div>
          </section>

          <details className="pp-panel mt-6 p-4 sm:p-5">
            <summary className="cursor-pointer text-sm font-semibold text-[var(--pp-text)]">
              What this audit checks, and how to change it
            </summary>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm leading-6 text-[var(--pp-text-muted)]">
              {(payload.rules.length ? payload.rules : []).map((rule) => (
                <li key={rule}>{rule}</li>
              ))}
            </ul>
            <button
              type="button"
              onClick={() => void load().catch(() => undefined)}
              className="mt-4 text-xs font-semibold pp-accent-text"
            >
              Refresh live numbers
            </button>
          </details>
        </>
      )}
    </div>
  );
}

function StatusBanner({
  audit,
  savedToday,
  viewingSaved,
  live,
}: {
  audit: EodAudit;
  savedToday: EodAudit | null;
  viewingSaved: boolean;
  live: EodAudit;
}) {
  const tone =
    audit.summary.status === "clear"
      ? "border-emerald-500/40 bg-emerald-500/10"
      : audit.summary.status === "no-data"
        ? "border-[var(--pp-border)] bg-[var(--pp-bg)]"
        : "border-amber-500/40 bg-amber-500/10";
  const changed =
    !viewingSaved &&
    savedToday &&
    (savedToday.summary.actionCount !== live.summary.actionCount ||
      savedToday.summary.overdueLines !== live.summary.overdueLines ||
      savedToday.summary.dueBackOpenLines !== live.summary.dueBackOpenLines);

  return (
    <div className={`rounded-2xl border px-4 py-3 ${tone}`}>
      <p className="text-sm font-semibold text-[var(--pp-text)]">
        {formatBusinessDate(audit.businessDate)}
      </p>
      <p className="mt-1 text-sm text-[var(--pp-text)]">
        {viewingSaved
          ? `Saved copy from ${formatWhen(audit.generatedAt)} (${audit.generatedBy === "cron" ? "automatic" : "staff"}).`
          : savedToday
            ? `Official copy saved ${formatWhen(savedToday.generatedAt)}. You are looking at live numbers.`
            : "No official copy saved for this date yet. It saves automatically each evening."}
      </p>
      {changed && (
        <p className="mt-1 text-sm text-[var(--pp-text)]">
          Live numbers differ from the saved copy. Save again to update the official audit.
        </p>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint: string;
}) {
  return (
    <div className="pp-stat-card rounded-2xl p-4">
      <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-[var(--pp-text-muted)]">
        {label}
      </p>
      <p className="mt-2 text-2xl font-semibold pp-accent-text">{value}</p>
      <p className="mt-1 text-[11px] text-[var(--pp-text-muted)]">{hint}</p>
    </div>
  );
}

function LineRow({ line }: { line: EodLine }) {
  return (
    <li className="rounded-xl border border-[var(--pp-border)] bg-[var(--pp-bg)] px-3 py-3">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm font-medium text-[var(--pp-text)]">{line.name}</p>
        <p className="shrink-0 text-sm font-semibold text-[var(--pp-text)]">
          {pieces(line.qty)}
        </p>
      </div>
      <p className="mt-1 text-xs text-[var(--pp-text-muted)]">
        {line.statusLabel}
        {line.contractNumber ? ` · Contract ${line.contractNumber}` : ""}
        {` · Out ${line.delivery} · Back ${line.pickup}`}
      </p>
    </li>
  );
}
