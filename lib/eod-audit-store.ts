import { readDurableJson, writeDurableJson } from "./durable-json";
import {
  buildEodAudit,
  mergeEodHistory,
  presentEodAudit,
  type EodAuditSource,
  type EodBillView,
  type EodQuoteView,
  type EodSnapshotView,
} from "./eod-audit";
import { getPorCatalog } from "./por-catalog";
import { getReservations } from "./por-availability";
import { getPorSnapshot, porInventoryTotals } from "./por-snapshot";
import { listSavedQuotes } from "./quote-queue";
import { DEFAULT_BOOKKEEPING } from "./seed";
import { listBookkeeping } from "./storage";
import type { EodAudit, EodGeneratedBy, PorSnapshot } from "./types";

const KEY = "eod-audits.json";

function billKey(bill: {
  vendor: string;
  description: string;
  amount: number;
  dueDate?: string;
}): string {
  return [
    bill.vendor.trim(),
    bill.description.trim(),
    String(bill.amount),
    bill.dueDate ?? "",
  ].join("|");
}

const SEEDED_BILLS = new Set(DEFAULT_BOOKKEEPING.map((bill) => billKey(bill)));

function mapSnapshot(snapshot: PorSnapshot | null): EodSnapshotView | null {
  if (!snapshot?.money || !snapshot.ops) return null;
  let unitsOut: number | null = null;
  try {
    unitsOut = porInventoryTotals(snapshot).outQuantity;
  } catch {
    unitsOut = snapshot.inventory?.outQuantity ?? null;
  }
  return {
    syncedAt: snapshot.syncedAt,
    openContracts: snapshot.ops.openContracts,
    deliveriesToday: snapshot.ops.deliveriesToday,
    returnsDueToday: snapshot.ops.returnsDueToday,
    arOpenBalance: snapshot.money.arOpenBalance,
    arCustomerCount: snapshot.money.arCustomerCount,
    aging: snapshot.money.aging,
    paymentsLast24h: snapshot.money.paymentsLast24h,
    unitsOut,
    categories: (snapshot.inventory?.categories ?? []).map((category) => ({
      name: category.name,
      quantity: category.quantity,
      available: category.available,
    })),
  };
}

export async function loadEodSource(
  now: Date,
  generatedBy: EodGeneratedBy,
): Promise<EodAuditSource> {
  const [snapshot, reservations, catalog, quotes, bills] = await Promise.all([
    getPorSnapshot(),
    getReservations(),
    getPorCatalog(),
    listSavedQuotes(),
    listBookkeeping(),
  ]);

  const catalogNames: Record<string, string> = {};
  for (const item of catalog.items) {
    if (item.name) {
      if (item.num) catalogNames[item.num] = item.name;
      if (item.sku) catalogNames[item.sku] = item.name;
    }
  }

  const quoteViews: EodQuoteView[] = quotes.map((quote) => ({
    id: quote.id,
    status: quote.status,
    customerName: quote.customer?.customerName ?? "",
    eventDate: (quote.customer?.eventDate ?? "").slice(0, 10),
    fulfillment: quote.customer?.fulfillment === "delivery" ? "delivery" : "pickup",
    deliveryAddress: quote.customer?.deliveryAddress,
    overbooked: Boolean(quote.overbookOverride),
  }));

  const billViews: EodBillView[] = bills.map((bill) => ({
    vendor: bill.vendor,
    description: bill.description,
    amount: bill.amount,
    status: bill.status,
    dueDate: bill.dueDate,
    seeded: SEEDED_BILLS.has(billKey(bill)),
  }));

  return {
    now,
    generatedBy,
    snapshot: mapSnapshot(snapshot),
    reservations: reservations.reservations ?? [],
    reservationsSyncedAt: reservations.syncedAt || null,
    catalogNames,
    quotes: quoteViews,
    bills: billViews,
    closedWithBalance: reservations.closedWithBalance ?? [],
  };
}

export async function listEodAudits(): Promise<EodAudit[]> {
  const rows = await readDurableJson<EodAudit[]>(KEY, []);
  if (!Array.isArray(rows)) return [];
  return [...rows].sort((a, b) => b.businessDate.localeCompare(a.businessDate));
}

export async function saveEodAudit(audit: EodAudit): Promise<EodAudit> {
  const existing = await listEodAudits();
  await writeDurableJson(KEY, mergeEodHistory(existing, audit));
  return audit;
}

export async function buildEodPreview(now = new Date()): Promise<EodAudit> {
  const source = await loadEodSource(now, "preview");
  return buildEodAudit(source);
}

export async function runAndSaveEodAudit(
  generatedBy: Exclude<EodGeneratedBy, "preview">,
  now = new Date(),
): Promise<EodAudit> {
  const source = await loadEodSource(now, generatedBy);
  const audit = buildEodAudit(source);
  await saveEodAudit(audit);
  return audit;
}

export async function eodPayload(includeMoney: boolean, now = new Date()) {
  const [preview, history] = await Promise.all([
    buildEodPreview(now),
    listEodAudits(),
  ]);
  const present = (audit: EodAudit) => presentEodAudit(audit, includeMoney);
  const savedToday =
    history.find((audit) => audit.businessDate === preview.businessDate) ?? null;
  return {
    businessDate: preview.businessDate,
    includeMoney,
    preview: present(preview),
    savedToday: savedToday ? present(savedToday) : null,
    history: history.slice(0, 14).map(present),
  };
}
