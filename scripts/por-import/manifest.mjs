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
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const n = Number(String(value ?? "").trim());
  return Number.isFinite(n) ? n : null;
}

function normalizeEntry(raw) {
  const table = String(raw.table ?? raw.Table ?? raw.name ?? "").trim();
  const file = String(raw.file ?? raw.File ?? raw.path ?? "").trim();
  const rows = asNumber(raw.rows ?? raw.rowCount ?? raw.RowCount ?? raw.count);
  const sha = String(raw.sha256 ?? raw.checksum ?? raw.sha ?? raw.Checksum ?? "")
    .trim()
    .toLowerCase();
  return {
    schema: String(raw.schema ?? raw.Schema ?? "dbo").trim() || "dbo",
    table,
    file,
    rows,
    sha256: sha || null,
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
    return {
      entries: tables.map(normalizeEntry).filter((entry) => entry.table),
      problems: [],
      database: parsed.database || parsed.sourceDatabase || "POR",
      exportedAt: parsed.exportedAt || null,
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
