import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseCsv } from "./csv.mjs";

export function sha256Buffer(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

export function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function asNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

function firstNumber(...values) {
  for (const value of values) {
    const n = asNumber(value);
    if (n != null) return n;
  }
  return null;
}

function normalizeEntry(raw) {
  const table = String(raw.table ?? raw.Table ?? raw.name ?? "").trim();
  const file = String(raw.file ?? raw.File ?? raw.path ?? "").trim();
  // Real POR export uses written_rows (CSV rows) and source_rows (SQL count).
  // Older manifests use rows. A blank string is not zero.
  const rows = firstNumber(
    raw.written_rows,
    raw.writtenRows,
    raw.WrittenRows,
    raw.rows,
    raw.rowCount,
    raw.RowCount,
    raw.count,
    raw.source_rows,
    raw.sourceRows,
  );
  const sha = String(raw.sha256 ?? raw.checksum ?? raw.sha ?? raw.Checksum ?? "")
    .trim()
    .toLowerCase();
  const status = String(raw.status ?? raw.Status ?? "")
    .trim()
    .toLowerCase();
  return {
    schema: String(raw.schema ?? raw.Schema ?? raw.group ?? "dbo").trim() || "dbo",
    table,
    file,
    rows,
    sha256: sha || null,
    status,
  };
}

export async function readManifest(dir) {
  const jsonPath = path.join(dir, "manifest.json");
  const csvPath = path.join(dir, "manifest.csv");
  try {
    const text = await readFile(jsonPath, "utf8");
    const parsed = JSON.parse(text);
    const tables = Array.isArray(parsed) ? parsed : parsed.tables;
    if (!Array.isArray(tables)) {
      return {
        entries: [],
        problems: [
          {
            level: "error",
            code: "MANIFEST_SHAPE",
            table: "",
            detail: "manifest.json needs a tables array of row counts and checksums.",
          },
        ],
      };
    }
    const entries = tables.map(normalizeEntry).filter((entry) => entry.table);
    await fillFromRowCounts(dir, entries);
    return {
      entries,
      problems: [],
      database:
        parsed.database ||
        parsed.sourceDatabase ||
        parsed.source?.database ||
        "POR",
      exportedAt: parsed.exportedAt || parsed.created_at || null,
    };
  } catch (error) {
    if (error && error.code !== "ENOENT") {
      return {
        entries: [],
        problems: [
          {
            level: "error",
            code: "MANIFEST_UNREADABLE",
            table: "",
            detail: "manifest.json could not be parsed.",
          },
        ],
      };
    }
  }

  try {
    const text = await readFile(csvPath, "utf8");
    const { records } = parseCsv(text);
    return {
      entries: records.map(normalizeEntry).filter((entry) => entry.table),
      problems: [],
      database: "POR",
      exportedAt: null,
    };
  } catch (error) {
    if (error && error.code !== "ENOENT") {
      return {
        entries: [],
        problems: [
          {
            level: "error",
            code: "MANIFEST_UNREADABLE",
            table: "",
            detail: "manifest.csv could not be parsed.",
          },
        ],
      };
    }
  }

  return {
    entries: [],
    problems: [
      {
        level: "error",
        code: "MANIFEST_MISSING",
        table: "",
        detail: "No manifest.json or manifest.csv in the export folder.",
      },
    ],
  };
}

/** Fill missing counts from row_counts.csv (table,status,source_rows,written_rows,match). */
async function fillFromRowCounts(dir, entries) {
  let records = [];
  try {
    const text = await readFile(path.join(dir, "row_counts.csv"), "utf8");
    records = parseCsv(text).records;
  } catch {
    return;
  }
  const byTable = new Map();
  for (const record of records) {
    const entry = normalizeEntry(record);
    if (entry.table) byTable.set(entry.table.toLowerCase(), entry);
  }
  for (const entry of entries) {
    const extra = byTable.get(entry.table.toLowerCase());
    if (!extra) continue;
    if (entry.rows == null && extra.rows != null) entry.rows = extra.rows;
    if (!entry.status && extra.status) entry.status = extra.status;
  }
}
