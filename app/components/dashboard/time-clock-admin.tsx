"use client";

import { PageHeader } from "@/app/components/dashboard/page-header";
import {
  addDays,
  formatDecimalHours,
  formatDuration,
  formatShopDate,
  formatShopHm,
  formatShopTime,
  shopDate,
  weekStartOfDate,
} from "@/lib/timeclock-calc";
import {
  CREWS,
  crewLabel,
  type CrewId,
  type HoursExportPreview,
  type TimeClockSnapshot,
  type TimeEmployee,
  type TimeShift,
} from "@/lib/timeclock-types";
import { FormEvent, useEffect, useState } from "react";

const OWNERS = ["Michelle Mershon", "Josh Mershon"] as const;

type Tab = "now" | "today" | "week" | "export" | "people";

type FixDraft = {
  shiftId?: string;
  employeeId: string;
  date: string;
  clockIn: string;
  clockOut: string;
  breaks: { start: string; end: string }[];
  crew: CrewId;
  jobNote: string;
};

export function TimeClockAdmin({
  snapshot,
  busy,
  error,
  onClockMyself,
  onChangeDay,
  onChangeWeek,
  onAction,
}: {
  snapshot: TimeClockSnapshot;
  busy: boolean;
  error: string | null;
  onClockMyself: () => void;
  onChangeDay: (day: string) => void;
  onChangeWeek: (week: string) => void;
  onAction: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [tab, setTab] = useState<Tab>("now");
  const [fix, setFix] = useState<FixDraft | null>(null);
  const admin = snapshot.admin;
  if (!admin) return null;

  const tabs: { id: Tab; label: string }[] = [
    { id: "now", label: "Now" },
    { id: "today", label: "Day" },
    { id: "week", label: "Week" },
    { id: "export", label: "Payroll file" },
    { id: "people", label: "People" },
  ];

  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader
        eyebrow="Owner"
        title="Time clock"
        description="Who is here, hours for the day and the Monday–Sunday week, and a file for payroll. Overtime is anything past 40 hours. Times are Tulsa."
        action={
          <button
            type="button"
            onClick={onClockMyself}
            className="min-h-11 rounded-xl bg-[var(--pp-accent)] px-4 text-sm font-semibold text-white"
          >
            Clock myself
          </button>
        }
      />

      <div className="mb-4 flex flex-wrap gap-2">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => {
              setTab(item.id);
              setFix(null);
            }}
            className={`rounded-full px-4 py-2 text-sm font-semibold ${
              tab === item.id
                ? "bg-[var(--pp-accent)] text-white"
                : "border border-[var(--pp-border)] text-[var(--pp-text)]"
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <p role="alert" className="mb-4 rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600">
          {error}
        </p>
      )}

      {tab === "now" && (
        <NowList
          rows={admin.onTheClock}
          onFix={(row) => {
            setFix({
              shiftId: row.shiftId,
              employeeId: row.employeeId,
              date: shopDate(new Date(row.clockIn)),
              clockIn: formatShopHm(row.clockIn),
              clockOut: "",
              breaks: row.breaks.map((span) => ({
                start: formatShopHm(span.start),
                end: span.end ? formatShopHm(span.end) : "",
              })),
              crew: row.crew,
              jobNote: row.jobNote ?? "",
            });
          }}
        />
      )}

      {tab === "today" && (
        <DayList
          snapshot={snapshot}
          onPrevious={() => onChangeDay(addDays(admin.day, -1))}
          onNext={() => onChangeDay(addDays(admin.day, 1))}
          onAdd={() => {
            const person = snapshot.employees.find((entry) => entry.active) ?? snapshot.employees[0];
            if (!person) return;
            setFix({
              employeeId: person.id,
              date: admin.day,
              clockIn: "08:00",
              clockOut: "16:30",
              breaks: [],
              crew: person.crew,
              jobNote: "",
            });
          }}
          onFix={(shift) => setFix(draftFromShift(shift))}
        />
      )}

      {tab === "week" && (
        <WeekList
          snapshot={snapshot}
          onPrevious={() => onChangeWeek(addDays(snapshot.weekStart, -7))}
          onNext={() => onChangeWeek(addDays(snapshot.weekStart, 7))}
        />
      )}

      {tab === "export" && <ExportPanel today={snapshot.today} />}

      {tab === "people" && (
        <PeoplePanel employees={snapshot.employees} busy={busy} onAction={onAction} />
      )}

      {fix && (
        <FixCard
          draft={fix}
          employees={snapshot.employees}
          busy={busy}
          onChange={setFix}
          onClose={() => setFix(null)}
          onAction={async (body) => {
            await onAction(body);
            setFix(null);
          }}
        />
      )}
    </div>
  );
}

function draftFromShift(shift: TimeShift): FixDraft {
  return {
    shiftId: shift.id,
    employeeId: shift.employeeId,
    date: shopDate(new Date(shift.clockIn)),
    clockIn: formatShopHm(shift.clockIn),
    clockOut: shift.clockOut ? formatShopHm(shift.clockOut) : "",
    breaks: shift.breaks.map((span) => ({
      start: formatShopHm(span.start),
      end: span.end ? formatShopHm(span.end) : "",
    })),
    crew: shift.crew,
    jobNote: shift.jobNote ?? "",
  };
}

function NowList({
  rows,
  onFix,
}: {
  rows: NonNullable<TimeClockSnapshot["admin"]>["onTheClock"];
  onFix: (row: NonNullable<TimeClockSnapshot["admin"]>["onTheClock"][number]) => void;
}) {
  if (rows.length === 0) {
    return (
      <p className="rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-panel)] px-4 py-8 text-center text-sm text-[var(--pp-text-muted)]">
        Nobody is on the clock right now.
      </p>
    );
  }
  return (
    <ul className="space-y-3">
      {rows.map((row) => (
        <li key={row.shiftId} className="rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-panel)] p-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-lg font-semibold text-[var(--pp-text)]">{row.employeeName}</p>
              <p className="text-sm text-[var(--pp-text-muted)]">
                {crewLabel(row.crew)} · since {formatShopTime(row.clockIn)}
                {row.jobNote ? ` · ${row.jobNote}` : ""}
              </p>
            </div>
            <p className="text-right text-lg font-semibold tabular-nums text-[var(--pp-text)]">
              {formatDuration(row.minutes)}
            </p>
          </div>
          <p className={`mt-2 text-sm font-semibold ${row.onBreak ? "text-amber-600" : "pp-accent-text"}`}>
            {row.onBreak ? "On break" : "Working"}
          </p>
          {row.longShift && (
            <p className="mt-2 rounded-xl bg-amber-500/10 px-3 py-2 text-sm text-amber-700">
              Over 12 hours — this may be a missed clock-out.
            </p>
          )}
          <button
            type="button"
            onClick={() => onFix(row)}
            className="mt-3 min-h-11 rounded-xl border border-[var(--pp-border)] px-4 text-sm font-semibold text-[var(--pp-text)]"
          >
            Fix this punch
          </button>
        </li>
      ))}
    </ul>
  );
}

function DayList({
  snapshot,
  onPrevious,
  onNext,
  onAdd,
  onFix,
}: {
  snapshot: TimeClockSnapshot;
  onPrevious: () => void;
  onNext: () => void;
  onAdd: () => void;
  onFix: (shift: TimeShift) => void;
}) {
  const admin = snapshot.admin!;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={onPrevious} className="min-h-11 rounded-xl border border-[var(--pp-border)] px-3 text-sm font-semibold">
          Previous
        </button>
        <p className="text-center text-sm font-semibold text-[var(--pp-text)]">{formatShopDate(admin.day)}</p>
        <button type="button" onClick={onNext} className="min-h-11 rounded-xl border border-[var(--pp-border)] px-3 text-sm font-semibold">
          Next
        </button>
      </div>
      <button
        type="button"
        onClick={onAdd}
        className="min-h-12 w-full rounded-2xl bg-[var(--pp-accent)] text-sm font-semibold text-white"
      >
        Add a missed punch
      </button>
      {admin.daily.length === 0 && (
        <p className="text-sm text-[var(--pp-text-muted)]">No punches on this day.</p>
      )}
      <ul className="space-y-3">
        {admin.daily.map((row) => (
          <li key={row.employeeId} className="rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-panel)] p-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="font-semibold text-[var(--pp-text)]">{row.employeeName}</p>
                <p className="text-xs text-[var(--pp-text-muted)]">{crewLabel(row.crew)}</p>
              </div>
              <div className="text-right">
                <p className="font-semibold tabular-nums text-[var(--pp-text)]">{formatDuration(row.minutes)}</p>
                {row.overtimeMinutes > 0 && (
                  <p className="text-xs font-semibold text-amber-700">
                    OT {formatDuration(row.overtimeMinutes)}
                  </p>
                )}
              </div>
            </div>
            <ul className="mt-3 space-y-2">
              {row.shifts.map((shift) => (
                <li key={shift.id} className="rounded-xl bg-[var(--pp-accent-muted)] px-3 py-2 text-sm">
                  <p className={shift.voided ? "text-[var(--pp-text-muted)] line-through" : "text-[var(--pp-text)]"}>
                    {formatShopTime(shift.clockIn)} – {shift.clockOut ? formatShopTime(shift.clockOut) : "open"}
                    {shift.jobNote ? ` · ${shift.jobNote}` : ""}
                    {shift.voided ? " · voided" : ""}
                  </p>
                  {shift.breaks.length > 0 && (
                    <p className="text-xs text-[var(--pp-text-muted)]">
                      Breaks{" "}
                      {shift.breaks
                        .map((span) => `${formatShopHm(span.start)}–${span.end ? formatShopHm(span.end) : "open"}`)
                        .join(", ")}
                    </p>
                  )}
                  {shift.audit
                    .filter((entry) => entry.note)
                    .map((entry, index) => (
                      <p key={`${entry.at}-${index}`} className="text-xs text-[var(--pp-text)]">
                        {entry.byName} ({entry.action}): {entry.note}
                      </p>
                    ))}
                  {!shift.voided && (
                    <button
                      type="button"
                      onClick={() => onFix(shift)}
                      className="mt-2 min-h-10 text-sm font-semibold pp-accent-text"
                    >
                      Fix
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {admin.offToday.length > 0 && (
        <details className="rounded-2xl border border-[var(--pp-border)] px-4 py-3 text-sm">
          <summary className="cursor-pointer font-semibold text-[var(--pp-text)]">
            Not in this day ({admin.offToday.length})
          </summary>
          <p className="mt-2 text-[var(--pp-text-muted)]">
            {admin.offToday.map((person) => person.name).join(", ")}
          </p>
        </details>
      )}
    </div>
  );
}

function WeekList({
  snapshot,
  onPrevious,
  onNext,
}: {
  snapshot: TimeClockSnapshot;
  onPrevious: () => void;
  onNext: () => void;
}) {
  const admin = snapshot.admin!;
  const flagged = admin.weekly.filter((row) => row.flagged).length;
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <button type="button" onClick={onPrevious} className="min-h-11 rounded-xl border border-[var(--pp-border)] px-3 text-sm font-semibold">
          Previous
        </button>
        <p className="text-center text-sm font-semibold text-[var(--pp-text)]">
          {formatShopDate(snapshot.weekStart)} – {formatShopDate(snapshot.weekEnd)}
        </p>
        <button type="button" onClick={onNext} className="min-h-11 rounded-xl border border-[var(--pp-border)] px-3 text-sm font-semibold">
          Next
        </button>
      </div>
      <p className="text-sm text-[var(--pp-text-muted)]">
        {flagged === 0
          ? "Nobody is over 40 hours this week."
          : `${flagged} ${flagged === 1 ? "person is" : "people are"} over 40 hours.`}
      </p>
      <ul className="space-y-2">
        {admin.weekly.map((row) => (
          <li
            key={row.employeeId}
            className={`flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${
              row.flagged
                ? "border-amber-500/40 bg-amber-500/10"
                : "border-[var(--pp-border)] bg-[var(--pp-panel)]"
            }`}
          >
            <div>
              <p className="font-semibold text-[var(--pp-text)]">{row.employeeName}</p>
              <p className="text-xs text-[var(--pp-text-muted)]">
                {crewLabel(row.crew)}
                {row.active ? "" : " · inactive"}
              </p>
            </div>
            <div className="text-right">
              <p className="font-semibold tabular-nums text-[var(--pp-text)]">{formatDuration(row.minutes)}</p>
              {row.flagged && (
                <p className="text-xs font-bold uppercase tracking-wide text-amber-700">
                  OT {formatDuration(row.overtimeMinutes)}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
      {admin.weekly.length === 0 && (
        <p className="text-sm text-[var(--pp-text-muted)]">No hours in this week yet.</p>
      )}
    </div>
  );
}

function ExportPanel({ today }: { today: string }) {
  const [start, setStart] = useState(weekStartOfDate(today));
  const [days, setDays] = useState(7);
  const [preview, setPreview] = useState<HoursExportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch(
          `/api/timeclock/export?start=${start}&days=${days}&format=json`,
          { credentials: "include", signal: controller.signal },
        );
        const data = (await response.json()) as HoursExportPreview & { error?: string };
        if (!response.ok) throw new Error(data.error || "Couldn't preview the file.");
        setPreview(data);
        setError(null);
      } catch (previewError) {
        if (controller.signal.aborted) return;
        setError(previewError instanceof Error ? previewError.message : "Couldn't preview the file.");
      }
    })();
    return () => controller.abort();
  }, [start, days]);

  async function download() {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/timeclock/export?start=${start}&days=${days}`, {
        credentials: "include",
      });
      if (!response.ok) {
        const data = (await response.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error || "Couldn't download the file.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = preview?.filename || "party-perfect-hours.csv";
      link.click();
      URL.revokeObjectURL(url);
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : "Couldn't download the file.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4 rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-panel)] p-4">
      <p className="text-sm leading-6 text-[var(--pp-text-muted)]">
        Columns: employee, date, in, out, breaks, total, overtime. Totals are hours after
        unpaid breaks. Overtime is the part of that day past 40 hours in the Monday–Sunday
        week, even if this file starts mid-week. Open punches are left out.
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            setStart(weekStartOfDate(today));
            setDays(7);
          }}
          className="min-h-11 rounded-xl border border-[var(--pp-border)] px-3 text-sm font-semibold"
        >
          This week
        </button>
        <button
          type="button"
          onClick={() => {
            setStart(addDays(weekStartOfDate(today), -7));
            setDays(7);
          }}
          className="min-h-11 rounded-xl border border-[var(--pp-border)] px-3 text-sm font-semibold"
        >
          Last week
        </button>
        <button
          type="button"
          onClick={() => setDays(14)}
          className={`min-h-11 rounded-xl px-3 text-sm font-semibold ${
            days === 14 ? "bg-[var(--pp-accent)] text-white" : "border border-[var(--pp-border)]"
          }`}
        >
          Two weeks
        </button>
      </div>
      <label className="block text-sm font-medium text-[var(--pp-text)]">
        Period starts
        <input
          type="date"
          value={start}
          onChange={(event) => setStart(event.target.value)}
          className="pp-input mt-1 w-full px-4 py-3 text-base"
        />
      </label>
      {preview && (
        <p className="text-sm text-[var(--pp-text)]">
          {formatShopDate(preview.start)} – {formatShopDate(preview.end)} · {preview.rowCount} rows ·{" "}
          {preview.employeeCount} people · {formatDuration(preview.totalMinutes)} · OT{" "}
          {formatDecimalHours(preview.overtimeMinutes)}h
        </p>
      )}
      {preview && preview.openNames.length > 0 && (
        <p className="rounded-xl bg-amber-500/10 px-3 py-2 text-sm text-amber-800">
          Still on the clock, so their open hours are not in the file: {preview.openNames.join(", ")}.
          Clock them out or add the missing out-time first.
        </p>
      )}
      {error && <p className="text-sm text-red-600">{error}</p>}
      <button
        type="button"
        disabled={busy}
        onClick={() => void download()}
        className="min-h-12 w-full rounded-2xl bg-[var(--pp-accent)] text-sm font-semibold text-white disabled:opacity-60"
      >
        {busy ? "Preparing…" : "Download CSV"}
      </button>
    </div>
  );
}

function PeoplePanel({
  employees,
  busy,
  onAction,
}: {
  employees: TimeEmployee[];
  busy: boolean;
  onAction: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [crew, setCrew] = useState<CrewId>("delivery");
  const [query, setQuery] = useState("");
  const [drafts, setDrafts] = useState<Record<string, { name: string; crew: CrewId; active: boolean }>>({});
  const needle = query.trim().toLowerCase();
  const visible = employees.filter((person) => person.name.toLowerCase().includes(needle));

  async function add(event: FormEvent) {
    event.preventDefault();
    try {
      await onAction({ action: "add-employee", name, crew });
      setName("");
    } catch {
      // The parent shows the error.
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={(event) => void add(event)} className="space-y-2 rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-panel)] p-4">
        <p className="text-sm font-semibold text-[var(--pp-text)]">Add someone</p>
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Name"
          className="pp-input w-full px-4 py-3 text-base"
          required
        />
        <select
          value={crew}
          onChange={(event) => setCrew(event.target.value as CrewId)}
          className="pp-input w-full px-4 py-3 text-base"
        >
          {CREWS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
        <button
          type="submit"
          disabled={busy}
          className="min-h-12 w-full rounded-2xl bg-[var(--pp-accent)] text-sm font-semibold text-white disabled:opacity-60"
        >
          Add to roster
        </button>
      </form>
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Find a person"
        className="pp-input w-full px-4 py-3 text-base"
      />
      <ul className="space-y-3">
        {visible.map((person) => {
          const draft = drafts[person.id] ?? {
            name: person.name,
            crew: person.crew,
            active: person.active,
          };
          return (
            <li key={person.id} className="rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-panel)] p-4">
              <input
                value={draft.name}
                onChange={(event) =>
                  setDrafts((current) => ({ ...current, [person.id]: { ...draft, name: event.target.value } }))
                }
                className="pp-input w-full px-3 py-2 text-base font-semibold"
              />
              <div className="mt-2 flex gap-2">
                <select
                  value={draft.crew}
                  onChange={(event) =>
                    setDrafts((current) => ({
                      ...current,
                      [person.id]: { ...draft, crew: event.target.value as CrewId },
                    }))
                  }
                  className="pp-input min-w-0 flex-1 px-3 py-2 text-sm"
                >
                  {CREWS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setDrafts((current) => ({
                      ...current,
                      [person.id]: { ...draft, active: !draft.active },
                    }))
                  }
                  className="min-h-11 rounded-xl border border-[var(--pp-border)] px-3 text-sm font-semibold"
                >
                  {draft.active ? "Active" : "Inactive"}
                </button>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  void onAction({
                    action: "update-employee",
                    id: person.id,
                    name: draft.name,
                    crew: draft.crew,
                    active: draft.active,
                  }).catch(() => undefined);
                }}
                className="mt-2 min-h-11 text-sm font-semibold pp-accent-text disabled:opacity-60"
              >
                Save
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function FixCard({
  draft,
  employees,
  busy,
  onChange,
  onClose,
  onAction,
}: {
  draft: FixDraft;
  employees: TimeEmployee[];
  busy: boolean;
  onChange: (draft: FixDraft) => void;
  onClose: () => void;
  onAction: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [who, setWho] = useState<(typeof OWNERS)[number] | "other">("Michelle Mershon");
  const [other, setOther] = useState("");
  const [note, setNote] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);

  function updateBreak(index: number, field: "start" | "end", value: string) {
    const breaks = draft.breaks.map((span, i) => (i === index ? { ...span, [field]: value } : span));
    onChange({ ...draft, breaks });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setLocalError(null);
    const byName = who === "other" ? other.trim() : who;
    try {
      await onAction({
        action: "save-punch",
        shiftId: draft.shiftId,
        employeeId: draft.employeeId,
        date: draft.date,
        clockIn: draft.clockIn,
        clockOut: draft.clockOut,
        breaks: draft.breaks.filter((span) => span.start && span.end),
        crew: draft.crew,
        jobNote: draft.jobNote,
        byName,
        note,
      });
    } catch (saveError) {
      setLocalError(saveError instanceof Error ? saveError.message : "Try again.");
    }
  }

  async function voidPunch() {
    setLocalError(null);
    const byName = who === "other" ? other.trim() : who;
    if (!draft.shiftId) return;
    try {
      await onAction({
        action: "void-punch",
        shiftId: draft.shiftId,
        byName,
        note,
      });
    } catch (voidError) {
      setLocalError(voidError instanceof Error ? voidError.message : "Try again.");
    }
  }

  return (
    <form
      onSubmit={(event) => void save(event)}
      className="mt-4 space-y-3 rounded-2xl border border-[var(--pp-accent)] bg-[var(--pp-panel)] p-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-lg font-semibold text-[var(--pp-text)]">
          {draft.shiftId ? "Fix a punch" : "Add a missed punch"}
        </h3>
        <button type="button" onClick={onClose} className="min-h-11 text-sm font-semibold text-[var(--pp-text-muted)]">
          Close
        </button>
      </div>
      <p className="text-xs leading-5 text-[var(--pp-text-muted)]">
        If the out time is earlier than the in time, it counts as the next morning. The note
        and your name stay on the punch.
      </p>
      <label className="block text-sm font-medium">
        Person
        <select
          value={draft.employeeId}
          disabled={Boolean(draft.shiftId)}
          onChange={(event) => {
            const person = employees.find((entry) => entry.id === event.target.value);
            onChange({
              ...draft,
              employeeId: event.target.value,
              crew: person?.crew ?? draft.crew,
            });
          }}
          className="pp-input mt-1 w-full px-3 py-3 text-base"
        >
          {employees.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
              {person.active ? "" : " (inactive)"}
            </option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <label className="text-sm font-medium">
          Date
          <input
            type="date"
            required
            value={draft.date}
            onChange={(event) => onChange({ ...draft, date: event.target.value })}
            className="pp-input mt-1 w-full px-3 py-3 text-base"
          />
        </label>
        <label className="text-sm font-medium">
          In
          <input
            type="time"
            required
            value={draft.clockIn}
            onChange={(event) => onChange({ ...draft, clockIn: event.target.value })}
            className="pp-input mt-1 w-full px-3 py-3 text-base"
          />
        </label>
        <label className="text-sm font-medium">
          Out
          <input
            type="time"
            value={draft.clockOut}
            onChange={(event) => onChange({ ...draft, clockOut: event.target.value })}
            className="pp-input mt-1 w-full px-3 py-3 text-base"
          />
        </label>
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">Breaks (unpaid)</p>
        {draft.breaks.map((span, index) => (
          <div key={index} className="grid grid-cols-[1fr_1fr_auto] gap-2">
            <input
              type="time"
              value={span.start}
              onChange={(event) => updateBreak(index, "start", event.target.value)}
              className="pp-input px-3 py-3 text-base"
              aria-label="Break start"
            />
            <input
              type="time"
              value={span.end}
              onChange={(event) => updateBreak(index, "end", event.target.value)}
              className="pp-input px-3 py-3 text-base"
              aria-label="Break end"
            />
            <button
              type="button"
              onClick={() =>
                onChange({ ...draft, breaks: draft.breaks.filter((_, i) => i !== index) })
              }
              className="min-h-11 px-2 text-sm font-semibold text-red-600"
            >
              Remove
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => onChange({ ...draft, breaks: [...draft.breaks, { start: "12:00", end: "12:30" }] })}
          className="min-h-11 text-sm font-semibold pp-accent-text"
        >
          Add a break
        </button>
      </div>
      <label className="block text-sm font-medium">
        Crew
        <select
          value={draft.crew}
          onChange={(event) => onChange({ ...draft, crew: event.target.value as CrewId })}
          className="pp-input mt-1 w-full px-3 py-3 text-base"
        >
          {CREWS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm font-medium">
        Job or event
        <input
          value={draft.jobNote}
          onChange={(event) => onChange({ ...draft, jobNote: event.target.value })}
          className="pp-input mt-1 w-full px-3 py-3 text-base"
          maxLength={120}
        />
      </label>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Who is changing this?</legend>
        {OWNERS.map((owner) => (
          <label key={owner} className="flex min-h-11 items-center gap-2 text-sm">
            <input
              type="radio"
              name="who"
              checked={who === owner}
              onChange={() => setWho(owner)}
            />
            {owner}
          </label>
        ))}
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="radio" name="who" checked={who === "other"} onChange={() => setWho("other")} />
          Someone else
        </label>
        {who === "other" && (
          <input
            value={other}
            onChange={(event) => setOther(event.target.value)}
            placeholder="Name"
            className="pp-input w-full px-3 py-3 text-base"
          />
        )}
      </fieldset>
      <label className="block text-sm font-medium">
        What was wrong?
        <textarea
          required
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Forgot to clock out, left at 4:10"
          className="pp-input mt-1 w-full px-3 py-3 text-base"
          rows={3}
          minLength={8}
        />
      </label>
      {localError && <p className="text-sm text-red-600">{localError}</p>}
      <button
        type="submit"
        disabled={busy}
        className="min-h-12 w-full rounded-2xl bg-[var(--pp-accent)] text-sm font-semibold text-white disabled:opacity-60"
      >
        {busy ? "Saving…" : "Save punch"}
      </button>
      {draft.shiftId && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void voidPunch()}
          className="min-h-12 w-full rounded-2xl border border-red-500/40 text-sm font-semibold text-red-600 disabled:opacity-60"
        >
          Void this punch
        </button>
      )}
    </form>
  );
}
