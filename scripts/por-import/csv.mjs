/**
 * RFC 4180 CSV reader. Keeps cell text internal to the importer.
 * Callers must not print record values (customer names, phones, notes).
 */

export function stripBom(text) {
  if (text.charCodeAt(0) === 0xfeff) return text.slice(1);
  return text;
}

export function looksLikeUtf16(buffer) {
  if (!buffer || buffer.length < 2) return false;
  return (
    (buffer[0] === 0xff && buffer[1] === 0xfe) ||
    (buffer[0] === 0xfe && buffer[1] === 0xff)
  );
}

/**
 * Parse CSV text into headers + records.
 * `retain: false` counts data rows and drops cell values (for tables we do not import).
 */
export function parseCsv(text, { retain = true } = {}) {
  const src = stripBom(String(text ?? ""));
  const matrix = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      continue;
    }
    if (c === ",") {
      row.push(field);
      field = "";
      continue;
    }
    if (c === "\r") {
      continue;
    }
    if (c === "\n") {
      row.push(field);
      matrix.push(row);
      row = [];
      field = "";
      continue;
    }
    field += c;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    matrix.push(row);
  }

  while (matrix.length && matrix[matrix.length - 1].every((cell) => cell.trim() === "")) {
    matrix.pop();
  }

  if (matrix.length === 0) {
    return { headers: [], records: [], rowCount: 0 };
  }

  const headers = matrix[0].map((cell) => cell.trim());
  let rowCount = 0;
  const records = [];
  for (let r = 1; r < matrix.length; r++) {
    const cells = matrix[r];
    if (cells.every((cell) => String(cell).trim() === "")) continue;
    rowCount += 1;
    if (!retain) continue;
    const record = {};
    for (let c = 0; c < headers.length; c++) {
      const header = headers[c];
      if (!header) continue;
      record[header] = cells[c] ?? "";
    }
    records.push(record);
  }
  return { headers, records: retain ? records : [], rowCount };
}
