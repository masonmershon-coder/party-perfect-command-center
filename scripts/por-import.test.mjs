import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createCsvScanner, parseCsv, scanCsvFile } from "./por-import/csv.mjs";
import { readManifest } from "./por-import/manifest.mjs";
import { execute, formatReport } from "./por-import/run.mjs";
import { memoryStore } from "./por-import/store.mjs";
import { projectCustomers } from "./por-import/map.mjs";

const DIR = path.resolve("fixtures/por-export");
const AS_OF = "2026-12-07";
const SECRET_BITS = [
  "Avery",
  "Quinn",
  "Blake",
  "Morgan",
  "Casey",
  "Nolan",
  "Drew",
  "Patel",
  "918-555",
  "example.test",
  "Should Not Rename",
  "Spoke with",
];

function assertNoCustomerData(text) {
  for (const bit of SECRET_BITS) {
    assert.equal(
      text.includes(bit),
      false,
      `output leaked customer data fragment: ${bit}`,
    );
  }
}

test("csv parser keeps quoted commas and counts data rows", () => {
  const parsed = parseCsv('KEY,Name\n1,"Quinn, Avery"\n2,Blake\n');
  assert.equal(parsed.rowCount, 2);
  assert.equal(parsed.records[0].Name, "Quinn, Avery");
  const counted = parseCsv('KEY,Name\n1,"Quinn, Avery"\n2,Blake\n', { retain: false });
  assert.equal(counted.rowCount, 2);
  assert.equal(counted.records.length, 0);
});

test("dry-run prints counts only and matches the manifest", async () => {
  const result = await execute({
    mode: "dry-run",
    dir: DIR,
    target: "test",
    asOf: AS_OF,
    recentDays: 180,
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.report.wrote, false);
  const text = formatReport(result.report);
  assertNoCustomerData(text);
  assert.match(text, /customers: 4/);
  assert.match(text, /rentable items \(excludes FEE and DISCOUNT\): 4/);
  assert.match(text, /orders: 4 \(upcoming 3, recent 1\)/);
  assert.match(text, /order lines: 5/);
  assert.match(text, /reservation holds: 4/);
  assert.match(text, /payments stored: 3 \(source rows 4\)/);
  assert.match(text, /Validation: ok/);
  const skipped = result.report.tables.filter((table) => table.action === "skip");
  assert.equal(skipped.length, 3);
});

test("import is idempotent and does not touch the live store", async () => {
  const testStore = memoryStore();
  const liveStore = memoryStore();
  await liveStore.set("emails/inbox.json", { secret: "do-not-touch" });
  const first = await execute({
    mode: "import",
    dir: DIR,
    target: "test",
    asOf: AS_OF,
    testStore: { store: testStore, label: "memory test" },
    liveStore: { store: liveStore, label: "memory live" },
  });
  assert.equal(first.exitCode, 0, formatReport(first.report));
  assert.equal(first.report.wrote, true);
  const index = await testStore.get("por-import/index.json");
  index.keys.push("por-import/customers/0099.json");
  await testStore.set("por-import/index.json", index);
  await testStore.set("por-import/customers/0099.json", {
    customers: [{ id: "ghost" }],
  });
  const second = await execute({
    mode: "import",
    dir: DIR,
    target: "test",
    asOf: AS_OF,
    testStore: { store: testStore, label: "memory test" },
  });
  assert.equal(second.exitCode, 0, formatReport(second.report));
  assert.equal(await testStore.get("por-import/customers/0099.json"), null);
  const readback = await testStore.get("por-import/customers/0001.json");
  assert.equal(readback.customers.length, 4);
  const catalog = await testStore.get("por-catalog.json");
  assert.equal(catalog.activeItems, 6);
  const chair = catalog.items.find((item) => item.sku === "CHR-1");
  assert.equal(chair.name, "White Folding Chair");
  assert.equal(chair.num, "1001");
  assert.equal(catalog.items.some((item) => item.sku === "CHR-OLD"), false);
  const fee = catalog.items.find((item) => item.sku === "FEE-1");
  assert.equal(fee.qty, 0);
  assert.equal(fee.available, 0);
  const reservations = await testStore.get("por-reservations.json");
  assert.ok(reservations.reservations.every((line) => line.itemKey !== "CHR-1"));
  assert.ok(reservations.reservations.some((line) => line.itemKey === "1001"));
  const snapshot = await testStore.get("por-snapshot.json");
  assert.equal(snapshot.inventory.totalItems, 4);
  assert.equal(snapshot.inventory.totalQuantity, 145);
  assert.equal(snapshot.inventory.outQuantity, 51);
  assert.equal(snapshot.inventory.availableQuantity, 94);
  assert.equal(snapshot.money.arOpenBalance, 520);
  assert.equal(snapshot.money.arCustomerCount, 2);
  assert.equal(snapshot.money.aging.days30, 120);
  assert.equal(snapshot.money.aging.days120Plus, 400);
  assert.equal(snapshot.money.paymentsLast24h.count, 1);
  assert.equal(snapshot.money.paymentsLast24h.volume, 200);
  assert.equal(snapshot.money.revenue.last7Days, 250);
  assert.equal(snapshot.money.revenue.monthToDate, 250);
  assert.equal(snapshot.money.revenue.last30Days, 250);
  assert.equal(snapshot.money.revenue.yearToDate, 330);
  assert.equal(snapshot.ops.openContracts, 3);
  assert.equal(snapshot.ops.deliveriesToday, 1);
  assert.equal(snapshot.ops.returnsDueToday, 1);
  assert.equal(snapshot.sales.openQuotes, 1);
  assert.equal(snapshot.sales.openReservations, 1);
  assert.equal(snapshot.sales.quotesEventWithin14Days, 1);
  const dumped = JSON.stringify(catalog) + JSON.stringify(snapshot);
  assert.equal(dumped.includes("Should Not Rename"), false);
  assert.equal(await liveStore.get("por-snapshot.json"), null);
  assert.deepEqual(await liveStore.get("emails/inbox.json"), { secret: "do-not-touch" });
});

test("validate compares stored counts with the manifest", async () => {
  const testStore = memoryStore();
  const imported = await execute({
    mode: "import",
    dir: DIR,
    target: "test",
    asOf: AS_OF,
    testStore: { store: testStore, label: "memory test" },
  });
  assert.equal(imported.exitCode, 0);
  const validated = await execute({
    mode: "validate",
    dir: DIR,
    target: "test",
    asOf: AS_OF,
    testStore: { store: testStore, label: "memory test" },
  });
  assert.equal(validated.exitCode, 0, formatReport(validated.report));
  assertNoCustomerData(formatReport(validated.report));
  const meta = await testStore.get("por-import/meta.json");
  meta.tables.find((table) => table.table === "ItemFile").fileRows = 1;
  await testStore.set("por-import/meta.json", meta);
  const failed = await execute({
    mode: "validate",
    dir: DIR,
    target: "test",
    asOf: AS_OF,
    testStore: { store: testStore, label: "memory test" },
  });
  assert.equal(failed.exitCode, 1);
  assert.ok(failed.report.problems.some((problem) => problem.code === "MANIFEST"));
});

test("checksum mismatch is a validation error and writes nothing", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "por-export-"));
  const source = await readFile(path.join(DIR, "manifest.json"), "utf8");
  const manifest = JSON.parse(source);
  const item = manifest.tables.find((table) => table.table === "ItemFile");
  item.sha256 = "deadbeef";
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  for (const table of manifest.tables) {
    if (table.table === "ItemFile") continue;
  }
  const { cpSync } = await import("node:fs");
  cpSync(DIR, dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  const testStore = memoryStore();
  const result = await execute({
    mode: "import",
    dir,
    target: "test",
    asOf: AS_OF,
    testStore: { store: testStore, label: "memory test" },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.wrote, false);
  assert.equal(await testStore.get("por-snapshot.json"), null);
  assertNoCustomerData(formatReport(result.report));
});

test("duplicate customer keys collapse instead of duplicating", () => {
  const projected = projectCustomers(
    ["KEY", "Name", "CurrentBalance", "AgeDate"],
    [
      { KEY: "7", Name: "First", CurrentBalance: "10", AgeDate: "2026-12-01" },
      { KEY: "7", Name: "Second", CurrentBalance: "25", AgeDate: "2026-12-01" },
    ],
  );
  assert.equal(projected.rows.length, 1);
  assert.equal(projected.rows[0].currentBalance, 25);
  assert.ok(projected.problems.some((problem) => problem.code === "DUPLICATE_KEY"));
  assert.equal(JSON.stringify(projected.problems).includes("First"), false);
  assert.equal(JSON.stringify(projected.problems).includes("Second"), false);
});

test("sensitive payment columns are not stored", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "por-pay-"));
  const { cpSync } = await import("node:fs");
  cpSync(DIR, dir, { recursive: true });
  const header = "Date,Amount,CNTR,CusKey,CardNumber\n";
  const body = await readFile(path.join(dir, "PaymentFile.csv"), "utf8");
  const lines = body.trimEnd().split("\n");
  const next = [header.trimEnd(), ...lines.slice(1).map((line) => `${line},CARD-REDACT-ME`)].join("\n") + "\n";
  await writeFile(path.join(dir, "PaymentFile.csv"), next);
  const { createHash } = await import("node:crypto");
  const { parseCsv } = await import("./por-import/csv.mjs");
  const buf = await readFile(path.join(dir, "PaymentFile.csv"));
  const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8"));
  const pay = manifest.tables.find((table) => table.table === "PaymentFile");
  pay.sha256 = createHash("sha256").update(buf).digest("hex");
  pay.rows = parseCsv(buf.toString("utf8")).rowCount;
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest));
  const testStore = memoryStore();
  const result = await execute({
    mode: "import",
    dir,
    target: "test",
    asOf: AS_OF,
    testStore: { store: testStore, label: "memory test" },
  });
  assert.equal(result.exitCode, 0, formatReport(result.report));
  const payments = await testStore.get("por-import/payments/0001.json");
  assert.equal(JSON.stringify(payments).includes("CARD-REDACT-ME"), false);
  assert.match(formatReport(result.report), /ignored 1 column/);
});

test("promote copies TEST onto LIVE once and leaves unrelated keys", async () => {
  const testStore = memoryStore();
  const liveStore = memoryStore();
  await liveStore.set("emails/inbox.json", { keep: true });
  const imported = await execute({
    mode: "import",
    dir: DIR,
    target: "test",
    asOf: AS_OF,
    testStore: { store: testStore, label: "memory test" },
  });
  assert.equal(imported.exitCode, 0);
  const refused = await execute({
    mode: "promote",
    target: "live",
    confirmLive: false,
    testStore: { store: testStore, label: "memory test" },
    liveStore: { store: liveStore, label: "memory live" },
  });
  assert.equal(refused.exitCode, 1);
  assert.equal(await liveStore.get("por-snapshot.json"), null);
  const promoted = await execute({
    mode: "promote",
    target: "live",
    confirmLive: true,
    testStore: { store: testStore, label: "memory test" },
    liveStore: { store: liveStore, label: "memory live" },
  });
  assert.equal(promoted.exitCode, 0, formatReport(promoted.report));
  assertNoCustomerData(formatReport(promoted.report));
  const liveCustomers = await liveStore.get("por-import/customers/0001.json");
  assert.equal(liveCustomers.customers.length, 4);
  const again = await execute({
    mode: "promote",
    target: "live",
    confirmLive: true,
    testStore: { store: testStore, label: "memory test" },
    liveStore: { store: liveStore, label: "memory live" },
  });
  assert.equal(again.exitCode, 0, formatReport(again.report));
  assert.equal((await liveStore.get("por-import/customers/0001.json")).customers.length, 4);
  assert.deepEqual(await liveStore.get("emails/inbox.json"), { keep: true });
  assert.equal((await liveStore.get("por-import/meta.json")).promotedAt != null, true);
});

test("live import without --confirm-live writes nothing", async () => {
  const liveStore = memoryStore();
  const result = await execute({
    mode: "import",
    dir: DIR,
    target: "live",
    asOf: AS_OF,
    confirmLive: false,
    liveStore: { store: liveStore, label: "memory live" },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.report.wrote, false);
  assert.equal(await liveStore.get("por-snapshot.json"), null);
});

test("cli dry-run does not print customer data", () => {
  const res = spawnSync(
    process.execPath,
    [
      "scripts/import-por-export.mjs",
      "--dir",
      "fixtures/por-export",
      "--dry-run",
      "--as-of",
      AS_OF,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        UPSTASH_REDIS_REST_URL: "",
        UPSTASH_REDIS_REST_TOKEN: "",
        KV_REST_API_URL: "",
        KV_REST_API_TOKEN: "",
        POR_IMPORT_REDIS_REST_URL: "",
        POR_IMPORT_REDIS_REST_TOKEN: "",
      },
    },
  );
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assertNoCustomerData(res.stdout);
  assert.match(res.stdout, /Wrote: no/);
  assert.match(res.stdout, /customers: 4/);
});

test("canonical rows survive being split one byte at a time", () => {
  const scanner = createCsvScanner({ retain: true });
  const bytes = Buffer.from('CNTR,ITEM,QTY\n5001,"1001",2\r\n');
  for (const byte of bytes) scanner.push(Buffer.from([byte]));
  const parsed = scanner.finish();
  assert.equal(parsed.rowCount, 1);
  assert.equal(parsed.records[0].CNTR, "5001");
  assert.equal(parsed.records[0].ITEM, "1001");
  assert.equal(parsed.records[0].QTY, "2");
});

test("a skipped blob is counted without building one long string", () => {
  const scanner = createCsvScanner({ retain: false });
  const original = Buffer.prototype.toString;
  Buffer.prototype.toString = function patchedToString(...args) {
    if (this.length > 64 * 1024) {
      const error = new Error("string too long");
      error.code = "ERR_STRING_TOO_LONG";
      throw error;
    }
    return original.apply(this, args);
  };
  try {
    scanner.push(Buffer.from('PictureID,Image\n1,"'));
    const chunk = Buffer.alloc(256 * 1024, 0x41);
    chunk[1000] = 0x0a;
    chunk[1001] = 0x2c;
    for (let i = 0; i < 8; i++) scanner.push(chunk);
    scanner.push(Buffer.from('"\n2,"ok"\n'));
    const parsed = scanner.finish();
    assert.equal(parsed.rowCount, 2);
    assert.equal(parsed.records.length, 0);
    assert.equal(parsed.maxRetainedFieldChars, 0);
  } finally {
    Buffer.prototype.toString = original;
  }
});

test("dry-run streams a large non-canonical table", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "por-picture-"));
  const { cpSync } = await import("node:fs");
  cpSync(DIR, dir, { recursive: true });
  const picture = path.join(dir, "ItemPicture.csv");
  const handle = await (await import("node:fs/promises")).open(picture, "w");
  await handle.write("PictureID,Image\n1,\"");
  const chunk = Buffer.alloc(512 * 1024, 0x42);
  chunk[50] = 0x0a;
  chunk[51] = 0x2c;
  for (let i = 0; i < 4; i++) await handle.write(chunk);
  await handle.write("\"\n");
  await handle.close();

  const scannedFirst = await scanCsvFile(picture, { retain: false });
  assert.equal(scannedFirst.rowCount, 1);
  assert.equal(scannedFirst.maxRetainedFieldChars, 0);
  assert.equal(scannedFirst.records.length, 0);

  const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8"));
  manifest.tables.push({
    schema: "dbo",
    table: "ItemPicture",
    file: "ItemPicture.csv",
    rows: 1,
    sha256: scannedFirst.sha256,
  });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify(manifest));

  const result = await execute({
    mode: "dry-run",
    dir,
    target: "test",
    asOf: AS_OF,
    recentDays: 180,
  });
  assert.equal(result.exitCode, 0, formatReport(result.report));
  const report = result.report.tables.find((table) => table.table === "ItemPicture");
  assert.equal(report.action, "skip");
  assert.equal(report.fileRows, 1);
  assert.equal(report.checksum, "ok");
  const text = formatReport(result.report);
  assert.equal(text.includes("BBBB"), false);
  assertNoCustomerData(text);
});

test("manifest uses written_rows and ignores a blank rows field", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "por-manifest-"));
  await writeFile(
    path.join(dir, "manifest.json"),
    JSON.stringify({
      created_at: "2026-12-08T00:00:00Z",
      source: { host: "ENTERPRISE", port: 1433, database: "POR" },
      read_only_enforced: true,
      tables: [
        { table: "ItemFile", status: "exported", source_rows: 100, written_rows: 90 },
        { table: "Empty", status: "Exported", source_rows: 3, written_rows: 0 },
        { table: "Legacy", rows: "", source_rows: 4 },
        { table: "Nope", status: "failed", source_rows: 8, written_rows: 0 },
      ],
    }),
  );
  const manifest = await readManifest(dir);
  const byName = new Map(manifest.entries.map((entry) => [entry.table, entry]));
  assert.equal(manifest.database, "POR");
  assert.equal(manifest.exportedAt, "2026-12-08T00:00:00Z");
  assert.equal(byName.get("ItemFile").rows, 90);
  assert.equal(byName.get("ItemFile").status, "exported");
  assert.equal(byName.get("Empty").rows, 0);
  assert.equal(byName.get("Legacy").rows, 4);
  assert.equal(byName.get("Nope").status, "failed");
  assert.equal(byName.get("Nope").rows, 0);
});

test("real manifest shape does not treat Contract.csv as ContractFile", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "por-real-"));
  const { cpSync } = await import("node:fs");
  const { unlink } = await import("node:fs/promises");
  cpSync(DIR, dir, { recursive: true });
  await unlink(path.join(dir, "ContractFile.csv"));
  await writeFile(
    path.join(dir, "Contract.csv"),
    "Contract,Store,NoDamageWaiver,Instruction,LegalEase\n1,Tulsa,0,Return rinsed flatware,Lease text\n",
  );
  const original = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8"));
  const tables = original.tables
    .filter((table) => table.table !== "ContractFile")
    .map((table) => ({
      table: table.table,
      group: "dbo",
      status: "exported",
      source_rows: table.rows + 10,
      written_rows: table.rows,
      columns_exported: ["KEY"],
    }));
  tables.push({
    table: "Contract",
    group: "settings",
    status: "exported",
    source_rows: 1,
    written_rows: 1,
    columns_exported: ["Contract", "Store", "LegalEase"],
  });
  tables.push({
    table: "SkippedBlob",
    status: "failed",
    source_rows: 10,
    written_rows: 0,
  });
  await writeFile(
    path.join(dir, "manifest.json"),
    JSON.stringify({
      created_at: "2026-12-07T00:00:00Z",
      source: { host: "ENTERPRISE", database: "POR" },
      read_only_enforced: true,
      tables,
    }),
  );

  const testStore = memoryStore();
  const result = await execute({
    mode: "import",
    dir,
    target: "test",
    asOf: AS_OF,
    testStore: { store: testStore, label: "memory test" },
  });
  const text = formatReport(result.report);
  assert.equal(result.exitCode, 0, text);
  assert.equal(text.includes("manifest says 0"), false);
  assert.equal(text.includes("missing required column Status"), false);
  assert.equal(text.includes("ContractFile was not"), false);
  assert.match(text, /Manifest has no checksums/);
  assert.match(text, /status other than exported/);
  const snapshot = await testStore.get("por-snapshot.json");
  assert.equal(snapshot.ops.openContracts, 2);
  assert.equal(snapshot.sales.openQuotes, 1);
  assert.equal(snapshot.sales.openReservations, 1);
  assert.equal(snapshot.sales.quotesEventWithin14Days, 1);
  assert.equal(JSON.stringify(snapshot).includes("Lease text"), false);
});
