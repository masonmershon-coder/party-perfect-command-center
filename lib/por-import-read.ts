import { readFile } from "fs/promises";
import path from "path";
import { Redis } from "@upstash/redis";
import { getDataDir } from "./data-dir";
import type {
  PorImportCustomerRow,
  PorImportOrderRow,
  PorImportPaymentRow,
  PorImportReviewPayload,
} from "./por-import-types";
import keys from "./por-import-keys.json";

export type {
  PorImportCustomerRow,
  PorImportOrderRow,
  PorImportPaymentRow,
  PorImportReviewPayload,
};

type JsonValue = Record<string, unknown> | unknown[] | string | number | boolean | null;

let testRedis: Redis | null | undefined;

function dedicatedRedis(): { url: string; token: string } | "partial" | null {
  const url = process.env.POR_IMPORT_REDIS_REST_URL?.trim() || "";
  const token = process.env.POR_IMPORT_REDIS_REST_TOKEN?.trim() || "";
  if (!url && !token) return null;
  if (!url || !token) return "partial";
  return { url, token };
}

function primaryRedis(): { url: string; token: string } | null {
  const url =
    process.env.UPSTASH_REDIS_REST_URL?.trim() ||
    process.env.KV_REST_API_URL?.trim() ||
    "";
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
    process.env.KV_REST_API_TOKEN?.trim() ||
    "";
  if (!url || !token) return null;
  return { url, token };
}

function testRedisClient(): Redis | null {
  if (testRedis !== undefined) return testRedis;
  const dedicated = dedicatedRedis();
  if (dedicated === "partial") {
    throw new Error(
      "Set both POR_IMPORT_REDIS_REST_URL and POR_IMPORT_REDIS_REST_TOKEN, or leave both unset.",
    );
  }
  const creds = dedicated || primaryRedis();
  if (!creds) {
    testRedis = null;
    return null;
  }
  testRedis = new Redis(creds);
  return testRedis;
}

function testFile(key: string) {
  const root = process.env.POR_IMPORT_DIR?.trim()
    ? path.resolve(process.env.POR_IMPORT_DIR.trim())
    : path.join(getDataDir(), keys.testFolderName);
  const safe = key.replace(/^\/+/, "");
  if (safe.includes("..")) throw new Error("Invalid import key.");
  return path.join(root, safe);
}

function coerce<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

/** Read one document from the TEST import. Never falls through to live keys. */
export async function readTestPorJson<T>(key: string, fallback: T): Promise<T> {
  const redis = testRedisClient();
  if (redis) {
    const value = await redis.get<JsonValue>(`${keys.testRedisPrefix}${key}`);
    return coerce(value, fallback);
  }
  try {
    const text = await readFile(testFile(key), "utf8");
    return coerce(JSON.parse(text), fallback);
  } catch {
    return fallback;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function matchesQuery(query: string, parts: Array<string | null | undefined>) {
  if (!query) return true;
  const haystack = parts
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(query);
}

export async function loadPorImportReview(
  query: string,
  financialsVisible: boolean,
  appDataTarget: "test" | "live",
): Promise<PorImportReviewPayload> {
  const metaRaw = asRecord(await readTestPorJson(keys.metaKey, null));
  const reviewRaw = asRecord(await readTestPorJson(keys.reviewKey, null));
  const empty: PorImportReviewPayload = {
    present: Boolean(metaRaw),
    appDataTarget,
    financialsVisible,
    meta: metaRaw ? shapeMeta(metaRaw, financialsVisible) : null,
    categories: [],
    customers: [],
    orders: [],
    payments: [],
    customerTotal: 0,
    orderTotal: 0,
    paymentTotal: 0,
  };
  if (!metaRaw) return empty;

  const q = query.trim().toLowerCase().slice(0, 80);
  let customers = Array.isArray(reviewRaw?.customers) ? reviewRaw.customers : [];
  let orders = Array.isArray(reviewRaw?.orders) ? reviewRaw.orders : [];
  let payments = Array.isArray(reviewRaw?.payments) ? reviewRaw.payments : [];

  if (q) {
    const index = asRecord(await readTestPorJson(keys.indexKey, null));
    const list = Array.isArray(index?.keys) ? index.keys.map(String) : [];
    const customerHits = [];
    const orderHits = [];
    const paymentHits = [];
    for (const key of list) {
      if (customerHits.length >= 50 && orderHits.length >= 50 && paymentHits.length >= 50) {
        break;
      }
      if (key.startsWith("por-import/customers/") && customerHits.length < 50) {
        const doc = asRecord(await readTestPorJson(key, null));
        const rows = Array.isArray(doc?.customers) ? doc.customers : [];
        for (const row of rows) {
          const record = asRecord(row);
          if (!record) continue;
          if (
            matchesQuery(q, [
              String(record.name ?? ""),
              String(record.id ?? ""),
              String(record.phone ?? ""),
              String(record.city ?? ""),
            ])
          ) {
            customerHits.push(record);
            if (customerHits.length >= 50) break;
          }
        }
      } else if (key.startsWith("por-import/orders/") && orderHits.length < 50) {
        const doc = asRecord(await readTestPorJson(key, null));
        const rows = Array.isArray(doc?.orders) ? doc.orders : [];
        for (const row of rows) {
          const record = asRecord(row);
          if (!record) continue;
          const lineNames = Array.isArray(record.lines)
            ? record.lines.map((line) => String(asRecord(line)?.itemName ?? ""))
            : [];
          if (
            matchesQuery(q, [
              String(record.contractNumber ?? ""),
              String(record.customerName ?? ""),
              String(record.customerId ?? ""),
              ...lineNames,
            ])
          ) {
            orderHits.push(record);
            if (orderHits.length >= 50) break;
          }
        }
      } else if (key.startsWith("por-import/payments/") && paymentHits.length < 50) {
        const doc = asRecord(await readTestPorJson(key, null));
        const rows = Array.isArray(doc?.payments) ? doc.payments : [];
        for (const row of rows) {
          const record = asRecord(row);
          if (!record) continue;
          if (
            matchesQuery(q, [
              String(record.contractNumber ?? ""),
              String(record.customerId ?? ""),
              String(record.date ?? ""),
            ])
          ) {
            paymentHits.push(record);
            if (paymentHits.length >= 50) break;
          }
        }
      }
    }
    customers = customerHits;
    orders = orderHits;
    payments = paymentHits;
  }

  const categories = Array.isArray(reviewRaw?.categories) ? reviewRaw.categories : [];
  return {
    ...empty,
    present: true,
    categories: categories.map((row) => {
      const record = asRecord(row) || {};
      return {
        name: String(record.name ?? ""),
        itemCount: Number(record.itemCount) || 0,
        quantity: Number(record.quantity) || 0,
        available: Number(record.available) || 0,
      };
    }),
    customers: customers.map((row) => shapeCustomer(asRecord(row), financialsVisible)),
    orders: orders.map((row) => shapeOrder(asRecord(row))),
    payments: payments.map((row) => shapePayment(asRecord(row), financialsVisible)),
    customerTotal:
      Number(
        reviewRaw?.customerTotal ??
          (metaRaw.counts && asRecord(metaRaw.counts)?.customers),
      ) || customers.length,
    orderTotal: Number(reviewRaw?.orderTotal) || orders.length,
    paymentTotal: Number(reviewRaw?.paymentTotal) || payments.length,
  };
}

function shapeMeta(meta: Record<string, unknown>, financialsVisible: boolean) {
  const validation = asRecord(meta.validation);
  const counts = asRecord(meta.counts);
  const money = asRecord(meta.money);
  return {
    importedAt: typeof meta.importedAt === "string" ? meta.importedAt : undefined,
    asOf: typeof meta.asOf === "string" ? meta.asOf : undefined,
    recentDays: typeof meta.recentDays === "number" ? meta.recentDays : undefined,
    promotedAt: typeof meta.promotedAt === "string" ? meta.promotedAt : null,
    validation: validation
      ? {
          ok: Boolean(validation.ok),
          errorCount: Number(validation.errorCount) || 0,
          warningCount: Number(validation.warningCount) || 0,
          problems: Array.isArray(validation.problems)
            ? validation.problems.flatMap((item) => {
                const record = asRecord(item);
                if (!record) return [];
                return [
                  {
                    level: String(record.level ?? ""),
                    code: String(record.code ?? ""),
                    table: String(record.table ?? ""),
                    detail: String(record.detail ?? ""),
                  },
                ];
              })
            : [],
        }
      : undefined,
    tables: Array.isArray(meta.tables)
      ? meta.tables.flatMap((item) => {
          const record = asRecord(item);
          if (!record) return [];
          return [
            {
              table: String(record.table ?? ""),
              action: String(record.action ?? ""),
              fileRows: record.fileRows == null ? null : Number(record.fileRows),
              manifestRows: record.manifestRows == null ? null : Number(record.manifestRows),
              checksum: String(record.checksum ?? ""),
            },
          ];
        })
      : [],
    counts: counts
      ? Object.fromEntries(
          Object.entries(counts).map(([key, value]) => [key, Number(value) || 0]),
        )
      : undefined,
    money:
      financialsVisible && money
        ? {
            arOpenBalance: Number(money.arOpenBalance) || 0,
            arCustomerCount: Number(money.arCustomerCount) || 0,
            paymentsLast24h: {
              count: Number(asRecord(money.paymentsLast24h)?.count) || 0,
              volume: Number(asRecord(money.paymentsLast24h)?.volume) || 0,
            },
            revenue: asRecord(money.revenue)
              ? {
                  last7Days: Number(asRecord(money.revenue)?.last7Days) || 0,
                  monthToDate: Number(asRecord(money.revenue)?.monthToDate) || 0,
                  last30Days: Number(asRecord(money.revenue)?.last30Days) || 0,
                  yearToDate: Number(asRecord(money.revenue)?.yearToDate) || 0,
                }
              : undefined,
          }
        : undefined,
  };
}

function shapeCustomer(
  record: Record<string, unknown> | null,
  financialsVisible: boolean,
): PorImportCustomerRow {
  const row: PorImportCustomerRow = {
    id: String(record?.id ?? ""),
    name: String(record?.name ?? ""),
    phone: String(record?.phone ?? ""),
    email: String(record?.email ?? ""),
    city: String(record?.city ?? ""),
    inactive: Boolean(record?.inactive),
  };
  if (financialsVisible) {
    const balance = record?.balance ?? record?.currentBalance;
    row.balance = Number(balance) || 0;
  }
  return row;
}

function shapeOrder(record: Record<string, unknown> | null): PorImportOrderRow {
  const lines = Array.isArray(record?.lines) ? record.lines : [];
  return {
    contractNumber: String(record?.contractNumber ?? ""),
    status: String(record?.status ?? ""),
    firm: Boolean(record?.firm),
    window: record?.window === "recent" ? "recent" : "upcoming",
    delivery: record?.delivery == null ? null : String(record.delivery),
    pickup: record?.pickup == null ? null : String(record.pickup),
    customerId: String(record?.customerId ?? ""),
    customerName: String(record?.customerName ?? ""),
    lines: lines.flatMap((line) => {
      const item = asRecord(line);
      if (!item) return [];
      return [
        {
          itemKey: String(item.itemKey ?? ""),
          qty: Number(item.qty) || 0,
          itemName: String(item.itemName ?? ""),
        },
      ];
    }),
  };
}

function shapePayment(
  record: Record<string, unknown> | null,
  financialsVisible: boolean,
): PorImportPaymentRow {
  const row: PorImportPaymentRow = {
    id: String(record?.id ?? ""),
    date: record?.date == null ? null : String(record.date),
    contractNumber: String(record?.contractNumber ?? ""),
    customerId: String(record?.customerId ?? ""),
  };
  if (financialsVisible) row.amount = Number(record?.amount) || 0;
  return row;
}
