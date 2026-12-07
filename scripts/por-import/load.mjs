import { access, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { looksLikeUtf16, parseCsv } from "./csv.mjs";
import { readManifest, sha256Buffer } from "./manifest.mjs";

const PREFERRED = {
  ItemFile: "ItemFile",
  CustomerFile: "CustomerFile",
  Transactions: "Transactions",
  TransactionItems: "TransactionItems",
  PaymentFile: "PaymentFile",
  ContractFile: "ContractFile",
};

const CANONICAL = {
  itemfile: "ItemFile",
  item: "ItemFile",
  customerfile: "CustomerFile",
  customer: "CustomerFile",
  customers: "CustomerFile",
  transactions: "Transactions",
  transaction: "Transactions",
  transactionitems: "TransactionItems",
  transactionitem: "TransactionItems",
  paymentfile: "PaymentFile",
  payments: "PaymentFile",
  payment: "PaymentFile",
  contractfile: "ContractFile",
  contracts: "ContractFile",
  contract: "ContractFile",
};

const REQUIRED = ["ItemFile", "CustomerFile", "Transactions", "TransactionItems", "PaymentFile"];

function problem(level, code, table, detail) {
  return { level, code, table, detail };
}

export function canonicalTable(name) {
  const key = String(name ?? "")
    .trim()
    .toLowerCase()
    .replace(/^dbo[._]/, "");
  return CANONICAL[key] || null;
}

function resolveFile(dir, entry) {
  const raw = String(entry.file || "").trim();
  if (raw) {
    const normalized = raw.replace(/\\/g, "/");
    return path.resolve(dir, normalized);
  }
  const table = entry.table;
  return path.resolve(dir, `${table}.csv`);
}

async function fileExists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

export async function loadExport(dir) {
  const manifest = await readManifest(dir);
  const problems = [...manifest.problems];
  const fileReports = [];
  const tables = {
    ItemFile: null,
    CustomerFile: null,
    Transactions: null,
    TransactionItems: null,
    PaymentFile: null,
    ContractFile: null,
  };

  if (problems.some((item) => item.level === "error")) {
    return { problems, fileReports, tables, database: "POR" };
  }

  const grouped = new Map();
  for (const entry of manifest.entries) {
    const canonical = canonicalTable(entry.table);
    if (!canonical) {
      grouped.set(`skip:${entry.table}`, { canonical: null, entry, label: entry.table });
      continue;
    }
    const current = grouped.get(canonical);
    if (!current) {
      grouped.set(canonical, { canonical, entry, label: canonical });
      continue;
    }
    const currentPreferred = current.entry.table.toLowerCase() === PREFERRED[canonical].toLowerCase();
    const nextPreferred = entry.table.toLowerCase() === PREFERRED[canonical].toLowerCase();
    if (nextPreferred && !currentPreferred) {
      problems.push(
        problem(
          "warning",
          "DUPLICATE_TABLE",
          canonical,
          `${current.entry.table} ignored because ${entry.table} is the table Command Center reads.`,
        ),
      );
      grouped.set(canonical, { canonical, entry, label: canonical });
    } else {
      problems.push(
        problem(
          "warning",
          "DUPLICATE_TABLE",
          canonical,
          `${entry.table} ignored because ${current.entry.table} is already mapped.`,
        ),
      );
    }
  }

  const listedFiles = new Set();
  for (const group of grouped.values()) {
    const filePath = resolveFile(dir, group.entry);
    listedFiles.add(path.basename(filePath).toLowerCase());
    const label = group.label;
    const exists = await fileExists(filePath);
    if (!exists) {
      problems.push(
        problem("error", "FILE_MISSING", label, `${label}: manifest file is not in the export folder.`),
      );
      fileReports.push({
        table: label,
        action: group.canonical ? "load" : "skip",
        fileRows: null,
        manifestRows: group.entry.rows,
        checksum: "missing-file",
      });
      continue;
    }

    const buffer = await readFile(filePath);
    if (looksLikeUtf16(buffer)) {
      problems.push(
        problem(
          "error",
          "ENCODING",
          label,
          `${label}: file looks like UTF-16. Export CSV as UTF-8.`,
        ),
      );
      fileReports.push({
        table: label,
        action: group.canonical ? "load" : "skip",
        fileRows: null,
        manifestRows: group.entry.rows,
        checksum: "bad-encoding",
      });
      continue;
    }

    let checksum = "absent";
    if (group.entry.sha256) {
      const actual = sha256Buffer(buffer);
      checksum = actual === group.entry.sha256 ? "ok" : "mismatch";
      if (checksum === "mismatch") {
        problems.push(
          problem(
            "error",
            "CHECKSUM",
            label,
            `${label}: file checksum does not match the manifest.`,
          ),
        );
      }
    } else {
      problems.push(
        problem(
          "warning",
          "CHECKSUM_ABSENT",
          label,
          `${label}: manifest has no checksum; row count was still checked.`,
        ),
      );
    }

    const retain = Boolean(group.canonical);
    const parsed = parseCsv(buffer.toString("utf8"), { retain });
    const fileRows = parsed.rowCount;
    if (group.entry.rows == null) {
      problems.push(
        problem("error", "MANIFEST_ROWS", label, `${label}: manifest is missing a row count.`),
      );
    } else if (fileRows !== group.entry.rows) {
      problems.push(
        problem(
          "error",
          "ROW_COUNT",
          label,
          `${label}: file has ${fileRows} data rows; manifest says ${group.entry.rows}.`,
        ),
      );
    }

    fileReports.push({
      table: label,
      action: retain ? "load" : "skip",
      fileRows,
      manifestRows: group.entry.rows,
      checksum,
    });

    if (retain) {
      tables[group.canonical] = { headers: parsed.headers, records: parsed.records };
    }
  }

  for (const table of REQUIRED) {
    if (!tables[table]) {
      const already = problems.some(
        (item) => item.table === table && (item.code === "FILE_MISSING" || item.code === "ROW_COUNT" || item.code === "CHECKSUM" || item.code === "ENCODING"),
      );
      if (!already) {
        problems.push(
          problem(
            "error",
            "TABLE_MISSING",
            table,
            `${table} is not in the manifest. Command Center needs this table.`,
          ),
        );
      }
    }
  }

  let extraCsv = 0;
  try {
    const names = await readdir(dir);
    for (const name of names) {
      if (!name.toLowerCase().endsWith(".csv")) continue;
      if (name.toLowerCase() === "manifest.csv") continue;
      if (!listedFiles.has(name.toLowerCase())) extraCsv += 1;
    }
  } catch {
    problems.push(
      problem("error", "DIR_UNREADABLE", "", "Export folder could not be read."),
    );
  }
  if (extraCsv > 0) {
    problems.push(
      problem(
        "warning",
        "EXTRA_FILES",
        "",
        `${extraCsv} CSV files are not listed in the manifest and were not read.`,
      ),
    );
  }

  return {
    problems,
    fileReports,
    tables,
    database: manifest.database || "POR",
  };
}
