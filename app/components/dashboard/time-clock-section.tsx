"use client";

import { TimeClockAdmin } from "@/app/components/dashboard/time-clock-admin";
import {
  formatDuration,
  formatShopTime,
  shopDate,
} from "@/lib/timeclock-calc";
import {
  CREWS,
  crewLabel,
  type CrewId,
  type TimeClockSnapshot,
  type TimeShift,
} from "@/lib/timeclock-types";
import { useCallback, useEffect, useMemo, useState } from "react";

const WHO_KEY = "pp-timeclock-employee";

export function TimeClockSection({
  isOwner,
  onRequestOwner,
}: {
  isOwner: boolean;
  onRequestOwner: () => void;
}) {
  const [me, setMe] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      return localStorage.getItem(WHO_KEY);
    } catch {
      return null;
    }
  });
  const [picking, setPicking] = useState(false);
  const [showTeam, setShowTeam] = useState(true);
  const [day, setDay] = useState<string | null>(null);
  const [week, setWeek] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<TimeClockSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [crewOpen, setCrewOpen] = useState(false);
  const [crewPick, setCrewPick] = useState<{ id: string; crew: CrewId } | null>(null);
  const [jobNote, setJobNote] = useState("");
  const [jobQuoteId, setJobQuoteId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const params = new URLSearchParams();
      if (me) params.set("me", me);
      if (day) params.set("day", day);
      if (week) params.set("week", week);
      if (isOwner) params.set("owner", "1");
      const query = params.toString();
      const response = await fetch(query ? `/api/timeclock?${query}` : "/api/timeclock", {
        credentials: "include",
        signal,
      });
      const data = (await response.json()) as TimeClockSnapshot & { error?: string };
      if (!response.ok) throw new Error(data.error || "Could not load the time clock.");
      const stillActive = me
        ? data.employees.some((person) => person.id === me && person.active)
        : true;
      if (me && !stillActive) {
        try {
          localStorage.removeItem(WHO_KEY);
        } catch {
          // ignore
        }
        setMe(null);
      }
      setSnapshot(data);
      setError(null);
    },
    [me, day, week, isOwner],
  );

  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void load(controller.signal).catch((loadError: unknown) => {
        if (controller.signal.aborted) return;
        setError(loadError instanceof Error ? loadError.message : "Could not load the time clock.");
      });
    }, 0);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [load]);

  useEffect(() => {
    if (!snapshot) return;
    const open =
      Boolean(snapshot.mine?.openShift) || (snapshot.admin?.onTheClock.length ?? 0) > 0;
    if (!open) return;
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
      void load().catch(() => undefined);
    }, 30_000);
    return () => window.clearInterval(timer);
  }, [snapshot, load]);

  const person = snapshot?.employees.find((entry) => entry.id === me && entry.active) ?? null;
  const openShift = person ? snapshot?.mine?.openShift ?? null : null;
  const onBreak = Boolean(openShift?.breaks.some((span) => !span.end));
  const selectedCrew =
    person && crewPick?.id === person.id ? crewPick.crew : person?.crew;

  const run = useCallback(
    async (body: Record<string, unknown>) => {
      setPending(true);
      setError(null);
      try {
        const response = await fetch("/api/timeclock", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ me, day, week, ...body }),
        });
        const data = (await response.json()) as TimeClockSnapshot & { error?: string };
        if (!response.ok) throw new Error(data.error || "Try again.");
        setSnapshot(data);
      } finally {
        setPending(false);
      }
    },
    [me, day, week],
  );

  function remember(id: string) {
    setMe(id);
    setPicking(false);
    setCrewOpen(false);
    try {
      localStorage.setItem(WHO_KEY, id);
    } catch {
      // ignore
    }
  }

  async function punch(action: "clock-in" | "clock-out" | "break-start" | "break-end") {
    if (!person) return;
    try {
      await run({
        action,
        employeeId: person.id,
        crew: selectedCrew ?? person.crew,
        jobNote,
        jobQuoteId,
      });
      if (action === "clock-in") {
        setJobNote("");
        setJobQuoteId(null);
      }
    } catch (punchError) {
      setError(punchError instanceof Error ? punchError.message : "Try again.");
    }
  }

  const todayMinutes = liveMinutes(snapshot?.mine?.todayMinutes ?? 0, snapshot, openShift, onBreak, nowMs);
  const weekMinutes = liveMinutes(snapshot?.mine?.weekMinutes ?? 0, snapshot, openShift, onBreak, nowMs);
  const teamMode = isOwner && showTeam;

  if (!snapshot && !error) {
    return (
      <p className="py-16 text-center text-sm text-[var(--pp-text-muted)]">Loading time clock…</p>
    );
  }

  if (!snapshot) {
    return (
      <p role="alert" className="py-16 text-center text-sm text-red-600">
        {error}
      </p>
    );
  }

  if (teamMode && snapshot?.admin) {
    return (
      <TimeClockAdmin
        snapshot={snapshot}
        busy={pending}
        error={error}
        onClockMyself={() => setShowTeam(false)}
        onChangeDay={setDay}
        onChangeWeek={setWeek}
        onAction={async (body) => {
          try {
            await run(body);
          } catch (actionError) {
            setError(actionError instanceof Error ? actionError.message : "Try again.");
            throw actionError;
          }
        }}
      />
    );
  }

  if (!person || picking || !snapshot) {
    return (
      <NamePicker
        employees={snapshot?.employees ?? []}
        onPick={remember}
        onCancel={person ? () => setPicking(false) : undefined}
      />
    );
  }

  const since = openShift ? formatShopTime(openShift.clockIn) : null;
  const startedYesterday =
    openShift && snapshot ? shopDate(new Date(openShift.clockIn)) !== snapshot.today : false;

  return (
    <div className="mx-auto flex w-full max-w-lg flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-[var(--pp-text-muted)]">
            Clocking as
          </p>
          <h2 className="text-2xl font-semibold tracking-tight text-[var(--pp-text)]">
            {person.name}
          </h2>
          <p className="text-sm text-[var(--pp-text-muted)]">{crewLabel(selectedCrew ?? person.crew)}</p>
        </div>
        <button
          type="button"
          onClick={() => setPicking(true)}
          className="min-h-11 shrink-0 rounded-xl border border-[var(--pp-border)] px-3 text-sm font-semibold text-[var(--pp-text)]"
        >
          Not you?
        </button>
      </div>

      <section className="rounded-3xl border border-[var(--pp-border)] bg-[var(--pp-panel)] px-4 py-5">
        <p
          className={`text-sm font-semibold uppercase tracking-[0.16em] ${
            onBreak
              ? "text-amber-600"
              : openShift
                ? "pp-accent-text"
                : "text-[var(--pp-text-muted)]"
          }`}
          aria-live="polite"
        >
          {onBreak ? "On break" : openShift ? "On the clock" : "Off the clock"}
        </p>
        {openShift && (
          <p className="mt-1 text-sm text-[var(--pp-text-muted)]">
            Since {startedYesterday ? "yesterday " : ""}
            {since}
            {openShift.jobNote ? ` · ${openShift.jobNote}` : ""}
          </p>
        )}
        <div className="mt-4 grid grid-cols-2 gap-3">
          <HoursTile label="Today" value={formatDuration(todayMinutes)} />
          <HoursTile
            label="This week"
            value={formatDuration(weekMinutes)}
            hint={
              (snapshot.mine?.weekOvertimeMinutes ?? 0) > 0
                ? `${formatDuration(snapshot.mine?.weekOvertimeMinutes ?? 0)} overtime`
                : "40h week"
            }
          />
        </div>
      </section>

      {error && (
        <p role="alert" className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-sm text-red-600">
          {error}
        </p>
      )}

      {!openShift && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm text-[var(--pp-text)]">
              Crew: <span className="font-semibold">{crewLabel(selectedCrew ?? person.crew)}</span>
            </p>
            <button
              type="button"
              onClick={() => setCrewOpen((open) => !open)}
              className="min-h-11 rounded-xl px-2 text-sm font-semibold pp-accent-text"
            >
              {crewOpen ? "Done" : "Change crew"}
            </button>
          </div>
          {crewOpen && (
            <div className="flex flex-wrap gap-2">
              {CREWS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => {
                    setCrewPick({ id: person.id, crew: option.id });
                    setCrewOpen(false);
                  }}
                  className={`min-h-11 rounded-full px-4 text-sm font-semibold ${
                    option.id === (selectedCrew ?? person.crew)
                      ? "bg-[var(--pp-accent)] text-white"
                      : "border border-[var(--pp-border)] text-[var(--pp-text)]"
                  }`}
                >
                  {option.label}
                </button>
              ))}
            </div>
          )}
          <label className="block text-sm font-medium text-[var(--pp-text)]">
            Job or event
            <span className="ml-1 font-normal text-[var(--pp-text-muted)]">(optional)</span>
            <input
              value={jobNote}
              onChange={(event) => {
                setJobNote(event.target.value);
                setJobQuoteId(null);
              }}
              placeholder="Smith wedding, shop day…"
              className="pp-input mt-1 w-full px-4 py-3 text-base"
              maxLength={120}
            />
          </label>
          {snapshot.jobs.length > 0 && (
            <div className="flex gap-2 overflow-x-auto pb-1">
              {snapshot.jobs.map((job) => (
                <button
                  key={job.id}
                  type="button"
                  onClick={() => {
                    setJobNote(job.label);
                    setJobQuoteId(job.id);
                  }}
                  className={`shrink-0 rounded-full border px-3 py-2 text-left text-xs font-semibold ${
                    jobQuoteId === job.id
                      ? "border-[var(--pp-accent)] bg-[var(--pp-accent)] text-white"
                      : "border-[var(--pp-border)] text-[var(--pp-text)]"
                  }`}
                >
                  {job.label}
                </button>
              ))}
            </div>
          )}
          <p className="text-xs leading-5 text-[var(--pp-text-muted)]">
            Quote-board events from the next couple of days show up here. Point of Rental
            holds do not include a customer name, so type the event if it is not listed.
          </p>
        </div>
      )}

      <div className="space-y-3">
        {!openShift && (
          <button
            type="button"
            disabled={pending}
            onClick={() => void punch("clock-in")}
            className="min-h-16 w-full rounded-2xl bg-[var(--pp-accent)] text-lg font-semibold text-white shadow-md disabled:opacity-60"
          >
            {pending ? "Saving…" : `Clock in as ${person.name}`}
          </button>
        )}
        {openShift && onBreak && (
          <button
            type="button"
            disabled={pending}
            onClick={() => void punch("break-end")}
            className="min-h-16 w-full rounded-2xl bg-[var(--pp-accent)] text-lg font-semibold text-white disabled:opacity-60"
          >
            {pending ? "Saving…" : "End break"}
          </button>
        )}
        {openShift && (
          <button
            type="button"
            disabled={pending}
            onClick={() => void punch("clock-out")}
            className="min-h-16 w-full rounded-2xl bg-[var(--pp-text)] text-lg font-semibold text-[var(--pp-bg)] disabled:opacity-60"
          >
            {pending ? "Saving…" : `Clock out ${person.name}`}
          </button>
        )}
        {openShift && !onBreak && (
          <button
            type="button"
            disabled={pending}
            onClick={() => void punch("break-start")}
            className="min-h-14 w-full rounded-2xl border border-[var(--pp-border)] text-base font-semibold text-[var(--pp-text)] disabled:opacity-60"
          >
            Start break
          </button>
        )}
      </div>

      <p className="text-xs leading-5 text-[var(--pp-text-muted)]">
        Breaks are unpaid and come out of the total. A missed punch has to be fixed by
        Michelle or Josh so the change is saved with their name.
      </p>

      {snapshot.mine && snapshot.mine.todayShifts.length > 0 && (
        <TodayList shifts={snapshot.mine.todayShifts} />
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        {isOwner ? (
          <button
            type="button"
            onClick={() => setShowTeam(true)}
            className="min-h-12 flex-1 rounded-2xl border border-[var(--pp-border)] text-sm font-semibold text-[var(--pp-text)]"
          >
            Team hours
          </button>
        ) : (
          <button
            type="button"
            onClick={onRequestOwner}
            className="min-h-12 flex-1 rounded-2xl border border-[var(--pp-border)] text-sm font-semibold text-[var(--pp-text)]"
          >
            Owner: hours & missed punches
          </button>
        )}
      </div>
    </div>
  );
}

function liveMinutes(
  base: number,
  snapshot: TimeClockSnapshot | null,
  openShift: TimeShift | null,
  onBreak: boolean,
  nowMs: number,
) {
  if (!snapshot || !openShift || onBreak) return base;
  const extra = Math.max(0, nowMs - Date.parse(snapshot.serverNow));
  return base + Math.round(extra / 60_000);
}

function HoursTile({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-2xl bg-[var(--pp-accent-muted)] px-3 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[var(--pp-text-muted)]">
        {label}
      </p>
      <p className="mt-1 text-2xl font-semibold tabular-nums text-[var(--pp-text)]">{value}</p>
      {hint && <p className="mt-0.5 text-xs text-[var(--pp-text-muted)]">{hint}</p>}
    </div>
  );
}

function TodayList({ shifts }: { shifts: TimeShift[] }) {
  return (
    <section className="rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-panel)] p-4">
      <h3 className="text-sm font-semibold text-[var(--pp-text)]">Punches today</h3>
      <ul className="mt-3 space-y-3">
        {shifts.map((shift) => (
          <li key={shift.id} className="text-sm text-[var(--pp-text)]">
            <p className={shift.voided ? "line-through text-[var(--pp-text-muted)]" : ""}>
              {formatShopTime(shift.clockIn)}
              {" – "}
              {shift.clockOut ? formatShopTime(shift.clockOut) : "still in"}
              {shift.jobNote ? ` · ${shift.jobNote}` : ""}
              {shift.voided ? " · voided" : ""}
            </p>
            {shift.breaks.length > 0 && (
              <p className="text-xs text-[var(--pp-text-muted)]">
                Breaks:{" "}
                {shift.breaks
                  .map(
                    (span) =>
                      `${formatShopTime(span.start)}–${span.end ? formatShopTime(span.end) : "now"}`,
                  )
                  .join(", ")}
              </p>
            )}
            {shift.audit
              .filter((entry) => entry.note && entry.byRole === "owner")
              .map((entry, index) => (
                <p key={`${entry.at}-${index}`} className="text-xs text-[var(--pp-text-muted)]">
                  {entry.byName}: {entry.note}
                </p>
              ))}
          </li>
        ))}
      </ul>
    </section>
  );
}

function NamePicker({
  employees,
  onPick,
  onCancel,
}: {
  employees: TimeClockSnapshot["employees"];
  onPick: (id: string) => void;
  onCancel?: () => void;
}) {
  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return employees.filter((person) => person.active && person.name.toLowerCase().includes(needle));
  }, [employees, query]);

  return (
    <div className="mx-auto w-full max-w-lg">
      <div className="mb-4 flex items-end justify-between gap-3">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.18em] pp-accent-text">
            Time clock
          </p>
          <h2 className="mt-1 text-2xl font-semibold text-[var(--pp-text)]">Who is clocking in?</h2>
        </div>
        {onCancel && (
          <button type="button" onClick={onCancel} className="min-h-11 text-sm font-semibold pp-accent-text">
            Back
          </button>
        )}
      </div>
      <input
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Type your name"
        className="pp-input mb-4 w-full px-4 py-3 text-base"
        autoComplete="name"
      />
      <div className="space-y-5">
        {CREWS.map((crew) => {
          const people = filtered.filter((person) => person.crew === crew.id);
          if (people.length === 0) return null;
          return (
            <section key={crew.id}>
              <h3 className="mb-2 text-[11px] font-semibold uppercase tracking-[0.16em] text-[var(--pp-text-muted)]">
                {crew.label}
              </h3>
              <div className="grid grid-cols-2 gap-2">
                {people.map((person) => (
                  <button
                    key={person.id}
                    type="button"
                    onClick={() => onPick(person.id)}
                    className="min-h-14 rounded-2xl border border-[var(--pp-border)] bg-[var(--pp-panel)] px-3 text-left text-base font-semibold text-[var(--pp-text)]"
                  >
                    {person.name}
                  </button>
                ))}
              </div>
            </section>
          );
        })}
        {filtered.length === 0 && (
          <p className="text-sm text-[var(--pp-text-muted)]">No one matches that name.</p>
        )}
      </div>
    </div>
  );
}
