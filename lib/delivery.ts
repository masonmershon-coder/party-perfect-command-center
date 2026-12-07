import { BRAND } from "./brand";
import type { PorReservation, SavedQuote } from "./types";

/** Company trucks the office can assign. Personal vehicles stay off this list. */
export const DELIVERY_TRUCKS: { id: string; label: string }[] = [
  { id: "isuzu-1", label: "Isuzu 1" },
  { id: "isuzu-2", label: "Isuzu 2" },
  { id: "isuzu-3", label: "Isuzu 3" },
  { id: "isuzu-4", label: "Isuzu 4" },
  { id: "isuzu-5", label: "Isuzu 5" },
  { id: "isuzu-6", label: "Isuzu 6" },
  { id: "gmc-2005", label: "2005 GMC Box" },
  { id: "gmc-2017", label: "2017 GMC Box" },
  { id: "chevy-2021", label: "2021 Chevy Box" },
  { id: "ram-2020", label: "2020 Ram 3500" },
  { id: "ram-2022", label: "2022 Ram 3500" },
  { id: "promaster", label: "Promaster City" },
  { id: "trailer-20", label: "20 ft trailer" },
  { id: "trailer-30", label: "30 ft trailer" },
];

/** Drivers, ride-alongs, tent crew, and the dock. Office can still type a name. */
export const DELIVERY_CREW = [
  "Jorge A",
  "Vince",
  "Zach M",
  "Justin",
  "Jacob M",
  "Gustavo",
  "Tony M",
  "Javi",
  "Jorge D",
  "Hays N",
  "Andy D",
  "Mason M",
  "Geno H",
  "Jesus L",
  "Gabriel",
  "Lalo",
  "Herman",
] as const;

export const SHOP_ADDRESS = `${BRAND.address} 74145`;

export type StopKind = "delivery" | "pickup" | "will_call";

export type StopStatus =
  | "scheduled"
  | "loaded"
  | "en_route"
  | "arrived"
  | "delivered"
  | "picked_up"
  | "issue";

export type PhotoCaption = "site" | "setup" | "damage";

export type StopSource = "quote" | "manual" | "por";

export interface DeliveryItem {
  name: string;
  qty: number;
}

export interface DeliveryPhotoRef {
  id: string;
  caption: PhotoCaption;
  createdAt: string;
}

export interface DeliveryIssue {
  id: string;
  itemName: string;
  kind: "missing" | "damaged";
  qty: number;
  note: string;
  createdAt: string;
  by: string;
}

export interface DeliverySignature {
  name: string;
  dataUrl: string;
  signedAt: string;
}

export interface DeliveryStop {
  id: string;
  date: string;
  kind: StopKind;
  sortOrder: number;
  truckId: string | null;
  crew: string[];
  customerName: string;
  phone: string;
  address: string;
  windowLabel: string;
  notes: string;
  driverNote: string;
  items: DeliveryItem[];
  status: StopStatus;
  statusAt: string;
  statusBy: string;
  source: StopSource;
  sourceId?: string;
  photos: DeliveryPhotoRef[];
  signature?: DeliverySignature;
  issues: DeliveryIssue[];
  hidden?: boolean;
  hiddenBy?: "sync" | "staff";
  updatedAt: string;
  createdAt: string;
}

export interface DeliveryBoard {
  stops: DeliveryStop[];
  updatedAt: string;
}

export interface DeliveryCandidate {
  quoteId: string;
  customerName: string;
  phone: string;
  address: string;
  fulfillment: "pickup" | "delivery";
  quoteStatus: string;
  itemCount: number;
  windowLabel: string;
  onBoard: boolean;
}

export interface DeliveryDayPayload {
  date: string;
  updatedAt: string;
  stops: DeliveryStop[];
  candidates: DeliveryCandidate[];
  por: {
    syncedAt: string | null;
    firmOutLines: number;
    firmOutQty: number;
    firmBackLines: number;
    firmBackQty: number;
    softOutLines: number;
  };
  trucks: { id: string; label: string }[];
  crew: string[];
  shopAddress: string;
}

export interface PorDeliveryJobInput {
  contract?: string;
  customerName?: string;
  phone?: string;
  address?: string;
  notes?: string;
  deliveryDate?: string;
  pickupDate?: string;
  porStatus?: string;
  items?: { name?: string; qty?: number; itemKey?: string }[];
}

export interface PorDeliveryPush {
  syncedAt?: string;
  source?: string;
  windowStart?: string;
  windowEnd?: string;
  jobs: PorDeliveryJobInput[];
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SIG_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const FEE_RE =
  /^(fee\b|discount\b)|damage waiver|sales tax|delivery fee|convenience fee|\btax\b/i;

export const STOP_STATUS_LABEL: Record<StopStatus, string> = {
  scheduled: "Scheduled",
  loaded: "Loaded",
  en_route: "En route",
  arrived: "Arrived",
  delivered: "Set up / delivered",
  picked_up: "Picked up",
  issue: "Issue",
};

export const KIND_LABEL: Record<StopKind, string> = {
  delivery: "Delivery",
  pickup: "Pickup",
  will_call: "Will-call",
};

export function emptyBoard(): DeliveryBoard {
  return { stops: [], updatedAt: new Date(0).toISOString() };
}

export function tulsaToday(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function addIsoDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

export function isIsoDate(value: string): boolean {
  return DATE_RE.test(value);
}

export function truckLabel(id: string | null | undefined): string {
  if (!id) return "Unassigned";
  return DELIVERY_TRUCKS.find((t) => t.id === id)?.label ?? id;
}

export function formatQty(n: number): string {
  if (!Number.isFinite(n)) return "";
  if (Math.abs(n - Math.round(n)) < 0.001) return String(Math.round(n));
  return String(Math.round(n * 100) / 100);
}

export function mapLinks(address: string): { google: string; apple: string } {
  const q = encodeURIComponent(address.trim());
  return {
    google: `https://www.google.com/maps/search/?api=1&query=${q}`,
    apple: `https://maps.apple.com/?q=${q}`,
  };
}

export function telHref(phone: string): string | null {
  const digits = phone.replace(/[^\d+]/g, "");
  if (digits.replace(/\D/g, "").length < 7) return null;
  return `tel:${digits}`;
}

/** Buttons a driver should see, in the order they usually happen. */
export function statusPath(kind: StopKind): StopStatus[] {
  if (kind === "pickup") {
    return ["loaded", "en_route", "arrived", "picked_up", "issue"];
  }
  if (kind === "will_call") return ["arrived", "picked_up", "issue"];
  return ["loaded", "en_route", "arrived", "delivered", "issue"];
}

export function isDriverFacingItem(name: string): boolean {
  const n = name.trim();
  if (!n) return false;
  return !FEE_RE.test(n);
}

export function parseItemLines(text: string): DeliveryItem[] {
  const items: DeliveryItem[] = [];
  for (const raw of text.split(/\n+/)) {
    const line = raw.trim();
    if (!line) continue;
    const match = line.match(/^(\d+(?:\.\d+)?)\s*(?:x|×)?\s+(.+)$/i);
    if (match) {
      items.push({
        qty: Number(match[1]),
        name: match[2].trim().slice(0, 160),
      });
    } else {
      items.push({ qty: 1, name: line.slice(0, 160) });
    }
    if (items.length >= 80) break;
  }
  return items.filter((item) => item.name && item.qty > 0);
}

export function porActivityOnDate(
  reservations: PorReservation[],
  date: string,
): DeliveryDayPayload["por"] {
  let firmOutLines = 0;
  let firmOutQty = 0;
  let firmBackLines = 0;
  let firmBackQty = 0;
  let softOutLines = 0;
  for (const row of reservations) {
    const qty = Number(row.qty) || 0;
    if (row.delivery === date) {
      if (row.firm) {
        firmOutLines += 1;
        firmOutQty += qty;
      } else {
        softOutLines += 1;
      }
    }
    if (row.pickup === date && row.firm) {
      firmBackLines += 1;
      firmBackQty += qty;
    }
  }
  return {
    syncedAt: null,
    firmOutLines,
    firmOutQty: Math.round(firmOutQty * 100) / 100,
    firmBackLines,
    firmBackQty: Math.round(firmBackQty * 100) / 100,
    softOutLines,
  };
}

export function newStopId(): string {
  return `stop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function newIssueId(): string {
  return `iss_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function hashCode(value: string): string {
  let h = 0;
  for (let i = 0; i < value.length; i += 1) {
    h = (h * 31 + value.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36);
}

export function porStopId(contract: string, kind: "delivery" | "pickup"): string {
  const safe = contract.replace(/[^A-Za-z0-9_-]+/g, "").slice(0, 40);
  return `por:${safe || `c${hashCode(contract)}`}:${kind}`;
}

export function quoteStopId(quoteId: string, kind: StopKind): string {
  return `quote:${quoteId}:${kind}`;
}

function clip(value: unknown, max: number): string {
  return String(value ?? "").trim().slice(0, max);
}

function cleanCrew(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const entry of value) {
    const name = clip(entry, 40);
    if (!name) continue;
    if (out.some((existing) => existing.toLowerCase() === name.toLowerCase())) {
      continue;
    }
    out.push(name);
    if (out.length >= 8) break;
  }
  return out;
}

function cleanItems(value: unknown): DeliveryItem[] {
  if (!Array.isArray(value)) return [];
  const items: DeliveryItem[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as { name?: unknown; qty?: unknown };
    const name = clip(row.name, 160);
    const qty = Number(row.qty);
    if (!isDriverFacingItem(name) || !Number.isFinite(qty) || qty <= 0) continue;
    items.push({ name, qty: Math.round(qty * 100) / 100 });
    if (items.length >= 80) break;
  }
  return items;
}

function knownTruck(id: string | null): boolean {
  return id == null || DELIVERY_TRUCKS.some((truck) => truck.id === id);
}

export function itemsFromQuote(quote: SavedQuote): DeliveryItem[] {
  const lines = [
    ...(quote.quote?.productLines ?? []),
    ...(quote.quote?.serviceLines ?? []),
  ];
  return cleanItems(
    lines.map((line) => ({
      name: line.description || line.porItemName || "",
      qty: line.qty,
    })),
  );
}

export function addressForQuote(quote: SavedQuote, kind: StopKind): string {
  if (kind === "will_call") return SHOP_ADDRESS;
  return clip(
    quote.customer.deliveryAddress || quote.customer.customerAddress || "",
    300,
  );
}

export function notesForQuote(quote: SavedQuote): string {
  const customer = quote.customer;
  const bits = [
    customer.venue,
    customer.locationType,
    customer.guestCount ? `${customer.guestCount} guests` : "",
    customer.themeColors ? `Colors: ${customer.themeColors}` : "",
    customer.notes,
  ];
  return bits
    .map((bit) => clip(bit, 400))
    .filter(Boolean)
    .join(" · ")
    .slice(0, 2000);
}

export function kindForQuote(quote: SavedQuote): StopKind {
  return quote.customer.fulfillment === "delivery" ? "delivery" : "will_call";
}

function makeStop(
  partial: Pick<DeliveryStop, "id" | "date" | "kind" | "customerName" | "source"> &
    Partial<DeliveryStop>,
  now: string,
): DeliveryStop {
  return {
    sortOrder: partial.sortOrder ?? 0,
    truckId: partial.truckId ?? null,
    crew: partial.crew ?? [],
    phone: partial.phone ?? "",
    address: partial.address ?? "",
    windowLabel: partial.windowLabel ?? "",
    notes: partial.notes ?? "",
    driverNote: partial.driverNote ?? "",
    items: partial.items ?? [],
    status: partial.status ?? "scheduled",
    statusAt: partial.statusAt ?? now,
    statusBy: partial.statusBy ?? "",
    sourceId: partial.sourceId,
    photos: partial.photos ?? [],
    signature: partial.signature,
    issues: partial.issues ?? [],
    hidden: partial.hidden,
    hiddenBy: partial.hiddenBy,
    createdAt: partial.createdAt ?? now,
    updatedAt: now,
    id: partial.id,
    date: partial.date,
    kind: partial.kind,
    customerName: partial.customerName,
    source: partial.source,
  };
}

function cloneBoard(board: DeliveryBoard): DeliveryBoard {
  return {
    updatedAt: board.updatedAt,
    stops: (board.stops || []).map((stop) => ({
      ...stop,
      crew: [...(stop.crew || [])],
      items: (stop.items || []).map((item) => ({ ...item })),
      photos: (stop.photos || []).map((photo) => ({ ...photo })),
      issues: (stop.issues || []).map((issue) => ({ ...issue })),
      signature: stop.signature ? { ...stop.signature } : undefined,
    })),
  };
}

function nextSort(stops: DeliveryStop[], date: string, truckId: string | null): number {
  let max = -1;
  for (const stop of stops) {
    if (stop.hidden || stop.date !== date) continue;
    if ((stop.truckId ?? null) !== truckId) continue;
    if (stop.sortOrder > max) max = stop.sortOrder;
  }
  return max + 1;
}

export function stopFromQuote(quote: SavedQuote, now: string): DeliveryStop | null {
  const date = clip(quote.customer.eventDate, 10);
  if (!isIsoDate(date)) return null;
  const name = clip(quote.customer.customerName, 120);
  if (!name) return null;
  const kind = kindForQuote(quote);
  const id = quoteStopId(quote.id, kind);
  return makeStop(
    {
      id,
      date,
      kind,
      customerName: name,
      source: "quote",
      sourceId: quote.id,
      phone: clip(quote.customer.customerPhone, 40),
      address: addressForQuote(quote, kind),
      windowLabel: clip(quote.customer.eventStartTime, 40),
      notes: notesForQuote(quote),
      items: itemsFromQuote(quote),
    },
    now,
  );
}

function refreshOperationalStop(existing: DeliveryStop, incoming: DeliveryStop, now: string) {
  existing.customerName = incoming.customerName || existing.customerName;
  existing.phone = incoming.phone || existing.phone;
  existing.address = incoming.address || existing.address;
  existing.windowLabel = incoming.windowLabel || existing.windowLabel;
  existing.notes = incoming.notes || existing.notes;
  if (incoming.items.length) existing.items = incoming.items;
  existing.date = incoming.date;
  existing.kind = incoming.kind;
  existing.updatedAt = now;
  if (existing.hidden && existing.hiddenBy === "sync") {
    existing.hidden = false;
    existing.hiddenBy = undefined;
  }
}

function upsertPrepared(
  stops: DeliveryStop[],
  incoming: DeliveryStop,
  now: string,
): { stops: DeliveryStop[]; error?: string } {
  const existing = stops.find((stop) => stop.id === incoming.id);
  if (existing) {
    if (existing.hiddenBy === "staff") {
      return {
        stops,
        error: "That stop was removed. Add it by hand if you still need it.",
      };
    }
    refreshOperationalStop(existing, incoming, now);
    return { stops };
  }
  incoming.sortOrder = nextSort(stops, incoming.date, null);
  incoming.createdAt = now;
  incoming.updatedAt = now;
  stops.push(incoming);
  return { stops };
}

export function isValidPorDeliveryPush(value: unknown): value is PorDeliveryPush {
  if (!value || typeof value !== "object") return false;
  const jobs = (value as { jobs?: unknown }).jobs;
  if (!Array.isArray(jobs)) return false;
  if (jobs.length > 500) return false;
  if (jobs.length === 0) return true;
  const sample = jobs[0] as { contract?: unknown };
  return typeof sample?.contract === "string";
}

function porCancelled(status: string | undefined): boolean {
  const text = (status || "").trim().toUpperCase();
  if (!text) return false;
  return text.startsWith("X") || text.includes("CANCEL");
}

function normalizePorItems(items: PorDeliveryJobInput["items"]): DeliveryItem[] {
  return cleanItems(
    (items || []).map((item) => ({
      name: item?.name || item?.itemKey || "",
      qty: item?.qty,
    })),
  );
}

/**
 * Merge contract-level POR jobs onto the board.
 * Assignment, status, photos, signatures, and issues stay put.
 * Stops the office removed stay removed.
 */
export function applyPorDeliveryPush(
  board: DeliveryBoard,
  push: PorDeliveryPush,
  now: string,
): DeliveryBoard {
  const next = cloneBoard(board);
  const seen = new Set<string>();

  for (const job of push.jobs || []) {
    const contract = clip(job.contract, 40);
    if (!contract) continue;
    if (porCancelled(job.porStatus)) continue;
    const items = normalizePorItems(job.items);
    const customerName = clip(job.customerName, 120) || `Contract ${contract}`;
    const phone = clip(job.phone, 40);
    const address = clip(job.address, 300);
    const notes = clip(job.notes, 2000);
    const legs: { kind: "delivery" | "pickup"; date: string }[] = [];
    const delivery = clip(job.deliveryDate, 10);
    const pickup = clip(job.pickupDate, 10);
    if (isIsoDate(delivery)) legs.push({ kind: "delivery", date: delivery });
    if (isIsoDate(pickup)) legs.push({ kind: "pickup", date: pickup });

    for (const leg of legs) {
      const id = porStopId(contract, leg.kind);
      seen.add(id);
      const incoming = makeStop(
        {
          id,
          date: leg.date,
          kind: leg.kind,
          customerName,
          source: "por",
          sourceId: contract,
          phone,
          address,
          notes,
          items,
        },
        now,
      );
      const existing = next.stops.find((stop) => stop.id === id);
      if (existing) {
        if (existing.hiddenBy === "staff") continue;
        refreshOperationalStop(existing, incoming, now);
        existing.source = "por";
        existing.sourceId = contract;
      } else {
        incoming.sortOrder = nextSort(next.stops, leg.date, null);
        next.stops.push(incoming);
      }
    }
  }

  const start = clip(push.windowStart, 10);
  const end = clip(push.windowEnd, 10);
  if (isIsoDate(start) && isIsoDate(end)) {
    for (const stop of next.stops) {
      if (stop.source !== "por" || stop.hiddenBy === "staff") continue;
      if (stop.date < start || stop.date > end) continue;
      if (seen.has(stop.id)) continue;
      const untouched =
        stop.status === "scheduled" &&
        stop.photos.length === 0 &&
        !stop.signature &&
        stop.issues.length === 0 &&
        !stop.truckId &&
        stop.crew.length === 0;
      if (untouched) {
        stop.hidden = true;
        stop.hiddenBy = "sync";
        stop.updatedAt = now;
      }
    }
  }

  next.updatedAt = now;
  return next;
}

export type DeliveryAction =
  | {
      action: "add";
      date?: string;
      kind?: StopKind;
      customerName?: string;
      phone?: string;
      address?: string;
      windowLabel?: string;
      notes?: string;
      itemsText?: string;
      items?: DeliveryItem[];
    }
  | { action: "import-quote"; quoteId?: string }
  | { action: "import-day"; date?: string }
  | {
      action: "patch";
      id?: string;
      truckId?: string | null;
      crew?: string[];
      customerName?: string;
      phone?: string;
      address?: string;
      windowLabel?: string;
      notes?: string;
      driverNote?: string;
      kind?: StopKind;
      date?: string;
    }
  | { action: "status"; id?: string; status?: StopStatus; by?: string }
  | { action: "reorder"; date?: string; truckId?: string | null; ids?: string[] }
  | {
      action: "issue";
      id?: string;
      itemName?: string;
      kind?: "missing" | "damaged";
      qty?: number;
      note?: string;
      by?: string;
    }
  | { action: "signature"; id?: string; name?: string; dataUrl?: string }
  | { action: "clear-signature"; id?: string }
  | { action: "remove"; id?: string }
  | { action: "add-photo"; id?: string; photo?: DeliveryPhotoRef }
  | { action: "remove-photo"; id?: string; photoId?: string };

const KINDS = new Set<StopKind>(["delivery", "pickup", "will_call"]);
const STATUSES = new Set<StopStatus>([
  "scheduled",
  "loaded",
  "en_route",
  "arrived",
  "delivered",
  "picked_up",
  "issue",
]);

export function applyDeliveryAction(
  board: DeliveryBoard,
  action: DeliveryAction,
  ctx: { now: string; quotes?: SavedQuote[] },
): { board: DeliveryBoard; error?: string } {
  const next = cloneBoard(board);
  const now = ctx.now;
  const quotes = ctx.quotes ?? [];

  if (action.action === "add") {
    const date = clip(action.date, 10);
    const kind = action.kind;
    const customerName = clip(action.customerName, 120);
    if (!isIsoDate(date)) return { board, error: "Pick a date." };
    if (!kind || !KINDS.has(kind)) return { board, error: "Pick delivery, pickup, or will-call." };
    if (!customerName) return { board, error: "Customer name is required." };
    let address = clip(action.address, 300);
    if (kind === "will_call" && !address) address = SHOP_ADDRESS;
    if ((kind === "delivery" || kind === "pickup") && address.length < 4) {
      return { board, error: "Add the street address so the driver can open maps." };
    }
    const items = action.itemsText
      ? parseItemLines(action.itemsText)
      : cleanItems(action.items);
    const stop = makeStop(
      {
        id: newStopId(),
        date,
        kind,
        customerName,
        source: "manual",
        phone: clip(action.phone, 40),
        address,
        windowLabel: clip(action.windowLabel, 40),
        notes: clip(action.notes, 2000),
        items,
        sortOrder: nextSort(next.stops, date, null),
      },
      now,
    );
    next.stops.push(stop);
    next.updatedAt = now;
    return { board: next };
  }

  if (action.action === "import-quote" || action.action === "import-day") {
    const selected =
      action.action === "import-quote"
        ? quotes.filter((quote) => quote.id === clip(action.quoteId, 80))
        : quotes.filter((quote) => {
            const date = clip(quote.customer?.eventDate, 10);
            const status = quote.status;
            return (
              date === clip(action.date, 10) &&
              (status === "reviewed" || status === "sent")
            );
          });
    if (action.action === "import-quote" && selected.length === 0) {
      return { board, error: "That quote could not be found." };
    }
    let added = 0;
    let blocked = "";
    for (const quote of selected) {
      const prepared = stopFromQuote(quote, now);
      if (!prepared) continue;
      const existing = next.stops.find((stop) => stop.id === prepared.id);
      if (existing?.hiddenBy === "staff") {
        if (action.action === "import-quote") {
          blocked = "That stop was removed. Add it by hand if you still need it.";
        }
        continue;
      }
      const result = upsertPrepared(next.stops, prepared, now);
      if (result.error && action.action === "import-quote") blocked = result.error;
      else added += 1;
    }
    if (blocked) return { board, error: blocked };
    if (action.action === "import-quote" && added === 0) {
      return { board, error: "That quote needs a customer name and an event date." };
    }
    next.updatedAt = now;
    return { board: next };
  }

  if (action.action === "reorder") {
    const date = clip(action.date, 10);
    if (!isIsoDate(date)) return { board, error: "Pick a date." };
    const truckId = action.truckId ? clip(action.truckId, 40) : null;
    if (!knownTruck(truckId)) return { board, error: "Unknown truck." };
    const ids = Array.isArray(action.ids) ? action.ids.map((id) => clip(id, 80)) : [];
    const group = next.stops.filter(
      (stop) =>
        !stop.hidden && stop.date === date && (stop.truckId ?? null) === truckId,
    );
    const allowed = new Set(group.map((stop) => stop.id));
    const ordered = ids.filter((id) => allowed.has(id));
    for (const stop of group) {
      if (!ordered.includes(stop.id)) ordered.push(stop.id);
    }
    ordered.forEach((id, index) => {
      const stop = next.stops.find((row) => row.id === id);
      if (stop) {
        stop.sortOrder = index;
        stop.updatedAt = now;
      }
    });
    next.updatedAt = now;
    return { board: next };
  }

  const id = clip(
    "id" in action ? action.id : "",
    80,
  );
  const stop = next.stops.find((row) => row.id === id && !row.hidden);
  if (!stop) return { board, error: "That stop is no longer on the board." };

  if (action.action === "patch") {
    if (action.customerName !== undefined) {
      const name = clip(action.customerName, 120);
      if (!name) return { board, error: "Customer name is required." };
      stop.customerName = name;
    }
    if (action.phone !== undefined) stop.phone = clip(action.phone, 40);
    if (action.address !== undefined) stop.address = clip(action.address, 300);
    if (action.windowLabel !== undefined) {
      stop.windowLabel = clip(action.windowLabel, 40);
    }
    if (action.notes !== undefined) stop.notes = clip(action.notes, 2000);
    if (action.driverNote !== undefined) {
      stop.driverNote = clip(action.driverNote, 1000);
    }
    if (action.kind !== undefined) {
      if (!KINDS.has(action.kind)) return { board, error: "Unknown stop type." };
      stop.kind = action.kind;
      if (stop.kind === "will_call" && !stop.address) stop.address = SHOP_ADDRESS;
    }
    if (action.date !== undefined) {
      const date = clip(action.date, 10);
      if (!isIsoDate(date)) return { board, error: "Pick a date." };
      stop.date = date;
    }
    if (action.crew !== undefined) stop.crew = cleanCrew(action.crew);
    if (action.truckId !== undefined) {
      const truckId = action.truckId ? clip(action.truckId, 40) : null;
      if (!knownTruck(truckId)) return { board, error: "Unknown truck." };
      if (truckId !== (stop.truckId ?? null)) {
        stop.truckId = truckId;
        stop.sortOrder = nextSort(
          next.stops.filter((row) => row.id !== stop.id),
          stop.date,
          truckId,
        );
      }
    }
    stop.updatedAt = now;
    next.updatedAt = now;
    return { board: next };
  }

  if (action.action === "status") {
    if (!action.status || !STATUSES.has(action.status)) {
      return { board, error: "Unknown status." };
    }
    stop.status = action.status;
    stop.statusAt = now;
    stop.statusBy = clip(action.by, 40);
    stop.updatedAt = now;
    next.updatedAt = now;
    return { board: next };
  }

  if (action.action === "issue") {
    const itemName = clip(action.itemName, 160);
    if (!itemName) return { board, error: "Name the missing or damaged item." };
    if (action.kind !== "missing" && action.kind !== "damaged") {
      return { board, error: "Say whether it is missing or damaged." };
    }
    const qty = Number(action.qty);
    stop.issues = [
      ...stop.issues,
      {
        id: newIssueId(),
        itemName,
        kind: action.kind,
        qty: Number.isFinite(qty) && qty > 0 ? Math.round(qty * 100) / 100 : 1,
        note: clip(action.note, 500),
        createdAt: now,
        by: clip(action.by, 40),
      },
    ].slice(-20);
    stop.status = "issue";
    stop.statusAt = now;
    stop.statusBy = clip(action.by, 40);
    stop.updatedAt = now;
    next.updatedAt = now;
    return { board: next };
  }

  if (action.action === "signature") {
    const name = clip(action.name, 80);
    const dataUrl = String(action.dataUrl || "");
    if (name.length < 2) return { board, error: "Type the customer's name." };
    if (!SIG_RE.test(dataUrl) || dataUrl.length > 150_000) {
      return { board, error: "Signature did not save. Try again." };
    }
    stop.signature = { name, dataUrl, signedAt: now };
    stop.updatedAt = now;
    next.updatedAt = now;
    return { board: next };
  }

  if (action.action === "clear-signature") {
    stop.signature = undefined;
    stop.updatedAt = now;
    next.updatedAt = now;
    return { board: next };
  }

  if (action.action === "add-photo") {
    const photo = action.photo;
    if (!photo?.id) return { board, error: "Photo did not save." };
    const caption: PhotoCaption =
      photo.caption === "setup" || photo.caption === "damage" ? photo.caption : "site";
    if (stop.photos.length >= 4) {
      return { board, error: "Four photos is the limit on a stop." };
    }
    stop.photos = [
      ...stop.photos,
      { id: clip(photo.id, 80), caption, createdAt: photo.createdAt || now },
    ];
    stop.updatedAt = now;
    next.updatedAt = now;
    return { board: next };
  }

  if (action.action === "remove-photo") {
    const photoId = clip(action.photoId, 80);
    stop.photos = stop.photos.filter((photo) => photo.id !== photoId);
    stop.updatedAt = now;
    next.updatedAt = now;
    return { board: next };
  }

  if (action.action === "remove") {
    if (stop.source === "por") {
      stop.hidden = true;
      stop.hiddenBy = "staff";
      stop.updatedAt = now;
    } else {
      next.stops = next.stops.filter((row) => row.id !== stop.id);
    }
    next.updatedAt = now;
    return { board: next };
  }

  return { board, error: "Unknown action." };
}

export function visibleStops(board: DeliveryBoard, date: string): DeliveryStop[] {
  return board.stops
    .filter((stop) => !stop.hidden && stop.date === date)
    .sort((a, b) => a.sortOrder - b.sortOrder || a.customerName.localeCompare(b.customerName));
}

export function candidatesForDate(
  quotes: SavedQuote[],
  stops: DeliveryStop[],
  date: string,
): DeliveryCandidate[] {
  const rows: DeliveryCandidate[] = [];
  for (const quote of quotes) {
    if (clip(quote.customer?.eventDate, 10) !== date) continue;
    const prepared = stopFromQuote(quote, quote.updatedAt || "");
    if (!prepared) continue;
    const onBoard = stops.some((stop) => stop.id === prepared.id && !stop.hidden);
    rows.push({
      quoteId: quote.id,
      customerName: prepared.customerName,
      phone: prepared.phone,
      address: prepared.address,
      fulfillment: quote.customer.fulfillment === "delivery" ? "delivery" : "pickup",
      quoteStatus: quote.status,
      itemCount: prepared.items.length,
      windowLabel: prepared.windowLabel,
      onBoard,
    });
  }
  return rows.sort((a, b) => a.customerName.localeCompare(b.customerName));
}

export function pruneOldStops(board: DeliveryBoard, today: string): DeliveryBoard {
  const cutoff = addIsoDays(today, -120);
  return {
    ...board,
    stops: board.stops.filter((stop) => stop.date >= cutoff),
  };
}

export function sanitizeBoard(value: unknown): DeliveryBoard {
  const raw = (value && typeof value === "object" ? value : {}) as {
    stops?: unknown;
    updatedAt?: unknown;
  };
  const stops: DeliveryStop[] = [];
  if (Array.isArray(raw.stops)) {
    for (const entry of raw.stops) {
      if (!entry || typeof entry !== "object") continue;
      const row = entry as Partial<DeliveryStop>;
      if (!row.id || !isIsoDate(String(row.date || ""))) continue;
      if (!KINDS.has(row.kind as StopKind)) continue;
      const status = STATUSES.has(row.status as StopStatus)
        ? (row.status as StopStatus)
        : "scheduled";
      stops.push({
        id: clip(row.id, 80),
        date: String(row.date),
        kind: row.kind as StopKind,
        sortOrder: Number(row.sortOrder) || 0,
        truckId: knownTruck(row.truckId ?? null) ? row.truckId ?? null : null,
        crew: cleanCrew(row.crew),
        customerName: clip(row.customerName, 120) || "Customer",
        phone: clip(row.phone, 40),
        address: clip(row.address, 300),
        windowLabel: clip(row.windowLabel, 40),
        notes: clip(row.notes, 2000),
        driverNote: clip(row.driverNote, 1000),
        items: cleanItems(row.items),
        status,
        statusAt: clip(row.statusAt, 40),
        statusBy: clip(row.statusBy, 40),
        source:
          row.source === "por" || row.source === "quote" || row.source === "manual"
            ? row.source
            : "manual",
        sourceId: row.sourceId ? clip(row.sourceId, 80) : undefined,
        photos: Array.isArray(row.photos)
          ? row.photos
              .filter((photo) => photo && photo.id)
              .slice(0, 4)
              .map((photo) => ({
                id: clip(photo.id, 80),
                caption:
                  photo.caption === "setup" || photo.caption === "damage"
                    ? photo.caption
                    : "site",
                createdAt: clip(photo.createdAt, 40),
              }))
          : [],
        signature:
          row.signature &&
          SIG_RE.test(row.signature.dataUrl || "") &&
          clip(row.signature.name, 80).length >= 2
            ? {
                name: clip(row.signature.name, 80),
                dataUrl: row.signature.dataUrl,
                signedAt: clip(row.signature.signedAt, 40),
              }
            : undefined,
        issues: Array.isArray(row.issues)
          ? row.issues.slice(-20).flatMap((issue) => {
              const itemName = clip(issue?.itemName, 160);
              if (!itemName) return [];
              if (issue.kind !== "missing" && issue.kind !== "damaged") return [];
              return [
                {
                  id: clip(issue.id, 80) || newIssueId(),
                  itemName,
                  kind: issue.kind,
                  qty: Number(issue.qty) > 0 ? Number(issue.qty) : 1,
                  note: clip(issue.note, 500),
                  createdAt: clip(issue.createdAt, 40),
                  by: clip(issue.by, 40),
                },
              ];
            })
          : [],
        hidden: Boolean(row.hidden),
        hiddenBy: row.hiddenBy === "staff" || row.hiddenBy === "sync" ? row.hiddenBy : undefined,
        updatedAt: clip(row.updatedAt, 40),
        createdAt: clip(row.createdAt, 40),
      });
    }
  }
  return {
    stops,
    updatedAt: clip(raw.updatedAt, 40) || new Date(0).toISOString(),
  };
}
