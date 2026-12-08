/**
 * RFC 4180 CSV reader that never builds one string for a whole file.
 * Skipped tables (picture blobs, edit logs) only count rows.
 * Callers must not print record values.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

const QUOTE = 0x22;
const COMMA = 0x2c;
const LF = 0x0a;
const CR = 0x0d;
const SPACE = 0x20;
const TAB = 0x09;

export function looksLikeUtf16(buffer) {
  if (!buffer || buffer.length < 2) return false;
  return (
    (buffer[0] === 0xff && buffer[1] === 0xfe) ||
    (buffer[0] === 0xfe && buffer[1] === 0xff)
  );
}

function isAsciiSpace(byte) {
  return byte === SPACE || byte === TAB || byte === CR || byte === LF;
}

function hasNonSpace(buf, from, to) {
  for (let i = from; i < to; i++) {
    if (!isAsciiSpace(buf[i])) return true;
  }
  return false;
}

function nextSpecial(buf, from, end) {
  let best = end;
  for (const code of [QUOTE, COMMA, LF, CR]) {
    const at = buf.indexOf(code, from);
    if (at !== -1 && at < best) best = at;
  }
  return best;
}

/**
 * Incremental CSV scanner. `retain: false` drops cell text (including huge
 * quoted blobs) and only counts data rows.
 */
export function createCsvScanner({ retain = true } = {}) {
  let inQuotes = false;
  let quotePending = false;
  let fieldChunks = [];
  let fieldLen = 0;
  let fieldNonEmpty = false;
  let row = [];
  let rowNonEmpty = false;
  let inRow = false;
  let headerDone = false;
  let headers = [];
  let rowCount = 0;
  const records = [];
  let maxRetainedFieldChars = 0;
  let bomDone = false;
  let pending = Buffer.alloc(0);

  function appendSlice(buf, from, to) {
    if (to <= from) return;
    if (!fieldNonEmpty && hasNonSpace(buf, from, to)) fieldNonEmpty = true;
    if (!retain) return;
    fieldChunks.push(Buffer.from(buf.subarray(from, to)));
    fieldLen += to - from;
  }

  function materializeField() {
    let value = "";
    if (retain && fieldLen > 0) {
      value = Buffer.concat(fieldChunks, fieldLen).toString("utf8");
      if (value.length > maxRetainedFieldChars) maxRetainedFieldChars = value.length;
    } else if (fieldNonEmpty) {
      // Count-only path: a non-space byte already marked the cell.
    }
    fieldChunks = [];
    fieldLen = 0;
    const nonEmpty = retain ? value.trim() !== "" : fieldNonEmpty;
    fieldNonEmpty = false;
    if (nonEmpty) rowNonEmpty = true;
    return value;
  }

  function endRow() {
    const value = materializeField();
    if (!headerDone) {
      if (retain) {
        row.push(value);
        headers = row.map((cell) => cell.trim());
      }
      headerDone = true;
      row = [];
      rowNonEmpty = false;
      inRow = false;
      return;
    }
    if (retain) row.push(value);
    if (rowNonEmpty) {
      rowCount += 1;
      if (retain) {
        const record = {};
        for (let c = 0; c < headers.length; c++) {
          const header = headers[c];
          if (!header) continue;
          record[header] = row[c] ?? "";
        }
        records.push(record);
      }
    }
    row = [];
    rowNonEmpty = false;
    inRow = false;
  }

  function consumeBom(buf) {
    if (
      buf.length >= 3 &&
      buf[0] === 0xef &&
      buf[1] === 0xbb &&
      buf[2] === 0xbf
    ) {
      return buf.subarray(3);
    }
    return buf;
  }

  function scan(buf) {
    let i = 0;
    const end = buf.length;
    while (i < end) {
      if (quotePending) {
        quotePending = false;
        if (buf[i] === QUOTE) {
          inRow = true;
          appendSlice(Buffer.from([QUOTE]), 0, 1);
          i += 1;
          continue;
        }
        inQuotes = false;
      }
      if (inQuotes) {
        const quoteAt = buf.indexOf(QUOTE, i);
        const stop = quoteAt === -1 || quoteAt >= end ? end : quoteAt;
        if (stop > i) {
          inRow = true;
          appendSlice(buf, i, stop);
        }
        if (quoteAt === -1 || quoteAt >= end) return;
        quotePending = true;
        i = quoteAt + 1;
        continue;
      }
      const special = nextSpecial(buf, i, end);
      if (special > i) {
        inRow = true;
        appendSlice(buf, i, special);
      }
      if (special >= end) return;
      const byte = buf[special];
      if (byte === QUOTE) {
        inQuotes = true;
        inRow = true;
        i = special + 1;
        continue;
      }
      if (byte === COMMA) {
        inRow = true;
        const value = materializeField();
        if (retain) row.push(value);
        i = special + 1;
        continue;
      }
      if (byte === CR) {
        i = special + 1;
        continue;
      }
      endRow();
      i = special + 1;
    }
  }

  return {
    push(chunk) {
      if (!chunk || chunk.length === 0) return;
      if (!bomDone) {
        pending = pending.length === 0 ? chunk : Buffer.concat([pending, chunk]);
        if (pending.length < 3) return;
        bomDone = true;
        const rest = consumeBom(pending);
        pending = Buffer.alloc(0);
        if (rest.length) scan(rest);
        return;
      }
      scan(chunk);
    },
    finish() {
      if (!bomDone) {
        bomDone = true;
        if (pending.length) scan(consumeBom(pending));
        pending = Buffer.alloc(0);
      }
      if (quotePending) {
        quotePending = false;
        inQuotes = false;
      }
      if (inRow || fieldLen > 0 || fieldNonEmpty || row.length > 0) endRow();
      return {
        headers,
        records: retain ? records : [],
        rowCount,
        maxRetainedFieldChars,
      };
    },
  };
}

export function parseCsv(text, { retain = true } = {}) {
  const scanner = createCsvScanner({ retain });
  const src = String(text ?? "");
  if (src) scanner.push(Buffer.from(src, "utf8"));
  return scanner.finish();
}

/**
 * Hash and scan a CSV from disk in chunks.
 * Non-retained scans never assemble cell text, so a multi-gigabyte blob is safe.
 */
export function scanCsvFile(filePath, { retain = false } = {}) {
  const hash = createHash("sha256");
  const scanner = createCsvScanner({ retain });
  let utf16 = false;
  let sawChunk = false;

  return new Promise((resolve, reject) => {
    const stream = createReadStream(filePath, { highWaterMark: 256 * 1024 });
    stream.on("data", (chunk) => {
      hash.update(chunk);
      if (!sawChunk) {
        sawChunk = true;
        utf16 = looksLikeUtf16(chunk);
      }
      if (!utf16) scanner.push(chunk);
    });
    stream.on("error", reject);
    stream.on("end", () => {
      const parsed = utf16
        ? { headers: [], records: [], rowCount: null, maxRetainedFieldChars: 0 }
        : scanner.finish();
      resolve({
        sha256: hash.digest("hex"),
        utf16,
        ...parsed,
      });
    });
  });
}
