/**
 * Time clock store.
 *
 * Auth stays the shared team password + owner PIN (lib/server-auth).
 * There is no per-person account, so the phone remembers who is holding
 * it and punches are stored under that roster name. Owner PIN is required
 * to change a punch, edit the roster, or download hours.
 *
 * Point of Rental reservations copied into this app are item holds without
 * a customer or crew, so a punch can carry a crew (from the roster) and an
 * optional event note. Nearby quote-board events are offered as shortcuts.
 */

import { getDurableRedis, readDurableJsonFresh, writeDurableJson } from "@/lib/durable-json";
import { listSavedQuotes } from "@/lib/quote-queue";
import {
  addDays,
  allocateSliceOvertime,
  buildPayrollCsv,
  formatShopTime,
  isYmd,
  rangesOverlap,
  shopDate,
  shopDateTimeToUtc,
  slicesForShift,
  sumMinutes,
  sumOvertime,
  weekEndSunday,
  weekStartOfDate,
  type SliceShift,
  type WorkSlice,
} from "@/lib/timeclock-calc";
import {
  CREWS,
  isCrewId,
  type CrewId,
  type HoursExportPreview,
  type JobChip,
  type OnClockRow,
  type QuietPerson,
  type TimeAudit,
  type TimeBreak,
  type TimeClockSnapshot,
  type TimeClockState,
  type TimeEmployee,
  type TimeShift,
  type WeekRow,
} from "@/lib/timeclock-types";

const KEY = "timeclock.json";
const LOCK_KEY = "pp:lock:timeclock";

export class TimeClockError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "TimeClockError";
    this.status = status;
  }
}

export interface TimeView {
  role: "employee" | "owner";
  /** Whose clock card to include. */
  me?: string;
  day?: string;
  week?: string;
}

/**
 * Starting roster from docs/TEAM_AND_WAREHOUSE.md (July 30, 2026 walkthrough).
 * Hays N and Alec are left off — both were gone before Aug 13, 2026.
 * Isabel, Urma, and Divine follow the spellings in that note; owners can rename them.
 */
const SEED_ROSTER: { name: string; crew: CrewId }[] = [
  { name: "Jorge A", crew: "delivery" },
  { name: "Vince", crew: "delivery" },
  { name: "Zach M", crew: "delivery" },
  { name: "Justin", crew: "delivery" },
  { name: "Jacob M", crew: "delivery" },
  { name: "Gustavo", crew: "delivery" },
  { name: "Tony M", crew: "delivery" },
  { name: "Javi", crew: "delivery" },
  { name: "Jorge D", crew: "delivery" },
  { name: "Andy D", crew: "delivery" },
  { name: "Mason M", crew: "tents" },
  { name: "Geno H", crew: "tents" },
  { name: "Jesus L", crew: "tents" },
  { name: "Gabriel", crew: "tents" },
  { name: "Selina", crew: "deco" },
  { name: "Ester", crew: "dish" },
  { name: "Isabel", crew: "dish" },
  { name: "Elizabeth", crew: "linen" },
  { name: "Brenda", crew: "linen" },
  { name: "Yessica", crew: "linen" },
  { name: "Urma", crew: "linen" },
  { name: "Lalo", crew: "pickup" },
  { name: "Herman", crew: "pickup" },
  { name: "Lauren", crew: "showroom" },
  { name: "Cayden", crew: "showroom" },
  { name: "Divine", crew: "showroom" },
  { name: "Shelly", crew: "showroom" },
  { name: "Michelle Mershon", crew: "office" },
  { name: "Josh Mershon", crew: "office" },
];

function emptyState(): TimeClockState {
  return { version: 1, employees: [], shifts: [] };
}

function slug(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function seedState(nowIso: string): TimeClockState {
  return {
    version: 1,
    employees: SEED_ROSTER.map((person) => ({
      id: `emp-${slug(person.name)}`,
      name: person.name,
      crew: person.crew,
      active: true,
      createdAt: nowIso,
      updatedAt: nowIso,
    })),
    shifts: [],
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return value as Record<string, unknown>;
}

function normalize(raw: unknown): TimeClockState {
  const record = asRecord(raw);
  const employees: TimeEmployee[] = [];
  const shifts: TimeShift[] = [];
  if (Array.isArray(record?.employees)) {
    for (const entry of record.employees) {
      const row = asRecord(entry);
      if (!row || typeof row.id !== "string" || typeof row.name !== "string") continue;
      if (!isCrewId(row.crew) || typeof row.active !== "boolean") continue;
      employees.push({
        id: row.id,
        name: row.name,
        crew: row.crew,
        active: row.active,
        createdAt: typeof row.createdAt === "string" ? row.createdAt : new Date().toISOString(),
        updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : new Date().toISOString(),
      });
    }
  }
  if (Array.isArray(record?.shifts)) {
    for (const entry of record.shifts) {
      const row = asRecord(entry);
      if (!row || typeof row.id !== "string" || typeof row.employeeId !== "string") continue;
      if (!isCrewId(row.crew) || typeof row.clockIn !== "string") continue;
      const breaks: TimeBreak[] = [];
      if (Array.isArray(row.breaks)) {
        for (const item of row.breaks) {
          const span = asRecord(item);
          if (!span || typeof span.id !== "string" || typeof span.start !== "string") continue;
          breaks.push({
            id: span.id,
            start: span.start,
            end: typeof span.end === "string" ? span.end : undefined,
          });
        }
      }
      const audit: TimeAudit[] = Array.isArray(row.audit)
        ? row.audit.filter((item): item is TimeAudit => {
            const auditRow = asRecord(item);
            return Boolean(
              auditRow &&
                typeof auditRow.at === "string" &&
                typeof auditRow.action === "string" &&
                typeof auditRow.byName === "string" &&
                (auditRow.byRole === "employee" || auditRow.byRole === "owner"),
            );
          })
        : [];
      shifts.push({
        id: row.id,
        employeeId: row.employeeId,
        crew: row.crew,
        jobNote: typeof row.jobNote === "string" ? row.jobNote : undefined,
        jobQuoteId: typeof row.jobQuoteId === "string" ? row.jobQuoteId : undefined,
        clockIn: row.clockIn,
        clockOut: typeof row.clockOut === "string" ? row.clockOut : undefined,
        breaks,
        voided: row.voided === true ? true : undefined,
        audit,
        createdAt: typeof row.createdAt === "string" ? row.createdAt : row.clockIn,
        updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : row.clockIn,
      });
    }
  }
  return { version: 1, employees, shifts };
}

let localChain: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const run = localChain.then(fn, fn);
  localChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  return enqueue(async () => {
    const redis = getDurableRedis();
    if (!redis) return fn();
    const token = crypto.randomUUID();
    for (let attempt = 0; attempt < 30; attempt++) {
      let got: unknown;
      try {
        got = await redis.set(LOCK_KEY, token, { nx: true, ex: 8 });
      } catch (error) {
        console.error("[timeclock] lock failed", error);
        throw new TimeClockError("Couldn't save that. Try again in a moment.", 503);
      }
      if (got === "OK" || got === true) {
        try {
          return await fn();
        } finally {
          try {
            const current = await redis.get<string>(LOCK_KEY);
            if (current === token) await redis.del(LOCK_KEY);
          } catch {
            // The lock expires on its own.
          }
        }
      }
      await new Promise((resolve) => setTimeout(resolve, 40 + attempt * 25));
    }
    throw new TimeClockError("Time clock is busy. Wait a second and try again.", 503);
  });
}

async function update(
  fn: (state: TimeClockState) => TimeClockState,
): Promise<TimeClockState> {
  return withLock(async () => {
    let state = normalize(await readDurableJsonFresh(KEY, emptyState()));
    const seeded = state.employees.length === 0;
    if (seeded) state = seedState(new Date().toISOString());
    const next = fn(state);
    if (seeded || next !== state) await writeDurableJson(KEY, next);
    return next;
  });
}

async function loadState(): Promise<TimeClockState> {
  const state = normalize(await readDurableJsonFresh(KEY, emptyState()));
  if (state.employees.length > 0) return state;
  return update((current) => current);
}

function cleanJob(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().replace(/\s+/g, " ").slice(0, 120);
  return text || undefined;
}

function cleanToken(value: unknown, max = 64): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().slice(0, max);
  if (!/^[A-Za-z0-9_-]+$/.test(text)) return undefined;
  return text;
}

function requirePerson(byName: string, note: string): { name: string; note: string } {
  const name = byName.trim().replace(/\s+/g, " ");
  const text = note.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 60) {
    throw new TimeClockError("Enter who is changing this punch.");
  }
  if (text.length < 8 || text.length > 500) {
    throw new TimeClockError("Write a short note about what was wrong (at least a few words).");
  }
  return { name, note: text };
}

function employeeName(state: TimeClockState, id: string): string {
  return state.employees.find((person) => person.id === id)?.name ?? "This person";
}

function assertNoOverlap(
  state: TimeClockState,
  employeeId: string,
  start: number,
  end: number,
  ignoreId?: string,
) {
  for (const shift of state.shifts) {
    if (shift.voided || shift.employeeId !== employeeId || shift.id === ignoreId) continue;
    const openStart = Date.parse(shift.clockIn);
    if (!Number.isFinite(openStart)) continue;
    const openEnd = shift.clockOut ? Date.parse(shift.clockOut) : Number.POSITIVE_INFINITY;
    if (!Number.isFinite(openEnd) || openEnd <= openStart) continue;
    if (!rangesOverlap(start, end, openStart, openEnd)) continue;
    const name = employeeName(state, employeeId);
    if (!shift.clockOut) {
      throw new TimeClockError(
        `${name} is still clocked in since ${formatShopTime(shift.clockIn)}. Clock out or fix that punch first.`,
      );
    }
    throw new TimeClockError(`${name} already has hours that overlap that time.`);
  }
}

function replaceShift(state: TimeClockState, shift: TimeShift): TimeClockState {
  return {
    ...state,
    shifts: state.shifts.map((entry) => (entry.id === shift.id ? shift : entry)),
  };
}

function findOpen(state: TimeClockState, employeeId: string): TimeShift | undefined {
  return state.shifts.find(
    (shift) => shift.employeeId === employeeId && !shift.voided && !shift.clockOut,
  );
}

function requireActive(state: TimeClockState, employeeId: string): TimeEmployee {
  const person = state.employees.find((entry) => entry.id === employeeId);
  if (!person || !person.active) {
    throw new TimeClockError("Pick your name from the active crew list.");
  }
  return person;
}

async function nearbyJobs(now: Date): Promise<JobChip[]> {
  try {
    const quotes = await listSavedQuotes();
    const today = shopDate(now);
    const window = new Set([
      addDays(today, -1),
      today,
      addDays(today, 1),
      addDays(today, 2),
    ]);
    const chips: JobChip[] = [];
    const seen = new Set<string>();
    for (const quote of quotes) {
      const date = quote.customer?.eventDate?.trim() ?? "";
      const name = quote.customer?.customerName?.trim() ?? "";
      if (!name || !window.has(date)) continue;
      const venue = quote.customer.venue?.trim();
      const label = (venue ? `${name} · ${venue}` : name).slice(0, 80);
      const key = `${date}|${label.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      chips.push({ id: quote.id, label, date });
    }
    chips.sort((a, b) => a.date.localeCompare(b.date) || a.label.localeCompare(b.label));
    return chips.slice(0, 8);
  } catch (error) {
    console.error("[timeclock] could not read quote board", error);
    return [];
  }
}

function viewDates(now: Date, view: TimeView) {
  const today = shopDate(now);
  const day = view.day && isYmd(view.day) ? view.day : today;
  const weekAnchor = view.week && isYmd(view.week) ? view.week : day;
  const weekStart = weekStartOfDate(weekAnchor);
  return { today, day, weekStart, weekEnd: weekEndSunday(weekStart) };
}

function sortPeople(people: TimeEmployee[]): TimeEmployee[] {
  const order = new Map(CREWS.map((crew, index) => [crew.id, index]));
  return [...people].sort(
    (a, b) =>
      (order.get(a.crew) ?? 99) - (order.get(b.crew) ?? 99) ||
      a.name.localeCompare(b.name),
  );
}

function sliceBundle(state: TimeClockState, now: Date) {
  const slices = state.shifts.flatMap((shift) => slicesForShift(shift, now));
  const overtime = allocateSliceOvertime(slices);
  return { slices, overtime };
}

function shiftsTouchingDay(state: TimeClockState, day: string, now: Date): TimeShift[] {
  return state.shifts.filter((shift) => {
    if (shopDate(new Date(shift.clockIn)) === day) return true;
    return slicesForShift(shift, now).some((slice) => slice.date === day);
  });
}

export async function getTimeClockSnapshot(view: TimeView, now = new Date()): Promise<TimeClockSnapshot> {
  const state = await loadState();
  const jobs = await nearbyJobs(now);
  return toSnapshot(state, jobs, view, now);
}

function toSnapshot(
  state: TimeClockState,
  jobs: JobChip[],
  view: TimeView,
  now: Date,
): TimeClockSnapshot {
  const dates = viewDates(now, view);
  const { slices, overtime } = sliceBundle(state, now);
  const people = sortPeople(state.employees);
  const visible =
    view.role === "owner" ? people : people.filter((person) => person.active);

  let mine: TimeClockSnapshot["mine"] = null;
  const focus = view.me ? people.find((person) => person.id === view.me) : undefined;
  if (focus && (view.role === "owner" || focus.active)) {
    const mineShifts = state.shifts.filter((shift) => shift.employeeId === focus.id);
    const openShift = mineShifts.find((shift) => !shift.voided && !shift.clockOut) ?? null;
    const todaySlices = slices.filter(
      (slice) => slice.employeeId === focus.id && slice.date === dates.today,
    );
    const weekSlices = slices.filter(
      (slice) =>
        slice.employeeId === focus.id &&
        slice.date >= dates.weekStart &&
        slice.date <= dates.weekEnd,
    );
    const todayShifts = mineShifts.filter(
      (shift) =>
        shopDate(new Date(shift.clockIn)) === dates.today ||
        slicesForShift(shift, now).some((slice) => slice.date === dates.today),
    );
    mine = {
      employeeId: focus.id,
      openShift,
      todayShifts,
      todayMinutes: sumMinutes(todaySlices),
      weekMinutes: sumMinutes(weekSlices),
      weekOvertimeMinutes: sumOvertime(weekSlices, overtime),
    };
  }

  return {
    role: view.role,
    serverNow: now.toISOString(),
    today: dates.today,
    weekStart: dates.weekStart,
    weekEnd: dates.weekEnd,
    crews: CREWS.map((crew) => ({ id: crew.id, label: crew.label })),
    employees: visible,
    jobs,
    mine,
    admin: view.role === "owner" ? buildAdmin(state, slices, overtime, dates, now) : null,
  };
}

function buildAdmin(
  state: TimeClockState,
  slices: WorkSlice[],
  overtime: Map<string, number>,
  dates: { day: string; weekStart: string; weekEnd: string },
  now: Date,
): NonNullable<TimeClockSnapshot["admin"]> {
  const names = new Map(state.employees.map((person) => [person.id, person]));
  const onTheClock: OnClockRow[] = state.shifts
    .filter((shift) => !shift.voided && !shift.clockOut)
    .map((shift) => {
      const person = names.get(shift.employeeId);
      const minutes = sumMinutes(slicesForShift(shift, now));
      const elapsed = now.getTime() - Date.parse(shift.clockIn);
      return {
        shiftId: shift.id,
        employeeId: shift.employeeId,
        employeeName: person?.name ?? "Unknown",
        crew: shift.crew,
        jobNote: shift.jobNote,
        clockIn: shift.clockIn,
        breaks: shift.breaks.map((span) => ({ start: span.start, end: span.end })),
        onBreak: shift.breaks.some((span) => !span.end),
        minutes,
        longShift: Number.isFinite(elapsed) && elapsed >= 12 * 60 * 60 * 1000,
      };
    })
    .sort((a, b) => a.clockIn.localeCompare(b.clockIn));

  const dayShifts = shiftsTouchingDay(state, dates.day, now);
  const byPerson = new Map<string, TimeShift[]>();
  for (const shift of dayShifts) {
    const list = byPerson.get(shift.employeeId) ?? [];
    list.push(shift);
    byPerson.set(shift.employeeId, list);
  }
  const daily = [...byPerson.entries()]
    .map(([employeeId, shifts]) => {
      const person = names.get(employeeId);
      const daySlices = slices.filter(
        (slice) => slice.employeeId === employeeId && slice.date === dates.day,
      );
      return {
        employeeId,
        employeeName: person?.name ?? "Unknown",
        crew: person?.crew ?? shifts[0]?.crew ?? "office",
        minutes: sumMinutes(daySlices),
        overtimeMinutes: sumOvertime(daySlices, overtime),
        onTheClock: shifts.some((shift) => !shift.voided && !shift.clockOut),
        shifts: [...shifts].sort((a, b) => a.clockIn.localeCompare(b.clockIn)),
      };
    })
    .sort((a, b) => Number(b.onTheClock) - Number(a.onTheClock) || a.employeeName.localeCompare(b.employeeName));

  const weekSlices = slices.filter(
    (slice) => slice.date >= dates.weekStart && slice.date <= dates.weekEnd,
  );
  const weekIds = new Set(weekSlices.map((slice) => slice.employeeId));
  const weekly: WeekRow[] = [...weekIds]
    .map((employeeId) => {
      const person = names.get(employeeId);
      const mine = weekSlices.filter((slice) => slice.employeeId === employeeId);
      const overtimeMinutes = sumOvertime(mine, overtime);
      return {
        employeeId,
        employeeName: person?.name ?? "Unknown",
        crew: person?.crew ?? "office",
        minutes: sumMinutes(mine),
        overtimeMinutes,
        flagged: overtimeMinutes > 0,
        active: person?.active ?? false,
      };
    })
    .sort(
      (a, b) =>
        Number(b.flagged) - Number(a.flagged) ||
        b.minutes - a.minutes ||
        a.employeeName.localeCompare(b.employeeName),
    );

  const worked = new Set(daily.map((row) => row.employeeId));
  const offToday: QuietPerson[] = state.employees
    .filter((person) => person.active && !worked.has(person.id))
    .map((person) => ({ id: person.id, name: person.name, crew: person.crew }));

  return {
    onTheClock,
    daily,
    weekly,
    offToday,
    day: dates.day,
    weekStart: dates.weekStart,
  };
}

async function finish(state: TimeClockState, view: TimeView, now: Date) {
  const jobs = await nearbyJobs(now);
  return toSnapshot(state, jobs, view, now);
}

export async function clockIn(input: {
  view: TimeView;
  employeeId: string;
  crew?: string;
  jobNote?: string;
  jobQuoteId?: string;
}): Promise<TimeClockSnapshot> {
  const now = new Date();
  const iso = now.toISOString();
  const state = await update((current) => {
    const person = requireActive(current, input.employeeId);
    const crew = isCrewId(input.crew) ? input.crew : person.crew;
    assertNoOverlap(current, person.id, now.getTime(), Number.POSITIVE_INFINITY);
    const shift: TimeShift = {
      id: `sh_${crypto.randomUUID()}`,
      employeeId: person.id,
      crew,
      jobNote: cleanJob(input.jobNote),
      jobQuoteId: cleanToken(input.jobQuoteId),
      clockIn: iso,
      breaks: [],
      audit: [
        {
          at: iso,
          action: "clock-in",
          byName: person.name,
          byRole: input.view.role,
        },
      ],
      createdAt: iso,
      updatedAt: iso,
    };
    return { ...current, shifts: [...current.shifts, shift] };
  });
  return finish(state, { ...input.view, me: input.employeeId }, now);
}

export async function clockOut(input: {
  view: TimeView;
  employeeId: string;
}): Promise<TimeClockSnapshot> {
  const now = new Date();
  const iso = now.toISOString();
  const state = await update((current) => {
    const person = requireActive(current, input.employeeId);
    const open = findOpen(current, person.id);
    if (!open) throw new TimeClockError("You're already off the clock.");
    const closedABreak = open.breaks.some((span) => !span.end);
    const audit = [
      ...open.audit,
      ...(closedABreak
        ? [
            {
              at: iso,
              action: "break-end" as const,
              byName: person.name,
              byRole: input.view.role,
              note: "Break ended at clock out.",
            },
          ]
        : []),
      {
        at: iso,
        action: "clock-out" as const,
        byName: person.name,
        byRole: input.view.role,
      },
    ];
    const next: TimeShift = {
      ...open,
      clockOut: iso,
      breaks: open.breaks.map((span) => (span.end ? span : { ...span, end: iso })),
      audit,
      updatedAt: iso,
    };
    return replaceShift(current, next);
  });
  return finish(state, { ...input.view, me: input.employeeId }, now);
}

export async function startBreak(input: {
  view: TimeView;
  employeeId: string;
}): Promise<TimeClockSnapshot> {
  const now = new Date();
  const iso = now.toISOString();
  const state = await update((current) => {
    const person = requireActive(current, input.employeeId);
    const open = findOpen(current, person.id);
    if (!open) throw new TimeClockError("Clock in before starting a break.");
    if (open.breaks.some((span) => !span.end)) {
      throw new TimeClockError("You're already on a break.");
    }
    if (open.breaks.length >= 8) {
      throw new TimeClockError("That's enough breaks on this punch. Clock out when you leave.");
    }
    const next: TimeShift = {
      ...open,
      breaks: [...open.breaks, { id: `br_${crypto.randomUUID()}`, start: iso }],
      audit: [
        ...open.audit,
        { at: iso, action: "break-start", byName: person.name, byRole: input.view.role },
      ],
      updatedAt: iso,
    };
    return replaceShift(current, next);
  });
  return finish(state, { ...input.view, me: input.employeeId }, now);
}

export async function endBreak(input: {
  view: TimeView;
  employeeId: string;
}): Promise<TimeClockSnapshot> {
  const now = new Date();
  const iso = now.toISOString();
  const state = await update((current) => {
    const person = requireActive(current, input.employeeId);
    const open = findOpen(current, person.id);
    if (!open) throw new TimeClockError("Clock in before ending a break.");
    const index = open.breaks.findIndex((span) => !span.end);
    if (index < 0) throw new TimeClockError("You're not on a break.");
    const breaks = open.breaks.map((span, i) => (i === index ? { ...span, end: iso } : span));
    const next: TimeShift = {
      ...open,
      breaks,
      audit: [
        ...open.audit,
        { at: iso, action: "break-end", byName: person.name, byRole: input.view.role },
      ],
      updatedAt: iso,
    };
    return replaceShift(current, next);
  });
  return finish(state, { ...input.view, me: input.employeeId }, now);
}

interface AdminTimes {
  date: string;
  clockIn: string;
  clockOut: string | null;
  breaks: { start: string; end: string }[];
}

function parseAdminTimes(input: AdminTimes, now: Date): {
  clockIn: string;
  clockOut?: string;
  breaks: TimeBreak[];
} {
  if (!isYmd(input.date)) throw new TimeClockError("Pick the day they worked.");
  const start = shopDateTimeToUtc(input.date, input.clockIn);
  if (!start) {
    throw new TimeClockError("That clock-in time doesn't exist in Tulsa (daylight saving).");
  }
  if (start.getTime() > now.getTime() + 2 * 60 * 1000) {
    throw new TimeClockError("Clock-in can't be in the future.");
  }

  let end: Date | null = null;
  if (input.clockOut) {
    end = shopDateTimeToUtc(input.date, input.clockOut);
    if (!end) {
      throw new TimeClockError("That clock-out time doesn't exist in Tulsa (daylight saving).");
    }
    if (end.getTime() <= start.getTime()) {
      end = shopDateTimeToUtc(addDays(input.date, 1), input.clockOut);
      if (!end || end.getTime() <= start.getTime()) {
        throw new TimeClockError("Clock-out has to be after clock-in.");
      }
    }
    if (end.getTime() > now.getTime() + 2 * 60 * 1000) {
      throw new TimeClockError("Clock-out can't be in the future.");
    }
  } else if (input.date !== shopDate(now)) {
    throw new TimeClockError("Add the clock-out time. A past day can't stay open.");
  }

  const limit = end ?? now;
  if (limit.getTime() - start.getTime() > 21 * 24 * 60 * 60 * 1000) {
    throw new TimeClockError("That punch is longer than 21 days. Check the times.");
  }
  if (input.breaks.length > 8) {
    throw new TimeClockError("Use 8 breaks or fewer.");
  }

  const parsed: { start: number; end: number }[] = [];
  for (const span of input.breaks) {
    let breakStart = shopDateTimeToUtc(input.date, span.start);
    let breakEnd = shopDateTimeToUtc(input.date, span.end);
    if (!breakStart || !breakEnd) {
      throw new TimeClockError("Check the break times. One of them isn't a real Tulsa time.");
    }
    if (breakStart.getTime() + 1000 < start.getTime()) {
      breakStart = shopDateTimeToUtc(addDays(input.date, 1), span.start);
    }
    if (breakEnd.getTime() + 1000 < start.getTime() || breakEnd.getTime() <= (breakStart?.getTime() ?? 0)) {
      breakEnd = shopDateTimeToUtc(addDays(input.date, 1), span.end);
    }
    if (!breakStart || !breakEnd || breakEnd.getTime() <= breakStart.getTime()) {
      throw new TimeClockError("Each break needs an end time after it starts.");
    }
    if (
      breakStart.getTime() + 1000 < start.getTime() ||
      breakEnd.getTime() > limit.getTime() + 60 * 1000
    ) {
      throw new TimeClockError("Breaks have to sit inside the punch.");
    }
    parsed.push({ start: breakStart.getTime(), end: breakEnd.getTime() });
  }
  parsed.sort((a, b) => a.start - b.start);
  for (let i = 1; i < parsed.length; i++) {
    if (parsed[i]!.start < parsed[i - 1]!.end) {
      throw new TimeClockError("Those breaks overlap.");
    }
  }

  return {
    clockIn: start.toISOString(),
    clockOut: end ? end.toISOString() : undefined,
    breaks: parsed.map((span) => ({
      id: `br_${crypto.randomUUID()}`,
      start: new Date(span.start).toISOString(),
      end: new Date(span.end).toISOString(),
    })),
  };
}

function beforeOf(shift: TimeShift): TimeAudit["before"] {
  return {
    clockIn: shift.clockIn,
    clockOut: shift.clockOut,
    breaks: shift.breaks.map((span) => ({ start: span.start, end: span.end })),
    crew: shift.crew,
    jobNote: shift.jobNote,
    voided: shift.voided,
  };
}

export async function savePunch(input: {
  view: TimeView;
  shiftId?: string;
  employeeId: string;
  date: string;
  clockIn: string;
  clockOut: string | null;
  breaks: { start: string; end: string }[];
  crew: string;
  jobNote?: string;
  byName: string;
  note: string;
}): Promise<TimeClockSnapshot> {
  if (input.view.role !== "owner") {
    throw new TimeClockError("Only an owner can change a punch. Ask Michelle or Josh.", 403);
  }
  const auditor = requirePerson(input.byName, input.note);
  if (!isCrewId(input.crew)) throw new TimeClockError("Pick a crew.");
  const crew = input.crew;
  const now = new Date();
  const iso = now.toISOString();
  const times = parseAdminTimes(
    {
      date: input.date,
      clockIn: input.clockIn,
      clockOut: input.clockOut,
      breaks: input.breaks,
    },
    now,
  );
  const state = await update((current) => {
    const person = current.employees.find((entry) => entry.id === input.employeeId);
    if (!person) throw new TimeClockError("That person isn't on the roster.");
    const start = Date.parse(times.clockIn);
    const end = times.clockOut ? Date.parse(times.clockOut) : Number.POSITIVE_INFINITY;
    const existing = input.shiftId
      ? current.shifts.find((shift) => shift.id === input.shiftId)
      : undefined;
    if (input.shiftId && !existing) throw new TimeClockError("That punch is gone.");
    if (existing && existing.employeeId !== person.id) {
      throw new TimeClockError("To give these hours to someone else, void this punch and add a new one.");
    }
    assertNoOverlap(current, person.id, start, end, existing?.id);
    if (existing) {
      const next: TimeShift = {
        ...existing,
        crew,
        jobNote: cleanJob(input.jobNote),
        clockIn: times.clockIn,
        clockOut: times.clockOut,
        breaks: times.breaks,
        voided: undefined,
        audit: [
          ...existing.audit,
          {
            at: iso,
            action: "correct",
            byName: auditor.name,
            byRole: "owner",
            note: auditor.note,
            before: beforeOf(existing),
          },
        ],
        updatedAt: iso,
      };
      return replaceShift(current, next);
    }
    const created: TimeShift = {
      id: `sh_${crypto.randomUUID()}`,
      employeeId: person.id,
      crew,
      jobNote: cleanJob(input.jobNote),
      clockIn: times.clockIn,
      clockOut: times.clockOut,
      breaks: times.breaks,
      audit: [
        {
          at: iso,
          action: "create",
          byName: auditor.name,
          byRole: "owner",
          note: auditor.note,
        },
      ],
      createdAt: iso,
      updatedAt: iso,
    };
    return { ...current, shifts: [...current.shifts, created] };
  });
  return finish(state, input.view, now);
}

export async function voidPunch(input: {
  view: TimeView;
  shiftId: string;
  byName: string;
  note: string;
}): Promise<TimeClockSnapshot> {
  if (input.view.role !== "owner") {
    throw new TimeClockError("Only an owner can change a punch. Ask Michelle or Josh.", 403);
  }
  const auditor = requirePerson(input.byName, input.note);
  const now = new Date();
  const iso = now.toISOString();
  const state = await update((current) => {
    const existing = current.shifts.find((shift) => shift.id === input.shiftId);
    if (!existing) throw new TimeClockError("That punch is gone.");
    if (existing.voided) throw new TimeClockError("That punch is already voided.");
    const next: TimeShift = {
      ...existing,
      voided: true,
      audit: [
        ...existing.audit,
        {
          at: iso,
          action: "void",
          byName: auditor.name,
          byRole: "owner",
          note: auditor.note,
          before: beforeOf(existing),
        },
      ],
      updatedAt: iso,
    };
    return replaceShift(current, next);
  });
  return finish(state, input.view, now);
}

export async function addEmployee(input: {
  view: TimeView;
  name: string;
  crew: string;
}): Promise<TimeClockSnapshot> {
  if (input.view.role !== "owner") {
    throw new TimeClockError("Only an owner can change the roster.", 403);
  }
  const name = input.name.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 60) {
    throw new TimeClockError("Enter the person's name.");
  }
  if (!isCrewId(input.crew)) throw new TimeClockError("Pick a crew.");
  const now = new Date();
  const iso = now.toISOString();
  const state = await update((current) => ({
    ...current,
    employees: [
      ...current.employees,
      {
        id: `emp_${crypto.randomUUID()}`,
        name,
        crew: input.crew as CrewId,
        active: true,
        createdAt: iso,
        updatedAt: iso,
      },
    ],
  }));
  return finish(state, input.view, now);
}

export async function updateEmployee(input: {
  view: TimeView;
  id: string;
  name: string;
  crew: string;
  active: boolean;
}): Promise<TimeClockSnapshot> {
  if (input.view.role !== "owner") {
    throw new TimeClockError("Only an owner can change the roster.", 403);
  }
  const name = input.name.trim().replace(/\s+/g, " ");
  if (name.length < 2 || name.length > 60) {
    throw new TimeClockError("Enter the person's name.");
  }
  if (!isCrewId(input.crew)) throw new TimeClockError("Pick a crew.");
  const now = new Date();
  const iso = now.toISOString();
  const state = await update((current) => {
    const person = current.employees.find((entry) => entry.id === input.id);
    if (!person) throw new TimeClockError("That person isn't on the roster.");
    if (!input.active && findOpen(current, person.id)) {
      throw new TimeClockError(
        `${person.name} is still on the clock. Clock them out before deactivating.`,
      );
    }
    return {
      ...current,
      employees: current.employees.map((entry) =>
        entry.id === person.id
          ? { ...entry, name, crew: input.crew as CrewId, active: input.active, updatedAt: iso }
          : entry,
      ),
    };
  });
  return finish(state, input.view, now);
}

export async function exportHours(
  start: string,
  days: number,
  now = new Date(),
): Promise<HoursExportPreview & { csv: string }> {
  if (!isYmd(start)) throw new TimeClockError("Pick a start date.");
  if (!Number.isInteger(days) || days < 1 || days > 16) {
    throw new TimeClockError("A pay period here is 1 to 16 days.");
  }
  const state = await loadState();
  const names = new Map(state.employees.map((person) => [person.id, person.name]));
  const closed: SliceShift[] = state.shifts.filter((shift) => !shift.voided && shift.clockOut);
  const file = buildPayrollCsv({ closedShifts: closed, names, start, days, now });
  const periodEnd = addDays(start, days);
  const today = shopDate(now);
  const openNames: string[] = [];
  if (today >= start) {
    for (const shift of state.shifts) {
      if (shift.voided || shift.clockOut) continue;
      const inDate = shopDate(new Date(shift.clockIn));
      if (inDate < periodEnd) openNames.push(names.get(shift.employeeId) ?? "Someone");
    }
  }
  const end = addDays(start, days - 1);
  return {
    filename: `party-perfect-hours-${start}-to-${end}.csv`,
    start,
    end,
    days,
    rowCount: file.rowCount,
    employeeCount: file.employeeCount,
    totalMinutes: file.totalMinutes,
    overtimeMinutes: file.overtimeMinutes,
    openNames,
    csv: file.csv,
  };
}
