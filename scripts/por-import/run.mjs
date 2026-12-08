import keys from "../../lib/por-import-keys.json" with { type: "json" };
import { loadExport } from "./load.mjs";
import {
  buildModel,
  buildReview,
  projectContracts,
  projectCustomers,
  projectItems,
  projectLines,
  projectPayments,
  projectTransactions,
  todayInTulsa,
} from "./map.mjs";
import { openLiveStore, openTestStore, readbackCounts, writeOwned } from "./store.mjs";

const CUSTOMER_CHUNK = 1000;
const ORDER_CHUNK = 400;
const PAYMENT_CHUNK = 2000;

function hasErrors(problems) {
  return problems.some((problem) => problem.level === "error");
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function pad(n) {
  return String(n).padStart(4, "0");
}

export function formatReport(report) {
  const lines = [];
  lines.push(`POR import ${report.mode}`);
  lines.push(`Target: ${report.targetLabel}`);
  if (report.asOf) lines.push(`As of: ${report.asOf} (America/Chicago). Recent window: ${report.recentDays} days.`);
  if (report.storeLabel) lines.push(`Store: ${report.storeLabel}`);
  lines.push(report.wrote ? "Wrote: yes" : "Wrote: no");
  lines.push("");
  lines.push("Tables");
  if (!report.tables.length) lines.push("  (none)");
  for (const table of report.tables) {
    const checksum =
      table.checksum === "ok"
        ? "checksum ok"
        : table.checksum === "mismatch"
          ? "checksum MISMATCH"
          : table.checksum === "absent"
            ? "checksum not in manifest"
            : table.checksum;
    const rows =
      table.fileRows == null ? "file rows ?" : `file rows ${table.fileRows}`;
    const manifest =
      table.manifestRows == null ? "manifest rows ?" : `manifest ${table.manifestRows}`;
    lines.push(
      `  ${table.table}: ${rows}, ${manifest}, ${checksum}, ${table.action}`,
    );
  }
  lines.push("");
  lines.push("Counts");
  const counts = report.counts;
  if (counts) {
    lines.push(`  customers: ${counts.customers}`);
    lines.push(`  active items: ${counts.activeItems}`);
    lines.push(`  rentable items (excludes FEE and DISCOUNT): ${counts.rentableItems}`);
    lines.push(`  categories: ${counts.categories}`);
    lines.push(
      `  orders: ${counts.orders} (upcoming ${counts.ordersUpcoming}, recent ${counts.ordersRecent})`,
    );
    lines.push(`  order lines: ${counts.orderLines}`);
    lines.push(`  reservation holds: ${counts.reservations}`);
    lines.push(
      `  payments stored: ${counts.paymentsStored} (source rows ${counts.paymentsSource})`,
    );
    lines.push(
      `  orders skipped: cancelled ${counts.ordersSkippedCancelled}, outside window ${counts.ordersSkippedOutsideWindow}`,
    );
  } else {
    lines.push("  (no model — fix the errors below and run again)");
  }
  const errors = report.problems.filter((problem) => problem.level === "error");
  const warnings = report.problems.filter((problem) => problem.level === "warning");
  lines.push("");
  lines.push(`Validation: ${errors.length ? "FAILED" : "ok"}`);
  lines.push(`Errors: ${errors.length}`);
  lines.push(`Warnings: ${warnings.length}`);
  for (const problem of [...errors, ...warnings]) {
    lines.push(`${problem.level.toUpperCase()} [${problem.code}] ${problem.detail}`);
  }
  return lines.join("\n");
}

function emptyCounts() {
  return null;
}

async function modelFromExport(dir, asOf, recentDays) {
  const loaded = await loadExport(dir);
  const problems = [...loaded.problems];
  const itemTable = loaded.tables.ItemFile;
  const customerTable = loaded.tables.CustomerFile;
  const txTable = loaded.tables.Transactions;
  const lineTable = loaded.tables.TransactionItems;
  const payTable = loaded.tables.PaymentFile;
  const contractTable = loaded.tables.ContractFile;

  const items = itemTable ? projectItems(itemTable.headers, itemTable.records) : { rows: [], problems: [] };
  const customers = customerTable
    ? projectCustomers(customerTable.headers, customerTable.records)
    : { rows: [], problems: [] };
  const transactions = txTable
    ? projectTransactions(txTable.headers, txTable.records)
    : { rows: [], problems: [] };
  const lines = lineTable ? projectLines(lineTable.headers, lineTable.records) : { rows: [], problems: [] };
  const payments = payTable
    ? projectPayments(payTable.headers, payTable.records)
    : { rows: [], problems: [] };
  const contracts = contractTable
    ? projectContracts(contractTable.headers, contractTable.records)
    : { rows: [], problems: [], present: false };

  problems.push(
    ...items.problems,
    ...customers.problems,
    ...transactions.problems,
    ...lines.problems,
    ...payments.problems,
    ...contracts.problems,
  );

  const built = buildModel({
    asOf,
    recentDays,
    items: items.rows,
    customers: customers.rows,
    transactions: transactions.rows,
    lines: lines.rows,
    payments: payments.rows,
    contracts: contracts.rows,
    contractFilePresent: Boolean(contractTable),
    problems: [],
  });
  problems.push(...built.problems);

  const sourceRows = {
    ItemFile: itemTable?.records.length ?? null,
    CustomerFile: customerTable?.records.length ?? null,
    Transactions: txTable?.records.length ?? null,
    TransactionItems: lineTable?.records.length ?? null,
    PaymentFile: payTable?.records.length ?? null,
    ContractFile: contractTable?.records.length ?? null,
  };

  return { loaded, problems, built, sourceRows };
}

function docsFor(model, meta, review) {
  const docs = [
    [keys.snapshotKey, model.snapshot],
    [keys.catalogKey, model.catalogState],
    [keys.reservationsKey, model.reservationState],
    [keys.metaKey, meta],
    [keys.reviewKey, review],
  ];
  chunk(model.customers, CUSTOMER_CHUNK).forEach((customers, index) => {
    docs.push([`por-import/customers/${pad(index + 1)}.json`, { customers }]);
  });
  chunk(model.orders, ORDER_CHUNK).forEach((orders, index) => {
    docs.push([`por-import/orders/${pad(index + 1)}.json`, { orders }]);
  });
  chunk(model.payments, PAYMENT_CHUNK).forEach((payments, index) => {
    docs.push([`por-import/payments/${pad(index + 1)}.json`, { payments }]);
  });
  return docs;
}

function metaFrom(model, loaded, sourceRows, asOf, recentDays, problems) {
  const errors = problems.filter((problem) => problem.level === "error");
  return {
    version: 1,
    importedAt: model.snapshot.syncedAt,
    asOf,
    recentDays,
    sourceHost: "POR-CSV-IMPORT",
    sourceDatabase: "POR",
    promotedAt: null,
    validation: {
      ok: errors.length === 0,
      errorCount: errors.length,
      warningCount: problems.filter((problem) => problem.level === "warning").length,
      problems,
    },
    tables: loaded.fileReports.map((report) => ({
      ...report,
      sourceRows: sourceRows[report.table] ?? null,
    })),
    counts: model.counts,
    money: {
      arOpenBalance: model.snapshot.money.arOpenBalance,
      arCustomerCount: model.snapshot.money.arCustomerCount,
      paymentsLast24h: model.snapshot.money.paymentsLast24h,
      revenue: model.snapshot.money.revenue,
    },
  };
}

async function countsMatch(store, counts) {
  const readback = await readbackCounts(store);
  const problems = [];
  if (readback.customers !== counts.customers) {
    problems.push({
      level: "error",
      code: "READBACK",
      table: "CustomerFile",
      detail: `Stored customers ${readback.customers} do not match import count ${counts.customers}.`,
    });
  }
  if (readback.orders !== counts.orders) {
    problems.push({
      level: "error",
      code: "READBACK",
      table: "Transactions",
      detail: `Stored orders ${readback.orders} do not match import count ${counts.orders}.`,
    });
  }
  if (readback.orderLines !== counts.orderLines) {
    problems.push({
      level: "error",
      code: "READBACK",
      table: "TransactionItems",
      detail: `Stored order lines ${readback.orderLines} do not match import count ${counts.orderLines}.`,
    });
  }
  if (readback.payments !== counts.paymentsStored) {
    problems.push({
      level: "error",
      code: "READBACK",
      table: "PaymentFile",
      detail: `Stored payments ${readback.payments} do not match import count ${counts.paymentsStored}.`,
    });
  }
  return problems;
}

function reportShell({ mode, target, asOf, recentDays, storeLabel, wrote, tables, counts, problems }) {
  const targetLabel =
    target === "live" ? "LIVE" : "TEST (default — live data is not changed)";
  return {
    mode,
    target,
    targetLabel,
    asOf,
    recentDays,
    storeLabel,
    wrote,
    tables,
    counts,
    problems,
  };
}

async function resolveStore(target, injected) {
  if (injected) return injected;
  if (target === "live") return openLiveStore();
  return openTestStore();
}

export async function execute(options) {
  const mode = options.mode;
  const target = options.target === "live" ? "live" : "test";
  const asOf = options.asOf || todayInTulsa();
  const recentDays = options.recentDays || 180;
  const problems = [];

  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) {
    return {
      exitCode: 2,
      report: reportShell({
        mode,
        target,
        asOf,
        recentDays,
        storeLabel: "",
        wrote: false,
        tables: [],
        counts: emptyCounts(),
        problems: [
          {
            level: "error",
            code: "AS_OF",
            table: "",
            detail: "Use --as-of YYYY-MM-DD.",
          },
        ],
      }),
    };
  }

  if (mode === "promote") {
    return promote(options, { target: "live", asOf, recentDays });
  }

  if ((mode === "import" && target === "live") || (mode === "validate" && target === "live")) {
    if (mode === "import" && !options.confirmLive) {
      return {
        exitCode: 1,
        report: reportShell({
          mode,
          target,
          asOf,
          recentDays,
          storeLabel: "",
          wrote: false,
          tables: [],
          counts: emptyCounts(),
          problems: [
            {
              level: "error",
              code: "CONFIRM_LIVE",
              table: "",
              detail: "Refusing to write LIVE without --confirm-live. Nothing was written.",
            },
          ],
        }),
      };
    }
  }

  const builtPack = await modelFromExport(options.dir, asOf, recentDays);
  problems.push(...builtPack.problems);
  const fileErrors = hasErrors(problems);

  if (mode === "dry-run" || (mode === "import" && fileErrors)) {
    return {
      exitCode: fileErrors ? 1 : 0,
      report: reportShell({
        mode: mode === "import" ? "import" : "dry-run",
        target,
        asOf,
        recentDays,
        storeLabel: mode === "dry-run" ? "not opened" : "",
        wrote: false,
        tables: builtPack.loaded.fileReports,
        counts: fileErrors ? builtPack.built.counts : builtPack.built.counts,
        problems,
      }),
    };
  }

  if (mode === "validate") {
    let opened;
    try {
      opened = await resolveStore(target, target === "live" ? options.liveStore : options.testStore);
    } catch (error) {
      problems.push({
        level: "error",
        code: "STORE",
        table: "",
        detail: safeDetail(error),
      });
      return {
        exitCode: 1,
        report: reportShell({
          mode,
          target,
          asOf,
          recentDays,
          storeLabel: "",
          wrote: false,
          tables: builtPack.loaded.fileReports,
          counts: builtPack.built.counts,
          problems,
        }),
      };
    }
    const meta = await opened.store.get(keys.metaKey);
    if (!meta?.counts) {
      problems.push({
        level: "error",
        code: "NOT_IMPORTED",
        table: "",
        detail: "Nothing is imported on this target yet.",
      });
    } else {
      const byTable = new Map((meta.tables || []).map((table) => [table.table, table]));
      for (const report of builtPack.loaded.fileReports) {
        const stored = byTable.get(report.table);
        if (!stored) {
          problems.push({
            level: "error",
            code: "MANIFEST",
            table: report.table,
            detail: `${report.table}: imported metadata has no row count to compare.`,
          });
          continue;
        }
        if (stored.manifestRows !== report.manifestRows || stored.fileRows !== report.fileRows) {
          problems.push({
            level: "error",
            code: "MANIFEST",
            table: report.table,
            detail: `${report.table}: stored count does not match the manifest (stored file rows ${stored.fileRows}, manifest ${report.manifestRows}, file now ${report.fileRows}).`,
          });
        }
      }
      problems.push(...(await countsMatch(opened.store, meta.counts)));
      if (meta.validation && meta.validation.ok === false) {
        problems.push({
          level: "error",
          code: "STORED_VALIDATION",
          table: "",
          detail: "The stored import is marked failed. Import again after fixing the export.",
        });
      }
    }
    return {
      exitCode: hasErrors(problems) ? 1 : 0,
      report: reportShell({
        mode,
        target,
        asOf,
        recentDays,
        storeLabel: opened.label,
        wrote: false,
        tables: builtPack.loaded.fileReports,
        counts: meta?.counts || builtPack.built.counts,
        problems,
      }),
    };
  }

  let opened;
  try {
    opened = await resolveStore(target, target === "live" ? options.liveStore : options.testStore);
  } catch (error) {
    problems.push({
      level: "error",
      code: "STORE",
      table: "",
      detail: safeDetail(error),
    });
    return {
      exitCode: 1,
      report: reportShell({
        mode,
        target,
        asOf,
        recentDays,
        storeLabel: "",
        wrote: false,
        tables: builtPack.loaded.fileReports,
        counts: builtPack.built.counts,
        problems,
      }),
    };
  }

  const meta = metaFrom(
    builtPack.built,
    builtPack.loaded,
    builtPack.sourceRows,
    asOf,
    recentDays,
    problems,
  );
  const review = buildReview(builtPack.built);
  await writeOwned(opened.store, docsFor(builtPack.built, meta, review));
  const readbackProblems = await countsMatch(opened.store, builtPack.built.counts);
  if (readbackProblems.length) {
    meta.validation.ok = false;
    meta.validation.errorCount += readbackProblems.length;
    meta.validation.problems = [...meta.validation.problems, ...readbackProblems];
    await opened.store.set(keys.metaKey, meta);
    problems.push(...readbackProblems);
  }

  return {
    exitCode: hasErrors(problems) ? 1 : 0,
    report: reportShell({
      mode: "import",
      target,
      asOf,
      recentDays,
      storeLabel: opened.label,
      wrote: true,
      tables: builtPack.loaded.fileReports,
      counts: builtPack.built.counts,
      problems,
    }),
  };
}

async function promote(options, ctx) {
  const problems = [];
  if (!options.dryRun && !options.confirmLive) {
    return {
      exitCode: 1,
      report: reportShell({
        mode: "promote",
        target: "live",
        asOf: ctx.asOf,
        recentDays: ctx.recentDays,
        storeLabel: "",
        wrote: false,
        tables: [],
        counts: emptyCounts(),
        problems: [
          {
            level: "error",
            code: "CONFIRM_LIVE",
            table: "",
            detail: "Refusing to promote without --confirm-live. Nothing was written.",
          },
        ],
      }),
    };
  }

  let testOpened;
  try {
    testOpened = options.testStore || openTestStore();
  } catch (error) {
    return {
      exitCode: 1,
      report: reportShell({
        mode: "promote",
        target: "live",
        asOf: ctx.asOf,
        recentDays: ctx.recentDays,
        storeLabel: "",
        wrote: false,
        tables: [],
        counts: emptyCounts(),
        problems: [{ level: "error", code: "STORE", table: "", detail: safeDetail(error) }],
      }),
    };
  }

  const meta = await testOpened.store.get(keys.metaKey);
  const index = await testOpened.store.get(keys.indexKey);
  if (!meta?.counts || !Array.isArray(index?.keys)) {
    problems.push({
      level: "error",
      code: "NOT_IMPORTED",
      table: "",
      detail: "No TEST import to promote. Import with --target test first.",
    });
    return {
      exitCode: 1,
      report: reportShell({
        mode: "promote",
        target: "live",
        asOf: meta?.asOf || ctx.asOf,
        recentDays: meta?.recentDays || ctx.recentDays,
        storeLabel: testOpened.label,
        wrote: false,
        tables: meta?.tables || [],
        counts: meta?.counts || emptyCounts(),
        problems,
      }),
    };
  }
  if (meta.validation?.ok === false) {
    problems.push({
      level: "error",
      code: "STORED_VALIDATION",
      table: "",
      detail: "TEST import failed validation. Nothing was promoted.",
    });
    return {
      exitCode: 1,
      report: reportShell({
        mode: "promote",
        target: "live",
        asOf: meta.asOf,
        recentDays: meta.recentDays,
        storeLabel: testOpened.label,
        wrote: false,
        tables: meta.tables || [],
        counts: meta.counts,
        problems,
      }),
    };
  }

  if (options.dryRun) {
    return {
      exitCode: 0,
      report: reportShell({
        mode: "promote",
        target: "live",
        asOf: meta.asOf,
        recentDays: meta.recentDays,
        storeLabel: `${testOpened.label} → LIVE (dry-run, nothing written)`,
        wrote: false,
        tables: meta.tables || [],
        counts: meta.counts,
        problems,
      }),
    };
  }

  let liveOpened;
  try {
    liveOpened = options.liveStore || openLiveStore();
  } catch (error) {
    problems.push({
      level: "error",
      code: "STORE",
      table: "",
      detail: safeDetail(error),
    });
    return {
      exitCode: 1,
      report: reportShell({
        mode: "promote",
        target: "live",
        asOf: meta.asOf,
        recentDays: meta.recentDays,
        storeLabel: testOpened.label,
        wrote: false,
        tables: meta.tables || [],
        counts: meta.counts,
        problems,
      }),
    };
  }

  const promotedAt = new Date().toISOString();
  const previous = await liveOpened.store.get(keys.indexKey);
  const previousKeys = Array.isArray(previous?.keys) ? previous.keys : [];
  const nextKeys = index.keys.filter((key) => key !== keys.indexKey);
  const payloads = [];
  for (const key of nextKeys) {
    const value = await testOpened.store.get(key);
    if (value == null) {
      problems.push({
        level: "error",
        code: "MISSING_KEY",
        table: "",
        detail: "TEST import is missing a stored document. Live data was not changed.",
      });
      return {
        exitCode: 1,
        report: reportShell({
          mode: "promote",
          target: "live",
          asOf: meta.asOf,
          recentDays: meta.recentDays,
          storeLabel: liveOpened.label,
          wrote: false,
          tables: meta.tables || [],
          counts: meta.counts,
          problems,
        }),
      };
    }
    payloads.push([key, key === keys.metaKey ? { ...value, promotedAt } : value]);
  }
  for (const [key, payload] of payloads) {
    await liveOpened.store.set(key, payload);
  }
  const liveIndex = { version: 1, keys: [...nextKeys, keys.indexKey] };
  await liveOpened.store.set(keys.indexKey, liveIndex);
  const liveKeySet = new Set(liveIndex.keys);
  for (const key of previousKeys) {
    if (!liveKeySet.has(key)) await liveOpened.store.del(key);
  }
  await testOpened.store.set(keys.metaKey, { ...meta, promotedAt });

  problems.push(...(await countsMatch(liveOpened.store, meta.counts)));
  return {
    exitCode: hasErrors(problems) ? 1 : 0,
    report: reportShell({
      mode: "promote",
      target: "live",
      asOf: meta.asOf,
      recentDays: meta.recentDays,
      storeLabel: liveOpened.label,
      wrote: true,
      tables: meta.tables || [],
      counts: meta.counts,
      problems,
    }),
  };
}

function safeDetail(error) {
  let text = error instanceof Error ? error.message : String(error);
  for (const name of [
    "UPSTASH_REDIS_REST_TOKEN",
    "UPSTASH_REDIS_REST_URL",
    "KV_REST_API_TOKEN",
    "KV_REST_API_URL",
    "POR_IMPORT_REDIS_REST_TOKEN",
    "POR_IMPORT_REDIS_REST_URL",
  ]) {
    const secret = process.env[name];
    if (secret) text = text.split(secret).join("[redacted]");
  }
  return text || "Store request failed.";
}
