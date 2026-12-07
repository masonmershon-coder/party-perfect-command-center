/**
 * Time clock records. Stored in the existing durable JSON store
 * (Redis when linked, otherwise local data/). No wages — payroll
 * gets a generic hours file.
 */

export const SHOP_TZ = "America/Chicago";

/** Hours after this in a Monday–Sunday Tulsa week are overtime. */
export const WEEKLY_OT_MINUTES = 40 * 60;

export const CREWS = [
  { id: "delivery", label: "Delivery" },
  { id: "tents", label: "Tents" },
  { id: "deco", label: "Deco" },
  { id: "dish", label: "Dish" },
  { id: "linen", label: "Linen" },
  { id: "pickup", label: "Customer pickup" },
  { id: "showroom", label: "Showroom" },
  { id: "office", label: "Office" },
] as const;

export type CrewId = (typeof CREWS)[number]["id"];

export function isCrewId(value: unknown): value is CrewId {
  return CREWS.some((crew) => crew.id === value);
}

export function crewLabel(id: string): string {
  return CREWS.find((crew) => crew.id === id)?.label ?? id;
}

export interface TimeEmployee {
  id: string;
  name: string;
  crew: CrewId;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface TimeBreak {
  id: string;
  start: string;
  end?: string;
}

export type TimeAuditAction =
  | "clock-in"
  | "clock-out"
  | "break-start"
  | "break-end"
  | "create"
  | "correct"
  | "void";

export interface TimeAudit {
  at: string;
  action: TimeAuditAction;
  byName: string;
  byRole: "employee" | "owner";
  note?: string;
  before?: {
    clockIn: string;
    clockOut?: string;
    breaks: { start: string; end?: string }[];
    crew: CrewId;
    jobNote?: string;
    voided?: boolean;
  };
}

export interface TimeShift {
  id: string;
  employeeId: string;
  crew: CrewId;
  /** Free-text event. The app has no crew-to-job assignment. */
  jobNote?: string;
  jobQuoteId?: string;
  clockIn: string;
  clockOut?: string;
  breaks: TimeBreak[];
  voided?: boolean;
  audit: TimeAudit[];
  createdAt: string;
  updatedAt: string;
}

export interface TimeClockState {
  version: 1;
  employees: TimeEmployee[];
  shifts: TimeShift[];
}

export interface JobChip {
  id: string;
  label: string;
  date: string;
}

export interface OnClockRow {
  shiftId: string;
  employeeId: string;
  employeeName: string;
  crew: CrewId;
  jobNote?: string;
  clockIn: string;
  breaks: { start: string; end?: string }[];
  onBreak: boolean;
  minutes: number;
  longShift: boolean;
}

export interface DayRow {
  employeeId: string;
  employeeName: string;
  crew: CrewId;
  minutes: number;
  overtimeMinutes: number;
  onTheClock: boolean;
  shifts: TimeShift[];
}

export interface WeekRow {
  employeeId: string;
  employeeName: string;
  crew: CrewId;
  minutes: number;
  overtimeMinutes: number;
  flagged: boolean;
  active: boolean;
}

export interface QuietPerson {
  id: string;
  name: string;
  crew: CrewId;
}

export interface TimeClockSnapshot {
  role: "employee" | "owner";
  serverNow: string;
  today: string;
  weekStart: string;
  weekEnd: string;
  crews: { id: CrewId; label: string }[];
  employees: TimeEmployee[];
  jobs: JobChip[];
  mine: null | {
    employeeId: string;
    openShift: TimeShift | null;
    todayShifts: TimeShift[];
    todayMinutes: number;
    weekMinutes: number;
    weekOvertimeMinutes: number;
  };
  admin: null | {
    onTheClock: OnClockRow[];
    daily: DayRow[];
    weekly: WeekRow[];
    offToday: QuietPerson[];
    day: string;
    weekStart: string;
  };
}

export interface HoursExportPreview {
  filename: string;
  start: string;
  end: string;
  days: number;
  rowCount: number;
  employeeCount: number;
  totalMinutes: number;
  overtimeMinutes: number;
  /** Still clocked in, so their open hours are not in the file. */
  openNames: string[];
  csv?: string;
}
