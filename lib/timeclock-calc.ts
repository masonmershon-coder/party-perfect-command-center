/**
 * Tulsa shop time, paid hours, and weekly overtime.
 * Pure functions — safe to import from the phone UI and the server.
 *
 * A shift that crosses midnight is split at Tulsa midnight so each
 * calendar day (and each Monday–Sunday week) gets its own hours.
 * Breaks are unpaid. Overtime is minutes past 40 hours in the
 * Monday–Sunday week, applied to the later hours in that week.
 */

import { SHOP_TZ, WEEKLY_OT_MINUTES } from "./timeclock-types";

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface ZonedParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday */
  weekday: number;
}

export function zonedParts(date: Date, timeZone = SHOP_TZ): ZonedParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    weekday: "short",
    hourCycle: "h23",
  });
  const map: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  let hour = Number(map.hour);
  const day = Number(map.day);
  const month = Number(map.month);
  const year = Number(map.year);
  if (hour === 24) hour = 0;
  return {
    year,
    month,
    day,
    hour,
    minute: Number(map.minute),
    second: Number(map.second),
    weekday: WEEKDAY_INDEX[map.weekday] ?? 0,
  };
}

export function formatYmd(parts: { year: number; month: number; day: number }) {
  return `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
}

export function shopDate(date: Date): string {
  return formatYmd(zonedParts(date));
}

export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  return utc.toISOString().slice(0, 10);
}

export function isYmd(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return (
    utc.getUTCFullYear() === y &&
    utc.getUTCMonth() === m - 1 &&
    utc.getUTCDate() === d
  );
}

/**
 * Shop-local wall time as a real instant.
 * Returns null for impossible times (the 2:30 AM that daylight saving skips).
 */
export function shopDateTimeToUtc(ymd: string, hm: string): Date | null {
  const dateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  const timeMatch = /^(\d{2}):(\d{2})$/.exec(hm);
  if (!dateMatch || !timeMatch || !isYmd(ymd)) return null;
  const y = Number(dateMatch[1]);
  const m = Number(dateMatch[2]);
  const d = Number(dateMatch[3]);
  const hh = Number(timeMatch[1]);
  const mm = Number(timeMatch[2]);
  if (hh > 23 || mm > 59) return null;

  const wanted = Date.UTC(y, m - 1, d, hh, mm, 0);
  let utc = wanted;
  for (let i = 0; i < 4; i++) {
    const parts = zonedParts(new Date(utc));
    const got = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    const diff = wanted - got;
    if (diff === 0) {
      const check = zonedParts(new Date(utc));
      if (
        check.year === y &&
        check.month === m &&
        check.day === d &&
        check.hour === hh &&
        check.minute === mm
      ) {
        return new Date(utc);
      }
      return null;
    }
    utc += diff;
  }
  return null;
}

/** Monday of the Tulsa week that contains this instant, as YYYY-MM-DD. */
export function weekStartMonday(date: Date): string {
  const parts = zonedParts(date);
  const delta = parts.weekday === 0 ? 6 : parts.weekday - 1;
  return addDays(formatYmd(parts), -delta);
}

/** Monday of the Tulsa week that contains this shop calendar date. */
export function weekStartOfDate(ymd: string): string {
  const noon = shopDateTimeToUtc(ymd, "12:00");
  if (!noon) return ymd;
  return weekStartMonday(noon);
}

export function weekEndSunday(weekStart: string): string {
  return addDays(weekStart, 6);
}

export function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatShopHm(iso: string): string {
  const parts = zonedParts(new Date(iso));
  return `${pad(parts.hour)}:${pad(parts.minute)}`;
}

export function formatShopTime(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: SHOP_TZ,
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(iso));
}

export function formatShopDate(ymd: string): string {
  const noon = shopDateTimeToUtc(ymd, "12:00");
  if (!noon) return ymd;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: SHOP_TZ,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(noon);
}

export function formatDuration(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  const hours = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return `${hours}h ${pad(rem)}m`;
}

export function formatDecimalHours(minutes: number): string {
  return (Math.round(minutes) / 60).toFixed(2);
}

export interface SliceShift {
  id: string;
  employeeId: string;
  clockIn: string;
  clockOut?: string;
  breaks: { start: string; end?: string }[];
  voided?: boolean;
}

export interface WorkSlice {
  id: string;
  shiftId: string;
  employeeId: string;
  date: string;
  startMs: number;
  endMs: number;
  minutes: number;
  breaksLabel: string;
  /** True when this slice ends exactly at Tulsa midnight and the shift continues. */
  endsAtMidnight: boolean;
}

const MAX_SHIFT_MS = 21 * 24 * 60 * 60 * 1000;

export function slicesForShift(shift: SliceShift, now: Date): WorkSlice[] {
  if (shift.voided) return [];
  const startMs = Date.parse(shift.clockIn);
  if (!Number.isFinite(startMs)) return [];
  const rawEnd = shift.clockOut ? Date.parse(shift.clockOut) : now.getTime();
  if (!Number.isFinite(rawEnd) || rawEnd <= startMs) return [];
  const endMs = Math.min(rawEnd, startMs + MAX_SHIFT_MS);

  const breaks: [number, number][] = [];
  for (const entry of shift.breaks) {
    const start = Date.parse(entry.start);
    const end = entry.end ? Date.parse(entry.end) : endMs;
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    breaks.push([start, end]);
  }

  const out: WorkSlice[] = [];
  let cursor = startMs;
  for (let guard = 0; cursor < endMs && guard < 30; guard++) {
    const date = shopDate(new Date(cursor));
    const nextMidnight = shopDateTimeToUtc(addDays(date, 1), "00:00");
    if (!nextMidnight) break;
    const sliceEnd = Math.min(endMs, nextMidnight.getTime());
    if (sliceEnd <= cursor) break;

    let breakMs = 0;
    const labels: string[] = [];
    for (const [b0, b1] of breaks) {
      const overlapStart = Math.max(b0, cursor);
      const overlapEnd = Math.min(b1, sliceEnd);
      if (overlapEnd <= overlapStart) continue;
      breakMs += overlapEnd - overlapStart;
      labels.push(
        `${formatShopHm(new Date(overlapStart).toISOString())}-${formatShopHm(new Date(overlapEnd).toISOString())}`,
      );
    }

    const minutes = Math.max(0, Math.round((sliceEnd - cursor - breakMs) / 60000));
    if (minutes > 0) {
      out.push({
        id: `${shift.id}:${date}`,
        shiftId: shift.id,
        employeeId: shift.employeeId,
        date,
        startMs: cursor,
        endMs: sliceEnd,
        minutes,
        breaksLabel: labels.join("; "),
        endsAtMidnight: sliceEnd === nextMidnight.getTime() && sliceEnd < rawEnd,
      });
    }
    cursor = sliceEnd;
  }
  return out;
}

export function allocateSliceOvertime(slices: WorkSlice[]): Map<string, number> {
  const groups = new Map<string, WorkSlice[]>();
  for (const slice of slices) {
    const key = `${slice.employeeId}|${weekStartOfDate(slice.date)}`;
    const list = groups.get(key);
    if (list) list.push(slice);
    else groups.set(key, [slice]);
  }

  const overtime = new Map<string, number>();
  for (const list of groups.values()) {
    list.sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));
    let running = 0;
    for (const slice of list) {
      const room = Math.max(0, WEEKLY_OT_MINUTES - running);
      overtime.set(slice.id, Math.max(0, slice.minutes - room));
      running += slice.minutes;
    }
  }
  return overtime;
}

export function sumMinutes(slices: WorkSlice[]): number {
  return slices.reduce((total, slice) => total + slice.minutes, 0);
}

export function sumOvertime(slices: WorkSlice[], overtime: Map<string, number>): number {
  return slices.reduce((total, slice) => total + (overtime.get(slice.id) ?? 0), 0);
}

export const CSV_HEADERS = [
  "employee",
  "date",
  "in",
  "out",
  "breaks",
  "total",
  "overtime",
] as const;

function csvCell(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

export function sliceOutLabel(slice: WorkSlice): string {
  if (slice.endsAtMidnight) return "24:00";
  return formatShopHm(new Date(slice.endMs).toISOString());
}

export function rangesOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export interface PayrollCsv {
  csv: string;
  rowCount: number;
  employeeCount: number;
  totalMinutes: number;
  overtimeMinutes: number;
}

/**
 * Closed-shift slices whose shop date falls in [start, start+days).
 * Overtime uses the full Monday–Sunday week, including days outside
 * the file, so a mid-week export still flags hours past 40.
 */
export function buildPayrollCsv(input: {
  closedShifts: SliceShift[];
  names: Map<string, string>;
  start: string;
  days: number;
  now: Date;
}): PayrollCsv {
  const end = addDays(input.start, input.days);
  const slices = input.closedShifts.flatMap((shift) =>
    slicesForShift(shift, input.now),
  );
  const overtime = allocateSliceOvertime(slices);
  const rows = slices
    .filter((slice) => slice.date >= input.start && slice.date < end)
    .sort((a, b) => {
      const nameA = input.names.get(a.employeeId) ?? a.employeeId;
      const nameB = input.names.get(b.employeeId) ?? b.employeeId;
      return (
        nameA.localeCompare(nameB) ||
        a.date.localeCompare(b.date) ||
        a.startMs - b.startMs
      );
    });

  const lines = [CSV_HEADERS.join(",")];
  let totalMinutes = 0;
  let overtimeMinutes = 0;
  const employees = new Set<string>();
  for (const slice of rows) {
    const ot = overtime.get(slice.id) ?? 0;
    totalMinutes += slice.minutes;
    overtimeMinutes += ot;
    employees.add(slice.employeeId);
    const cells = [
      input.names.get(slice.employeeId) ?? "Unknown",
      slice.date,
      formatShopHm(new Date(slice.startMs).toISOString()),
      sliceOutLabel(slice),
      slice.breaksLabel,
      formatDecimalHours(slice.minutes),
      formatDecimalHours(ot),
    ];
    lines.push(cells.map(csvCell).join(","));
  }

  return {
    csv: `${lines.join("\r\n")}\r\n`,
    rowCount: rows.length,
    employeeCount: employees.size,
    totalMinutes,
    overtimeMinutes,
  };
}
