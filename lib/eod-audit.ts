/**
 * End-of-day audit for Party Perfect Tulsa.
 *
 * Rules-only. No model calls. Change thresholds in EOD_RULES — the End of Day
 * screen repeats the same rules in plain language via describeEodRules().
 *
 * Data it can see today:
 * - POR snapshot: delivery/pickup counts, units out, AR, aging, payments (24h)
 * - POR reservation lines: item, qty, delivery, pickup, status (Q / R / O)
 * - Optional, when the ENTERPRISE agent sends them: contract number,
 *   signature flag, photo flag, closed contracts that still have a balance
 * - Showroom quote queue and vendor bills entered in this app
 *
 * Checked-in jobs leave the reservation feed, so "came back" is the gap
 * between POR's pickup count and lines that are still open.
 */
import type {
  EodAudit,
  EodAuditStatus,
  EodAuditSummary,
  EodFinding,
  EodGeneratedBy,
  EodLine,
  PorClosedContract,
  PorReservation,
} from "./types";

export const EOD_RULES = {
  /** Business date and the evening close. Tulsa. */
  timeZone: "America/Chicago",
  /**
   * Vercel cron is UTC. 02:00 UTC is 8:00 PM CST and 9:00 PM CDT,
   * still the same Tulsa calendar date.
   */
  cronUtc: "0 2 * * *",
  /** At or after this hour (Tulsa), today's open deliveries/pickups become actions. */
  eveningHour: 16,
  /** Snapshot or reservation copy older than this is flagged, but still shown. */
  watchSyncHours: 3,
  /**
   * Older than this, item-level "still out" / "not marked out" lists are
   * unconfirmed. A stale export must not page the whole warehouse.
   */
  trustHours: 18,
  /** Past-due out lines older than this are left out (ancient history). */
  overdueLookbackDays: 120,
  /** 91+ day AR at or above this dollar amount is an action. */
  arOldActionDollars: 0.01,
  /** How many lines of each kind to keep on the saved audit. */
  maxLines: 25,
  /** Saved audits kept (one per Tulsa date). */
  historyDays: 90,
} as const;

export function describeEodRules(): string[] {
  return [
    `The business date is ${EOD_RULES.timeZone}. The automatic save runs at 02:00 UTC, which is 8:00 PM Central Standard Time and 9:00 PM Central Daylight Time — still the same Tulsa evening.`,
    `Before ${EOD_RULES.eveningHour}:00 Tulsa time, jobs still open today are a review item. At ${EOD_RULES.eveningHour}:00 and after, they are something to handle before close.`,
    "Went out: lines whose status starts with O (out / order) and whose delivery date is today. Point of Rental's delivery count is shown next to that when the snapshot has it.",
    "Came back: Point of Rental's pickup count for today, minus lines still open on that pickup date. Closed tickets drop off the feed, so a pickup count with nothing still open is treated as checked in. Spot-check the dock if a truck is still out.",
    "Not marked out: firm reservations (status R) whose delivery date is today, and — when the copy is fresh — reservations whose delivery date already passed while the pickup is still ahead.",
    `Not returned: status O and a pickup date before today, within ${EOD_RULES.overdueLookbackDays} days. If the reservation copy is older than ${EOD_RULES.trustHours} hours, those lines stay visible but are marked unconfirmed.`,
    "Quotes: Point of Rental status Q on today's delivery date, and showroom quotes in this app that are not Sent on the event date. A delivery quote with no address is flagged.",
    `Money (owner screen): payments collected in the last 24 hours versus open accounts receivable. Anything ${EOD_RULES.arOldActionDollars > 1 ? `of $${EOD_RULES.arOldActionDollars} or more` : "still open"} at 91 days or older is flagged. Aging that does not add up to the open balance is flagged. A closed contract with a balance is flagged when the sync sends it.`,
    "Signatures and photos are flagged only when a line actually carries that flag and it is false. The app does not invent a missing signature.",
    "Vendor bills you add under Bookkeeping are flagged when overdue. The original sample bills that ship with the app are ignored.",
    `A Point of Rental copy older than ${EOD_RULES.watchSyncHours} hours is flagged. A line whose pickup date is before its delivery date is flagged.`,
    "To change any of this, edit EOD_RULES at the top of lib/eod-audit.ts and redeploy. Nothing here calls a paid API.",
  ];
}

export interface EodSnapshotView {
  syncedAt: string;
  openContracts: number;
  deliveriesToday: number;
  returnsDueToday: number;
  arOpenBalance: number;
  arCustomerCount: number;
  aging: {
    current: number;
    days30: number;
    days60: number;
    days90: number;
    days120Plus: number;
  };
  paymentsLast24h: { count: number; volume: number };
  unitsOut: number | null;
  categories: { name: string; quantity: number; available: number }[];
}

export interface EodQuoteView {
  id: string;
  status: string;
  customerName: string;
  eventDate: string;
  fulfillment: "pickup" | "delivery";
  deliveryAddress?: string;
  overbooked: boolean;
}

export interface EodBillView {
  vendor: string;
  description: string;
  amount: number;
  status: string;
  dueDate?: string;
  seeded: boolean;
}

export interface EodAuditSource {
  now: Date;
  generatedBy: EodGeneratedBy;
  snapshot: EodSnapshotView | null;
  reservations: PorReservation[];
  reservationsSyncedAt: string | null;
  catalogNames: Readonly<Record<string, string>>;
  quotes: EodQuoteView[];
  bills: EodBillView[];
  closedWithBalance: PorClosedContract[];
}

export function businessDate(
  now: Date,
  timeZone: string = EOD_RULES.timeZone,
): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((part) => part.type === "year")?.value ?? "0000";
  const month = parts.find((part) => part.type === "month")?.value ?? "01";
  const day = parts.find((part) => part.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

export function addCalendarDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + days));
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatBusinessDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const noon = new Date(Date.UTC(year, month - 1, day, 12));
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(noon);
}

export function mergeEodHistory(
  existing: EodAudit[],
  audit: EodAudit,
  limit = EOD_RULES.historyDays,
): EodAudit[] {
  const next = [
    audit,
    ...existing.filter((row) => row.businessDate !== audit.businessDate),
  ];
  next.sort((a, b) => b.businessDate.localeCompare(a.businessDate));
  return next.slice(0, limit);
}

function chicagoHour(now: Date): number {
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone: EOD_RULES.timeZone,
    hour: "numeric",
    hourCycle: "h23",
  }).format(now);
  const value = Number(hour);
  return Number.isFinite(value) ? value : 0;
}

function ageHours(iso: string | null, now: Date): number | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return null;
  return (now.getTime() - time) / 3_600_000;
}

function isTrusted(age: number | null): boolean {
  return age != null && age >= -1 && age <= EOD_RULES.trustHours;
}

function statusLetter(status: string): string {
  return (status || "").trim().toUpperCase().slice(0, 1);
}

function statusLabel(status: string): string {
  const letter = statusLetter(status);
  if (letter === "O") return "Out";
  if (letter === "R") return "Reserved";
  if (letter === "Q") return "Quote";
  if (!letter) return "Unknown";
  return status.trim();
}

function isFirm(line: PorReservation, letter: string): boolean {
  if (typeof line.firm === "boolean") return line.firm;
  return letter === "R" || letter === "O";
}

function contractOf(line: PorReservation): string {
  const value = line.contractNumber as unknown;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "string") return value.trim();
  return "";
}

function isFeeCategory(name: string): boolean {
  const category = (name || "").toUpperCase();
  return category.startsWith("FEE") || category.startsWith("DISCOUNT");
}

function money(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(amount);
}

function pieces(qty: number): string {
  const rounded = Math.round(qty * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return `${text} pc${rounded === 1 ? "" : "s"}`;
}

function formatWhen(iso: string): string {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return iso;
  return new Intl.DateTimeFormat("en-US", {
    timeZone: EOD_RULES.timeZone,
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(new Date(time));
}

function hoursLabel(age: number | null): string {
  if (age == null) return "an unknown time";
  if (age < 1) return "less than an hour ago";
  const hours = Math.round(age);
  return `${hours} hour${hours === 1 ? "" : "s"} ago`;
}

function sumQty(rows: { qty: number }[]): number {
  return rows.reduce((sum, row) => sum + (Number(row.qty) || 0), 0);
}

function byQty(a: EodLine, b: EodLine): number {
  return b.qty - a.qty || a.name.localeCompare(b.name);
}

function cap(rows: EodLine[]): EodLine[] {
  return [...rows].sort(byQty).slice(0, EOD_RULES.maxLines);
}

function itemName(
  itemKey: string,
  names: Readonly<Record<string, string>>,
): string {
  const key = itemKey.trim();
  return names[key] || `Item ${key}`;
}

function severityWord(severity: EodFinding["severity"]): string {
  if (severity === "action") return "HANDLE";
  if (severity === "watch") return "REVIEW";
  if (severity === "ok") return "OK";
  return "NOTE";
}

export function renderEodText(
  audit: Pick<
    EodAudit,
    "businessDate" | "generatedAt" | "generatedBy" | "summary" | "findings"
  >,
): string {
  const savedBy =
    audit.generatedBy === "cron"
      ? "Automatic evening save"
      : audit.generatedBy === "manual"
        ? "Saved by staff"
        : "Live preview, not saved yet";
  const lines = [
    `Party Perfect end-of-day audit — ${formatBusinessDate(audit.businessDate)}`,
    `${savedBy} · ${formatWhen(audit.generatedAt)} Tulsa time`,
    audit.summary.headline,
    "",
  ];
  for (const finding of audit.findings) {
    lines.push(`${severityWord(finding.severity)}: ${finding.title}`);
    lines.push(finding.detail);
    lines.push("");
  }
  lines.push(
    "To change what gets flagged, edit EOD_RULES in lib/eod-audit.ts and redeploy.",
  );
  return lines.join("\n").trim();
}

function headlineFor(actionCount: number, watchCount: number, noData: boolean): string {
  if (noData) return "No live operations data yet";
  if (actionCount > 0) {
    return `${actionCount} thing${actionCount === 1 ? "" : "s"} to handle before close`;
  }
  if (watchCount > 0) {
    return `${watchCount} thing${watchCount === 1 ? "" : "s"} to review`;
  }
  return "Clear — nothing to chase tonight";
}

function statusFor(
  noData: boolean,
  actionCount: number,
  watchCount: number,
): EodAuditStatus {
  if (noData) return "no-data";
  if (actionCount > 0 || watchCount > 0) return "attention";
  return "clear";
}

export function presentEodAudit(audit: EodAudit, includeMoney: boolean): EodAudit {
  const withText = { ...audit, text: renderEodText(audit) };
  if (includeMoney) return withText;

  const hidden = audit.findings.filter((finding) => finding.sensitive);
  const visible = audit.findings.filter((finding) => !finding.sensitive);
  if (hidden.length > 0) {
    const hiddenAction = hidden.some((finding) => finding.severity === "action");
    const hiddenWatch = hidden.some((finding) => finding.severity === "watch");
    visible.push({
      id: "money-hidden",
      severity: hiddenAction ? "action" : hiddenWatch ? "watch" : "info",
      title: hiddenAction
        ? "Owner needs to review money"
        : hiddenWatch
          ? "Owner should review balances"
          : "Money checks are on the owner screen",
      detail: hiddenAction
        ? "A balance check needs an owner. Unlock the owner session to see amounts."
        : "Collected payments, open balances, and vendor bills stay on the owner screen.",
    });
  }

  const actionCount = visible.filter((finding) => finding.severity === "action").length;
  const watchCount = visible.filter((finding) => finding.severity === "watch").length;
  const noData = audit.summary.status === "no-data";
  const summary: EodAuditSummary = {
    ...audit.summary,
    collected24h: null,
    openAr: null,
    arCustomers: null,
    actionCount,
    watchCount,
    status: statusFor(noData, actionCount, watchCount),
    headline: headlineFor(actionCount, watchCount, noData),
  };
  const next: EodAudit = { ...audit, summary, findings: visible, text: "" };
  next.text = renderEodText(next);
  return next;
}

function makeLine(
  line: PorReservation,
  kind: EodLine["kind"],
  names: Readonly<Record<string, string>>,
  delivery: string,
  pickup: string,
): EodLine {
  const contract = contractOf(line);
  return {
    itemKey: (line.itemKey || "").trim(),
    name: itemName(line.itemKey || "", names),
    qty: Number(line.qty) || 0,
    status: (line.status || "").trim(),
    statusLabel: statusLabel(line.status || ""),
    delivery,
    pickup,
    contractNumber: contract || undefined,
    kind,
  };
}

export function buildEodAudit(source: EodAuditSource): EodAudit {
  const now = source.now;
  const day = businessDate(now);
  const evening = chicagoHour(now) >= EOD_RULES.eveningHour;
  const lookback = addCalendarDays(day, -EOD_RULES.overdueLookbackDays);
  const reservationAge = ageHours(source.reservationsSyncedAt, now);
  const snapshotAge = ageHours(source.snapshot?.syncedAt ?? null, now);
  const reservationTrusted = isTrusted(reservationAge);
  const snapshotTrusted = isTrusted(snapshotAge);
  const names = source.catalogNames;

  const out: EodLine[] = [];
  const dueBack: EodLine[] = [];
  const overdue: EodLine[] = [];
  const notOutToday: EodLine[] = [];
  const notOutLate: EodLine[] = [];
  const quotes: EodLine[] = [];
  let badDates = 0;
  let signatureTracked = false;
  let signatureMissing = 0;
  let photosTracked = false;
  let photosMissing = 0;

  for (const line of source.reservations) {
    const letter = statusLetter(line.status || "");
    if (!letter) continue;
    const delivery = (line.delivery || "").slice(0, 10);
    const pickup = (line.pickup || delivery).slice(0, 10);
    const qty = Number(line.qty) || 0;
    if (!delivery || qty <= 0) continue;
    if (pickup && pickup < delivery) badDates += 1;

    const onToday = delivery === day || pickup === day;
    if (typeof line.hasSignature === "boolean") {
      signatureTracked = true;
      if (!line.hasSignature && onToday) signatureMissing += 1;
    }
    if (typeof line.hasPhotos === "boolean") {
      photosTracked = true;
      if (!line.hasPhotos && pickup === day) photosMissing += 1;
    }

    const firm = isFirm(line, letter);
    if (letter === "O" && firm && pickup < day && pickup >= lookback) {
      overdue.push(makeLine(line, "overdue", names, delivery, pickup));
    }
    if (letter === "O" && firm && delivery === day) {
      out.push(makeLine(line, "out", names, delivery, pickup));
    }
    if (firm && pickup === day && letter !== "Q") {
      dueBack.push(makeLine(line, "due-back", names, delivery, pickup));
    }
    if (letter === "R" && firm && delivery === day) {
      notOutToday.push(makeLine(line, "not-out", names, delivery, pickup));
    }
    if (letter === "R" && firm && delivery < day && pickup >= day) {
      notOutLate.push(makeLine(line, "not-out", names, delivery, pickup));
    }
    if (letter === "Q" && delivery === day) {
      quotes.push(makeLine(line, "quote", names, delivery, pickup));
    }
  }

  const findings: EodFinding[] = [];
  const snapshot = source.snapshot;
  const hasReservations = source.reservations.length > 0;
  const hasData = Boolean(snapshot) || hasReservations;

  if (!snapshot && !hasReservations) {
    findings.push({
      id: "data-missing",
      severity: "watch",
      title: "No operations data yet",
      detail:
        "Point of Rental has not synced a snapshot or reservation lines. The evening audit will fill in after the ENTERPRISE agent posts.",
    });
  } else {
    if (!snapshot) {
      findings.push({
        id: "snapshot-missing",
        severity: "watch",
        title: "No Point of Rental snapshot",
        detail:
          "Delivery counts, units out, and balances come from the snapshot. Reservation lines can still list what is open.",
      });
    } else if (!snapshotTrusted) {
      findings.push({
        id: "snapshot-stale",
        severity: "watch",
        title: "Point of Rental snapshot is old",
        detail: `Last snapshot ${formatWhen(snapshot.syncedAt)} (${hoursLabel(snapshotAge)}). Counts and balances may have moved since then.`,
      });
    } else if (
      snapshotAge != null &&
      snapshotAge > EOD_RULES.watchSyncHours
    ) {
      findings.push({
        id: "snapshot-aging",
        severity: "watch",
        title: "Point of Rental snapshot is a few hours old",
        detail: `Last snapshot ${formatWhen(snapshot.syncedAt)} (${hoursLabel(snapshotAge)}).`,
      });
    }

    if (!hasReservations) {
      const quietClose =
        reservationTrusted &&
        Boolean(snapshot) &&
        (snapshot?.returnsDueToday ?? 0) > 0 &&
        (snapshot?.openContracts ?? 0) === 0;
      if (!quietClose) {
        findings.push({
          id: "reservations-empty",
          severity: snapshot && snapshot.openContracts > 0 ? "action" : "watch",
          title: "Reservation feed is empty",
          detail:
            snapshot && snapshot.openContracts > 0
              ? `The snapshot shows ${snapshot.openContracts} open contracts and the reservation feed has no lines.`
              : "No open quote, reservation, or order lines are in the feed.",
        });
      }
    } else if (!reservationTrusted) {
      findings.push({
        id: "reservations-stale",
        severity: "watch",
        title: "Reservation copy is too old to close from",
        detail: `Last reservation sync ${source.reservationsSyncedAt ? formatWhen(source.reservationsSyncedAt) : "is missing"} (${hoursLabel(reservationAge)}). That copy shows ${overdue.length} out-status lines (${pieces(sumQty(overdue))}) with a pickup date already past, and ${notOutLate.length} reservations whose delivery date has passed. Confirm those in Point of Rental before calling customers. They are not listed as tonight's misses.`,
      });
    }

    const scheduleBits = [
      `${out.length} lines marked Out today (${pieces(sumQty(out))}).`,
      `${notOutToday.length} still Reserved with a delivery date of today.`,
      `${dueBack.length} lines still open with a pickup date of today (${pieces(sumQty(dueBack))}).`,
    ];
    if (snapshot) {
      scheduleBits.push(
        `Point of Rental counted ${snapshot.deliveriesToday} deliveries and ${snapshot.returnsDueToday} pickups dated today.`,
      );
      if (snapshot.unitsOut != null) {
        scheduleBits.push(
          `${Math.round(snapshot.unitsOut)} pieces show out on rent in inventory.`,
        );
      }
    }
    findings.push({
      id: "schedule",
      severity: "info",
      title: "Today on the schedule",
      detail: scheduleBits.join(" "),
    });

    if (reservationTrusted && overdue.length > 0) {
      const oldest = [...overdue].sort((a, b) => a.pickup.localeCompare(b.pickup))[0];
      findings.push({
        id: "overdue",
        severity: "action",
        title: "Items still out past their pickup date",
        detail: `${overdue.length} lines, ${pieces(sumQty(overdue))}. Oldest pickup ${oldest?.pickup ?? "unknown"}.`,
      });
    }

    if (reservationTrusted && notOutLate.length > 0) {
      findings.push({
        id: "not-out-late",
        severity: "action",
        title: "Reservations never marked out",
        detail: `${notOutLate.length} firm reservations have a delivery date before today and are still status Reserved.`,
      });
    }

    if (notOutToday.length > 0) {
      findings.push({
        id: "not-out-today",
        severity: evening && reservationTrusted ? "action" : "watch",
        title: "Today's deliveries still marked Reserved",
        detail: evening
          ? `${notOutToday.length} lines are still Reserved on today's delivery date.`
          : `${notOutToday.length} lines are still Reserved. Deliveries may still go out later today. After ${EOD_RULES.eveningHour}:00 this becomes something to handle.`,
      });
    }

    const dueOut = dueBack.filter((line) => statusLetter(line.status) === "O");
    const dueReserved = dueBack.filter((line) => statusLetter(line.status) === "R");
    if (dueOut.length > 0) {
      findings.push({
        id: "due-back-out",
        severity: evening && reservationTrusted ? "action" : "watch",
        title: "Pickups today still marked Out",
        detail: `${dueOut.length} lines (${pieces(sumQty(dueOut))}) are due back today and still Out.${evening ? "" : " The evening save treats these as handle-before-close."}`,
      });
    }
    if (dueReserved.length > 0) {
      findings.push({
        id: "due-back-reserved",
        severity: "watch",
        title: "Pickups today still marked Reserved",
        detail: `${dueReserved.length} lines have today's pickup date and were never marked Out.`,
      });
    }

    if (
      reservationTrusted &&
      snapshot &&
      snapshot.returnsDueToday > 0 &&
      dueBack.length === 0
    ) {
      findings.push({
        id: "pickups-clear",
        severity: "info",
        title: "Pickups dated today look checked in",
        detail: `Point of Rental counted ${snapshot.returnsDueToday} pickups dated today and the open feed has none left. Closed tickets drop off this copy. Spot-check the dock if a truck is still out.`,
      });
    }

    if (
      reservationTrusted &&
      snapshotTrusted &&
      snapshot &&
      snapshot.deliveriesToday > 0 &&
      out.length + notOutToday.length === 0
    ) {
      findings.push({
        id: "delivery-mismatch",
        severity: "watch",
        title: "Delivery count does not match the open feed",
        detail: `Point of Rental counted ${snapshot.deliveriesToday} deliveries dated today and the open feed has no Out or Reserved lines with that delivery date.`,
      });
    }

    if (quotes.length > 0) {
      findings.push({
        id: "quotes-por",
        severity: evening && reservationTrusted ? "action" : "watch",
        title: "Quotes still open on today's delivery date",
        detail: `${quotes.length} Point of Rental lines are still status Quote with a delivery date of today.`,
      });
    }

    if (badDates > 0) {
      findings.push({
        id: "bad-dates",
        severity: "watch",
        title: "Lines with a pickup before the delivery",
        detail: `${badDates} lines have a pickup date earlier than the delivery date.`,
      });
    }

    if (signatureTracked && signatureMissing > 0) {
      findings.push({
        id: "missing-signature",
        severity: "watch",
        title: "Today's jobs missing a signature",
        detail: `${signatureMissing} lines on today's delivery or pickup are flagged with no signature.`,
      });
    }
    if (photosTracked && photosMissing > 0) {
      findings.push({
        id: "missing-photos",
        severity: "watch",
        title: "Today's pickups missing photos",
        detail: `${photosMissing} lines due back today are flagged with no photos.`,
      });
    }
  }

  if (snapshot) {
    const oldAr = snapshot.aging.days90 + snapshot.aging.days120Plus;
    const midAr = snapshot.aging.days60;
    if (oldAr >= EOD_RULES.arOldActionDollars) {
      findings.push({
        id: "ar-old",
        severity: "action",
        title: "Balances 91 days or older",
        detail: `${money(oldAr)} is 91+ days past AgeDate (${money(snapshot.aging.days90)} in 91–120, ${money(snapshot.aging.days120Plus)} in 120+). Open AR is ${money(snapshot.arOpenBalance)} across ${snapshot.arCustomerCount} customers. Collected in the last 24 hours: ${money(snapshot.paymentsLast24h.volume)} (${snapshot.paymentsLast24h.count} payments).`,
        sensitive: true,
      });
    } else if (midAr > 0) {
      findings.push({
        id: "ar-aging-mid",
        severity: "watch",
        title: "Balances in the 61–90 day bucket",
        detail: `${money(midAr)} is 61–90 days past AgeDate. Open AR is ${money(snapshot.arOpenBalance)}. Collected in the last 24 hours: ${money(snapshot.paymentsLast24h.volume)}.`,
        sensitive: true,
      });
    } else {
      findings.push({
        id: "ar-current",
        severity: "info",
        title: "Money collected and still owed",
        detail: `Collected in the last 24 hours: ${money(snapshot.paymentsLast24h.volume)} (${snapshot.paymentsLast24h.count} payments). This is a rolling 24 hours from PaymentFile, not a midnight-to-midnight drawer. Open AR: ${money(snapshot.arOpenBalance)} across ${snapshot.arCustomerCount} customers.`,
        sensitive: true,
      });
    }

    if (snapshot.arOpenBalance > 0 && snapshot.arCustomerCount <= 0) {
      findings.push({
        id: "ar-customers",
        severity: "watch",
        title: "Open balance with no customer count",
        detail: `Open AR is ${money(snapshot.arOpenBalance)} and the customer count is ${snapshot.arCustomerCount}.`,
        sensitive: true,
      });
    }

    const pay = snapshot.paymentsLast24h;
    if ((pay.count > 0 && pay.volume === 0) || (pay.count === 0 && pay.volume > 0)) {
      findings.push({
        id: "payments-mismatch",
        severity: "watch",
        title: "Payment count and payment total disagree",
        detail: `${pay.count} payments total ${money(pay.volume)} in the last 24 hours.`,
        sensitive: true,
      });
    }

    const agingSum =
      snapshot.aging.current +
      snapshot.aging.days30 +
      snapshot.aging.days60 +
      snapshot.aging.days90 +
      snapshot.aging.days120Plus;
    if (Math.abs(agingSum - snapshot.arOpenBalance) > 1) {
      findings.push({
        id: "aging-sum",
        severity: "watch",
        title: "Aging buckets do not add up to open AR",
        detail: `Buckets total ${money(agingSum)}. Open AR is ${money(snapshot.arOpenBalance)}.`,
        sensitive: true,
      });
    }

    const brokenCategories = snapshot.categories.filter(
      (category) =>
        !isFeeCategory(category.name) &&
        category.available > category.quantity + 0.5,
    );
    if (brokenCategories.length > 0) {
      findings.push({
        id: "inventory-qty",
        severity: "action",
        title: "Inventory shows more available than owned",
        detail: brokenCategories
          .slice(0, 6)
          .map(
            (category) =>
              `${category.name}: ${category.available} available of ${category.quantity}`,
          )
          .join(". "),
      });
    }
  }

  const closed = source.closedWithBalance.filter(
    (row) => row.contractNumber.trim() && row.balance > 0,
  );
  if (closed.length > 0) {
    const sample = closed
      .slice(0, 8)
      .map((row) => {
        const who = row.customerName ? `${row.customerName} ` : "";
        return `${who}#${row.contractNumber} ${money(row.balance)} (${row.status || "closed"})`;
      })
      .join("; ");
    findings.push({
      id: "closed-balance",
      severity: "action",
      title: "Closed contracts with a balance still open",
      detail: `${closed.length} contract${closed.length === 1 ? "" : "s"}. ${sample}`,
      sensitive: true,
    });
  }

  const showroomOpen = source.quotes.filter(
    (quote) => quote.eventDate === day && quote.status !== "sent",
  );
  if (showroomOpen.length > 0) {
    const namesList = showroomOpen
      .slice(0, 6)
      .map((quote) => quote.customerName || "Unnamed")
      .join(", ");
    findings.push({
      id: "showroom-quote",
      severity: evening ? "action" : "watch",
      title: "Showroom quotes not sent for today's event",
      detail: `${showroomOpen.length} in the Command Center queue (${namesList}).`,
    });
  }
  const missingAddress = source.quotes.filter(
    (quote) =>
      quote.eventDate === day &&
      quote.fulfillment === "delivery" &&
      !quote.deliveryAddress?.trim(),
  );
  if (missingAddress.length > 0) {
    findings.push({
      id: "showroom-address",
      severity: "watch",
      title: "Today's delivery quotes have no address",
      detail: `${missingAddress.length} showroom quote${missingAddress.length === 1 ? "" : "s"} set to delivery with a blank address.`,
    });
  }
  const overbooked = source.quotes.filter(
    (quote) =>
      quote.overbooked &&
      quote.eventDate >= day &&
      quote.eventDate <= addCalendarDays(day, 2),
  );
  if (overbooked.length > 0) {
    findings.push({
      id: "showroom-overbook",
      severity: "watch",
      title: "Overbooked quotes in the next two days",
      detail: `${overbooked.length} showroom quote${overbooked.length === 1 ? "" : "s"} were forced through with an overbook note.`,
    });
  }

  const realBills = source.bills.filter((bill) => {
    if (bill.seeded) return false;
    if (bill.status === "paid") return false;
    if (bill.status === "overdue") return true;
    return Boolean(bill.dueDate && bill.dueDate < day);
  });
  if (realBills.length > 0) {
    const sample = realBills
      .slice(0, 6)
      .map((bill) => `${bill.vendor} ${money(bill.amount)}`)
      .join("; ");
    findings.push({
      id: "vendor-bills",
      severity: "action",
      title: "Vendor bills past due",
      detail: sample,
      sensitive: true,
    });
  }

  const actionCount = findings.filter((finding) => finding.severity === "action").length;
  const watchCount = findings.filter((finding) => finding.severity === "watch").length;
  const noData = !hasData;
  if (hasData && actionCount === 0 && watchCount === 0) {
    findings.push({
      id: "all-clear",
      severity: "ok",
      title: "Nothing to chase tonight",
      detail: "Out, back, overdue, quotes, and balances did not trip a rule.",
    });
  }

  const summary: EodAuditSummary = {
    status: statusFor(noData, actionCount, watchCount),
    headline: headlineFor(actionCount, watchCount, noData),
    actionCount,
    watchCount,
    deliveriesScheduled: snapshot ? snapshot.deliveriesToday : null,
    pickupsScheduled: snapshot ? snapshot.returnsDueToday : null,
    outLines: out.length,
    outQty: sumQty(out),
    reservedNotOutToday: notOutToday.length,
    reservedLate: notOutLate.length,
    dueBackOpenLines: dueBack.length,
    dueBackOpenQty: sumQty(dueBack),
    overdueLines: overdue.length,
    overdueQty: sumQty(overdue),
    quoteLines: quotes.length,
    openContracts: snapshot ? snapshot.openContracts : null,
    unitsOut: snapshot?.unitsOut ?? null,
    collected24h: snapshot ? snapshot.paymentsLast24h.volume : null,
    openAr: snapshot ? snapshot.arOpenBalance : null,
    arCustomers: snapshot ? snapshot.arCustomerCount : null,
    reservationTrusted,
    snapshotTrusted,
  };

  const listedLate = reservationTrusted ? cap(notOutLate) : [];
  const lines = [
    ...cap(out),
    ...cap(dueBack),
    ...(reservationTrusted ? cap(overdue) : []),
    ...cap(notOutToday),
    ...listedLate,
    ...cap(quotes),
  ];

  const audit: EodAudit = {
    id:
      source.generatedBy === "preview"
        ? `preview-${day}`
        : `eod-${day}`,
    businessDate: day,
    generatedAt: now.toISOString(),
    generatedBy: source.generatedBy,
    reservationSyncedAt: source.reservationsSyncedAt,
    porSyncedAt: snapshot?.syncedAt ?? null,
    summary,
    findings,
    lines,
    text: "",
  };
  audit.text = renderEodText(audit);
  return audit;
}
