/**
 * Map POR CSV rows onto the Command Center model.
 * Column names follow por-sync-agent/Sync-PorSnapshot.ps1.
 * Problem text never includes cell values.
 */

const QTY_CAP = 100000;
const RECENT_DAYS_DEFAULT = 180;

const SENSITIVE_HEADERS = new Set([
  "cardnumber",
  "creditcard",
  "ccnumber",
  "pan",
  "cvv",
  "cvc",
  "ssn",
  "socialsecurity",
  "password",
  "passwd",
  "routingnumber",
  "bankaccount",
  "accountnumber",
]);

export function normHeader(header) {
  return String(header ?? "")
    .replace(/^\uFEFF/, "")
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
}

export function isSensitiveHeader(header) {
  const compact = normHeader(header).replace(/[^a-z0-9]/g, "");
  return (
    SENSITIVE_HEADERS.has(compact) ||
    compact.includes("cardnumber") ||
    compact.includes("creditcard") ||
    compact.includes("socialsecurity")
  );
}

function headerIndex(headers) {
  const index = new Map();
  headers.forEach((header, position) => {
    const key = normHeader(header);
    if (key && !index.has(key)) index.set(key, position);
  });
  return index;
}

function columnPresent(headers, aliases) {
  const index = headerIndex(headers);
  return aliases.some((alias) => index.has(alias.toLowerCase()));
}

function cell(record, aliases) {
  for (const alias of aliases) {
    const want = alias.toLowerCase();
    for (const [key, value] of Object.entries(record)) {
      if (normHeader(key) === want) return value;
    }
  }
  return undefined;
}

export function parseNumber(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  const n = Number(text.replace(/[$,]/g, ""));
  return Number.isFinite(n) ? n : null;
}

export function parseBool(value) {
  const text = String(value ?? "")
    .trim()
    .toLowerCase();
  if (!text || text === "0" || text === "false" || text === "no" || text === "n") {
    return false;
  }
  if (text === "1" || text === "true" || text === "yes" || text === "y") return true;
  return null;
}

export function parseDate(value) {
  if (value == null) return null;
  const text = String(value).trim();
  if (!text) return null;
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const us = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (us) {
    const month = us[1].padStart(2, "0");
    const day = us[2].padStart(2, "0");
    return `${us[3]}-${month}-${day}`;
  }
  return null;
}

export function addDays(iso, days) {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function todayInTulsa(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
  }).format(now);
}

export function round2(value) {
  return Math.round((Number(value) || 0) * 100) / 100;
}

export function stockQty(value) {
  const n = parseNumber(value);
  if (n == null || n > QTY_CAP || n < 0) return 0;
  return round2(n);
}

export function isFeeCategory(category) {
  const text = String(category ?? "").toUpperCase();
  return text.startsWith("FEE") || text.startsWith("DISCOUNT");
}

function statusLetter(status) {
  const text = String(status ?? "").trim().toUpperCase();
  return text ? text[0] : "";
}

/** Current quote/reservation/order when ContractFile is not in this database. */
function transactionIsOpen(tx, asOf) {
  if (tx.cancelled || tx.archived) return false;
  const letter = statusLetter(tx.status);
  if (letter !== "R" && letter !== "O" && letter !== "Q") return false;
  const dates = [tx.begDate, tx.delivery, tx.pickup, tx.eventEnd].filter(Boolean);
  if (!dates.length) return true;
  return dates.some((date) => date >= asOf);
}

function problem(level, code, table, detail) {
  return { level, code, table, detail };
}

function countSensitive(headers) {
  return headers.filter((header) => isSensitiveHeader(header)).length;
}

function requireColumns(table, headers, groups, problems) {
  let ok = true;
  for (const group of groups) {
    if (!columnPresent(headers, group.aliases)) {
      problems.push(
        problem(
          "error",
          "MISSING_COLUMN",
          table,
          `${table} is missing required column ${group.label}.`,
        ),
      );
      ok = false;
    }
  }
  return ok;
}

function sensitiveWarning(table, headers, problems) {
  const count = countSensitive(headers);
  if (count > 0) {
    problems.push(
      problem(
        "warning",
        "SENSITIVE_COLUMN",
        table,
        `${table}: ignored ${count} column${count === 1 ? "" : "s"} that look like card, bank, or password fields.`,
      ),
    );
  }
}

const ITEM_ALIASES = {
  key: ["KEY", "ItemKey"],
  name: ["Name", "ItemName"],
  category: ["Category"],
  num: ["NUM", "Num"],
  qty: ["QTY", "Qty"],
  qtyOut: ["QYOT", "QtyOut"],
  rate1: ["RATE1", "Rate1"],
  sell: ["SELL", "Sell"],
  inactive: ["Inactive"],
};

const CUSTOMER_ALIASES = {
  key: ["KEY", "CusKey", "CustKey", "CustomerKey", "CusNo"],
  name: ["Name", "CustName", "CustomerName", "Company", "CompanyName", "BillName"],
  phone: ["Phone", "Phone1", "Tel"],
  email: ["Email", "EMail", "EmailAddress"],
  city: ["City"],
  inactive: ["Inactive"],
  balance: ["CurrentBalance"],
  ageDate: ["AgeDate"],
  qtyOut: ["QtyOut"],
};

const TX_ALIASES = {
  cntr: ["CNTR", "Contract", "ContractNo", "ContractNumber"],
  stat: ["STAT", "Status"],
  delivery: ["DeliveryDate"],
  pickup: ["PickupDate"],
  eventEnd: ["EventEndDate"],
  begDate: ["BegDate", "BeginDate"],
  archived: ["Archived"],
  cancelled: ["Cancelled", "Canceled"],
  customerKey: ["CusKey", "CustKey", "CustomerKey", "Customer", "CUS"],
};

const LINE_ALIASES = {
  cntr: ["CNTR", "Contract", "ContractNo", "ContractNumber"],
  item: ["ITEM", "Item", "NUM", "Num"],
  qty: ["QTY", "Qty"],
  archived: ["Archived"],
};

const PAY_ALIASES = {
  date: ["Date", "PayDate", "PaymentDate"],
  amount: ["Amount"],
  cntr: ["CNTR", "Contract", "ContractNo", "ContractNumber"],
  customerKey: ["CusKey", "CustKey", "CustomerKey", "Customer"],
};

const CONTRACT_ALIASES = {
  cntr: ["CNTR", "Contract", "ContractNo", "ContractNumber", "KEY"],
  status: ["Status", "STAT"],
  begDate: ["BegDate", "BeginDate"],
};

function textOrEmpty(value) {
  return String(value ?? "").trim();
}

export function projectItems(headers, records) {
  const problems = [];
  sensitiveWarning("ItemFile", headers, problems);
  const ok = requireColumns(
    "ItemFile",
    headers,
    [
      { label: "KEY", aliases: ITEM_ALIASES.key },
      { label: "Name", aliases: ITEM_ALIASES.name },
      { label: "Category", aliases: ITEM_ALIASES.category },
      { label: "NUM", aliases: ITEM_ALIASES.num },
      { label: "QTY", aliases: ITEM_ALIASES.qty },
      { label: "QYOT", aliases: ITEM_ALIASES.qtyOut },
    ],
    problems,
  );
  const ratesOk =
    columnPresent(headers, ITEM_ALIASES.rate1) ||
    columnPresent(headers, ITEM_ALIASES.sell);
  if (ok && !ratesOk) {
    problems.push(
      problem(
        "error",
        "MISSING_COLUMN",
        "ItemFile",
        "ItemFile is missing RATE1 and SELL.",
      ),
    );
  }
  if (!ok || !ratesOk) return { rows: [], problems };

  let blankNames = 0;
  let badQty = 0;
  let missingRate = 0;
  const seen = new Map();
  records.forEach((record, index) => {
    const key = textOrEmpty(cell(record, ITEM_ALIASES.key));
    const name = textOrEmpty(cell(record, ITEM_ALIASES.name));
    if (!name) {
      blankNames += 1;
      return;
    }
    const rawQty = parseNumber(cell(record, ITEM_ALIASES.qty));
    const rawOut = parseNumber(cell(record, ITEM_ALIASES.qtyOut));
    if ((rawQty != null && rawQty > QTY_CAP) || (rawOut != null && rawOut > QTY_CAP)) {
      badQty += 1;
    }
    const rate1 = parseNumber(cell(record, ITEM_ALIASES.rate1));
    const sell = parseNumber(cell(record, ITEM_ALIASES.sell));
    const rate = rate1 != null ? rate1 : sell != null ? sell : 0;
    if (rate1 == null && sell == null) missingRate += 1;
    const inactive = parseBool(cell(record, ITEM_ALIASES.inactive)) === true;
    const row = {
      row: index + 2,
      key: key || `row-${index + 2}`,
      name,
      category: textOrEmpty(cell(record, ITEM_ALIASES.category)) || "Uncategorized",
      num: textOrEmpty(cell(record, ITEM_ALIASES.num)),
      qty: stockQty(rawQty),
      qtyOut: stockQty(rawOut),
      rate: round2(rate),
      inactive,
    };
    seen.set(row.key, row);
  });
  const collapsed = records.filter((record) => textOrEmpty(cell(record, ITEM_ALIASES.name))).length;
  const unique = [...seen.values()];
  const dupes = collapsed - unique.length;
  if (dupes > 0) {
    problems.push(
      problem(
        "warning",
        "DUPLICATE_KEY",
        "ItemFile",
        `ItemFile: collapsed ${dupes} duplicate KEY values (last row kept).`,
      ),
    );
  }
  if (blankNames > 0) {
    problems.push(
      problem(
        "warning",
        "BLANK_NAME",
        "ItemFile",
        `ItemFile: skipped ${blankNames} rows with a blank Name.`,
      ),
    );
  }
  if (badQty > 0) {
    problems.push(
      problem(
        "warning",
        "QTY_CAPPED",
        "ItemFile",
        `ItemFile: ${badQty} rows had QTY or QYOT over ${QTY_CAP}; those quantities were stored as 0.`,
      ),
    );
  }
  if (missingRate > 0) {
    problems.push(
      problem(
        "warning",
        "MISSING_RATE",
        "ItemFile",
        `ItemFile: ${missingRate} rows have no RATE1 or SELL; rate stored as 0.`,
      ),
    );
  }
  return { rows: unique, problems };
}

export function projectCustomers(headers, records) {
  const problems = [];
  sensitiveWarning("CustomerFile", headers, problems);
  const ok = requireColumns(
    "CustomerFile",
    headers,
    [
      { label: "CurrentBalance", aliases: CUSTOMER_ALIASES.balance },
      { label: "AgeDate", aliases: CUSTOMER_ALIASES.ageDate },
    ],
    problems,
  );
  if (!columnPresent(headers, CUSTOMER_ALIASES.key)) {
    problems.push(
      problem(
        "warning",
        "MISSING_KEY",
        "CustomerFile",
        "CustomerFile has no KEY column; row numbers are used as ids.",
      ),
    );
  }
  if (!ok) return { rows: [], problems };

  const seen = new Map();
  let badDates = 0;
  let named = 0;
  records.forEach((record, index) => {
    const key = textOrEmpty(cell(record, CUSTOMER_ALIASES.key)) || `row-${index + 2}`;
    const ageRaw = cell(record, CUSTOMER_ALIASES.ageDate);
    const ageDate = parseDate(ageRaw);
    if (textOrEmpty(ageRaw) && !ageDate) badDates += 1;
    const name = textOrEmpty(cell(record, CUSTOMER_ALIASES.name));
    if (name) named += 1;
    const balance = parseNumber(cell(record, CUSTOMER_ALIASES.balance));
    seen.set(key, {
      row: index + 2,
      id: key,
      name: name || `Customer ${key}`,
      phone: textOrEmpty(cell(record, CUSTOMER_ALIASES.phone)),
      email: textOrEmpty(cell(record, CUSTOMER_ALIASES.email)),
      city: textOrEmpty(cell(record, CUSTOMER_ALIASES.city)),
      inactive: parseBool(cell(record, CUSTOMER_ALIASES.inactive)) === true,
      currentBalance: round2(balance ?? 0),
      ageDate,
      qtyOut: stockQty(cell(record, CUSTOMER_ALIASES.qtyOut)),
    });
  });
  const dupes = records.length - seen.size;
  if (dupes > 0) {
    problems.push(
      problem(
        "warning",
        "DUPLICATE_KEY",
        "CustomerFile",
        `CustomerFile: collapsed ${dupes} duplicate KEY values (last row kept).`,
      ),
    );
  }
  if (badDates > 0) {
    problems.push(
      problem(
        "warning",
        "BAD_DATE",
        "CustomerFile",
        `CustomerFile: ${badDates} rows have an unreadable AgeDate.`,
      ),
    );
  }
  if (named === 0 && records.length > 0) {
    problems.push(
      problem(
        "warning",
        "NO_NAME_COLUMN",
        "CustomerFile",
        "CustomerFile has no name column the importer recognizes. Spot-check will show customer numbers only.",
      ),
    );
  }
  return { rows: [...seen.values()], problems };
}

export function projectTransactions(headers, records) {
  const problems = [];
  sensitiveWarning("Transactions", headers, problems);
  const ok = requireColumns(
    "Transactions",
    headers,
    [
      { label: "CNTR", aliases: TX_ALIASES.cntr },
      { label: "STAT", aliases: TX_ALIASES.stat },
      { label: "DeliveryDate", aliases: TX_ALIASES.delivery },
      { label: "PickupDate", aliases: TX_ALIASES.pickup },
    ],
    problems,
  );
  if (!ok) return { rows: [], problems };
  const seen = new Map();
  let badDates = 0;
  records.forEach((record, index) => {
    const cntr = textOrEmpty(cell(record, TX_ALIASES.cntr));
    if (!cntr) return;
    const deliveryRaw = cell(record, TX_ALIASES.delivery);
    const pickupRaw = cell(record, TX_ALIASES.pickup);
    const endRaw = cell(record, TX_ALIASES.eventEnd);
    const delivery = parseDate(deliveryRaw);
    const pickup = parseDate(pickupRaw);
    const eventEnd = parseDate(endRaw);
    const begDate = parseDate(cell(record, TX_ALIASES.begDate));
    if (
      (textOrEmpty(deliveryRaw) && !delivery) ||
      (textOrEmpty(pickupRaw) && !pickup) ||
      (textOrEmpty(endRaw) && !eventEnd)
    ) {
      badDates += 1;
    }
    seen.set(cntr, {
      row: index + 2,
      contractNumber: cntr,
      status: textOrEmpty(cell(record, TX_ALIASES.stat)).toUpperCase(),
      delivery,
      pickup,
      eventEnd,
      begDate,
      archived: parseBool(cell(record, TX_ALIASES.archived)) === true,
      cancelled: parseBool(cell(record, TX_ALIASES.cancelled)) === true,
      customerId: textOrEmpty(cell(record, TX_ALIASES.customerKey)),
    });
  });
  const dupes = records.filter((record) => textOrEmpty(cell(record, TX_ALIASES.cntr))).length - seen.size;
  if (dupes > 0) {
    problems.push(
      problem(
        "warning",
        "DUPLICATE_KEY",
        "Transactions",
        `Transactions: collapsed ${dupes} duplicate CNTR values (last row kept).`,
      ),
    );
  }
  if (badDates > 0) {
    problems.push(
      problem(
        "warning",
        "BAD_DATE",
        "Transactions",
        `Transactions: ${badDates} rows have an unreadable date.`,
      ),
    );
  }
  return { rows: [...seen.values()], problems };
}

export function projectLines(headers, records) {
  const problems = [];
  sensitiveWarning("TransactionItems", headers, problems);
  const ok = requireColumns(
    "TransactionItems",
    headers,
    [
      { label: "CNTR", aliases: LINE_ALIASES.cntr },
      { label: "ITEM", aliases: LINE_ALIASES.item },
      { label: "QTY", aliases: LINE_ALIASES.qty },
    ],
    problems,
  );
  if (!ok) return { rows: [], problems };
  const rows = [];
  let badQty = 0;
  records.forEach((record, index) => {
    const qtyRaw = parseNumber(cell(record, LINE_ALIASES.qty));
    if (qtyRaw != null && (qtyRaw > QTY_CAP || qtyRaw < 1)) badQty += 1;
    rows.push({
      row: index + 2,
      contractNumber: textOrEmpty(cell(record, LINE_ALIASES.cntr)),
      itemKey: textOrEmpty(cell(record, LINE_ALIASES.item)),
      qty: stockQty(qtyRaw),
      qtyRaw,
      archived: parseBool(cell(record, LINE_ALIASES.archived)) === true,
    });
  });
  if (badQty > 0) {
    problems.push(
      problem(
        "warning",
        "QTY_RANGE",
        "TransactionItems",
        `TransactionItems: ${badQty} rows are outside qty 1–${QTY_CAP} and were left off reservation holds.`,
      ),
    );
  }
  return { rows, problems };
}

export function projectPayments(headers, records) {
  const problems = [];
  sensitiveWarning("PaymentFile", headers, problems);
  const ok = requireColumns(
    "PaymentFile",
    headers,
    [
      { label: "Date", aliases: PAY_ALIASES.date },
      { label: "Amount", aliases: PAY_ALIASES.amount },
    ],
    problems,
  );
  if (!ok) return { rows: [], problems };
  const rows = [];
  let badDates = 0;
  let badAmounts = 0;
  records.forEach((record, index) => {
    const rawDate = cell(record, PAY_ALIASES.date);
    const date = parseDate(rawDate);
    if (!date) badDates += 1;
    const amount = parseNumber(cell(record, PAY_ALIASES.amount));
    if (amount == null) badAmounts += 1;
    rows.push({
      row: index + 2,
      id: `pay-${index + 2}`,
      date,
      amount: round2(amount ?? 0),
      contractNumber: textOrEmpty(cell(record, PAY_ALIASES.cntr)),
      customerId: textOrEmpty(cell(record, PAY_ALIASES.customerKey)),
    });
  });
  if (badDates > 0) {
    problems.push(
      problem(
        "warning",
        "BAD_DATE",
        "PaymentFile",
        `PaymentFile: ${badDates} rows have an unreadable Date and were left out of totals.`,
      ),
    );
  }
  if (badAmounts > 0) {
    problems.push(
      problem(
        "warning",
        "BAD_AMOUNT",
        "PaymentFile",
        `PaymentFile: ${badAmounts} rows have an unreadable Amount and were counted as 0.`,
      ),
    );
  }
  return { rows, problems };
}

export function projectContracts(headers, records) {
  const problems = [];
  if (!headers.length && records.length === 0) return { rows: [], problems, present: false };
  sensitiveWarning("ContractFile", headers, problems);
  const ok = requireColumns(
    "ContractFile",
    headers,
    [{ label: "Status", aliases: CONTRACT_ALIASES.status }],
    problems,
  );
  if (!columnPresent(headers, CONTRACT_ALIASES.begDate)) {
    problems.push(
      problem(
        "warning",
        "MISSING_COLUMN",
        "ContractFile",
        "ContractFile has no BegDate column; quotes-within-14-days will be 0.",
      ),
    );
  }
  if (!ok) return { rows: [], problems, present: true };
  const rows = records.map((record, index) => ({
    row: index + 2,
    contractNumber: textOrEmpty(cell(record, CONTRACT_ALIASES.cntr)),
    status: textOrEmpty(cell(record, CONTRACT_ALIASES.status)).toUpperCase(),
    begDate: parseDate(cell(record, CONTRACT_ALIASES.begDate)),
  }));
  return { rows, problems, present: true };
}

function isServiceItem(item) {
  const name = item.name.toLowerCase();
  const category = item.category.toLowerCase();
  return (
    name.includes("delivery") ||
    name.includes("pick up") ||
    name.includes("pickup") ||
    name.includes("linen bag") ||
    name.includes("room flip") ||
    name.includes("flip") ||
    name.includes("labor") ||
    name.includes("convenience") ||
    category.includes("service") ||
    category.includes("fee") ||
    category.includes("labor")
  );
}

function itemStatus(qty, available, qtyOut) {
  if (available <= 0 && qtyOut > 0) return "reserved";
  if (available / Math.max(qty, 1) < 0.25) return "maintenance";
  return "available";
}

function inWindow(date, start, end) {
  return Boolean(date) && date >= start && date <= end;
}

/**
 * @param {object} input projected tables + asOf
 */
export function buildModel(input) {
  const asOf = input.asOf;
  const recentDays = input.recentDays || RECENT_DAYS_DEFAULT;
  const problems = [...(input.problems || [])];
  const items = input.items || [];
  const customers = input.customers || [];
  const transactions = input.transactions || [];
  const lines = input.lines || [];
  const payments = input.payments || [];
  const contracts = input.contracts || [];
  const contractFilePresent = input.contractFilePresent !== false;

  const activeItems = items.filter((item) => !item.inactive && item.name);
  const catalog = activeItems.map((item) => {
    const available = round2(Math.max(0, item.qty - item.qtyOut));
    return {
      sku: item.key,
      name: item.name,
      categoryCode: item.category,
      category: item.category,
      num: item.num,
      ratePerDay: item.rate,
      qty: item.qty,
      available,
      qtyOut: item.qtyOut,
    };
  });

  const byNum = new Map();
  const bySku = new Map();
  for (const item of catalog) {
    if (item.num) byNum.set(item.num, item);
    bySku.set(item.sku, item);
  }
  function lineName(itemKey) {
    return byNum.get(itemKey)?.name || bySku.get(itemKey)?.name || "";
  }

  const rentable = catalog.filter((item) => !isFeeCategory(item.category));
  const totalQuantity = round2(rentable.reduce((sum, item) => sum + item.qty, 0));
  const outQuantity = round2(rentable.reduce((sum, item) => sum + item.qtyOut, 0));
  const availableQuantity = round2(Math.max(0, totalQuantity - outQuantity));

  const categoryMap = new Map();
  for (const item of rentable) {
    const current = categoryMap.get(item.category) || {
      name: item.category,
      itemCount: 0,
      quantity: 0,
      available: 0,
    };
    current.itemCount += 1;
    current.quantity = round2(current.quantity + item.qty);
    current.available = round2(current.available + item.available);
    categoryMap.set(item.category, current);
  }
  const categories = [...categoryMap.values()]
    .sort((a, b) => b.itemCount - a.itemCount || a.name.localeCompare(b.name))
    .slice(0, 165);

  const snapshotItems = [...rentable]
    .sort((a, b) => b.qtyOut - a.qtyOut || a.name.localeCompare(b.name))
    .slice(0, 300)
    .map((item) => ({
      id: `por-item-${item.sku}`,
      name: item.name,
      category: item.category,
      quantity: item.qty,
      available: item.available,
      pricePerDay: item.ratePerDay,
      status: itemStatus(item.qty, item.available, item.qtyOut),
      notes: "Imported from Point of Rental export (read-only)",
    }));

  const serviceItems = catalog
    .filter((item) => isServiceItem(item))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 40)
    .map((item) => ({
      id: `por-svc-${item.sku}`,
      name: item.name,
      category: item.category,
      quantity: item.qty,
      available: item.available,
      pricePerDay: item.ratePerDay,
      kind: "service",
    }));

  const catalogItems = [...catalog]
    .sort((a, b) => a.category.localeCompare(b.category) || a.name.localeCompare(b.name))
    .slice(0, 300)
    .map((item) => ({
      id: `por-cat-${item.sku}`,
      name: item.name,
      category: item.category,
      quantity: item.qty,
      available: item.available,
      pricePerDay: item.ratePerDay,
      kind: "product",
    }));

  const customerById = new Map(customers.map((customer) => [customer.id, customer]));
  const recentStart = addDays(asOf, -recentDays);
  const linesByContract = new Map();
  for (const line of lines) {
    if (!line.contractNumber) continue;
    const list = linesByContract.get(line.contractNumber) || [];
    list.push(line);
    linesByContract.set(line.contractNumber, list);
  }

  let skippedCancelled = 0;
  let skippedOutside = 0;
  let missingDelivery = 0;
  const orders = [];
  const reservations = [];

  for (const tx of transactions) {
    if (tx.cancelled) {
      skippedCancelled += 1;
      continue;
    }
    const letter = statusLetter(tx.status);
    const openStatus = letter === "R" || letter === "O" || letter === "Q";
    const upcoming =
      !tx.archived &&
      openStatus &&
      (tx.pickup == null || tx.pickup >= asOf);
    const recent =
      inWindow(tx.delivery, recentStart, addDays(asOf, -1)) ||
      inWindow(tx.pickup, recentStart, addDays(asOf, -1)) ||
      inWindow(tx.eventEnd, recentStart, addDays(asOf, -1));
    let window = null;
    if (upcoming) window = "upcoming";
    else if (recent) window = "recent";
    if (!window) {
      skippedOutside += 1;
      continue;
    }
    const attached = (linesByContract.get(tx.contractNumber) || []).filter(
      (line) => !line.archived,
    );
    const orderLines = attached.map((line) => ({
      itemKey: line.itemKey,
      qty: line.qty,
      itemName: lineName(line.itemKey),
    }));
    const delivery = tx.delivery || tx.eventEnd || null;
    if (window === "upcoming" && !delivery) missingDelivery += 1;
    const customer = customerById.get(tx.customerId);
    orders.push({
      contractNumber: tx.contractNumber,
      status: tx.status,
      firm: letter === "R" || letter === "O",
      window,
      delivery: tx.delivery,
      pickup: tx.pickup,
      eventEnd: tx.eventEnd,
      customerId: tx.customerId,
      customerName: customer?.name || "",
      lines: orderLines,
    });
    if (window === "upcoming" && delivery) {
      for (const line of attached) {
        const qtyOk = line.qtyRaw != null && line.qtyRaw >= 1 && line.qtyRaw <= QTY_CAP;
        if (!qtyOk || !line.itemKey) continue;
        reservations.push({
          itemKey: line.itemKey,
          qty: round2(line.qtyRaw),
          delivery,
          pickup: tx.pickup || delivery,
          status: tx.status,
          firm: letter === "R" || letter === "O",
        });
      }
    }
  }

  if (missingDelivery > 0) {
    problems.push(
      problem(
        "warning",
        "MISSING_DELIVERY",
        "Transactions",
        `Transactions: ${missingDelivery} upcoming contracts have no DeliveryDate or EventEndDate, so they are not availability holds.`,
      ),
    );
  }

  const aging = {
    current: 0,
    days30: 0,
    days60: 0,
    days90: 0,
    days120Plus: 0,
  };
  let arOpenBalance = 0;
  let arCustomerCount = 0;
  for (const customer of customers) {
    if (customer.inactive || customer.currentBalance <= 0) continue;
    arCustomerCount += 1;
    arOpenBalance = round2(arOpenBalance + customer.currentBalance);
    const bucket = agingBucket(customer.ageDate, asOf);
    aging[bucket] = round2(aging[bucket] + customer.currentBalance);
  }

  const datedPayments = payments.filter((payment) => payment.date);
  function sumPayments(predicate) {
    return round2(
      datedPayments.reduce(
        (sum, payment) => (predicate(payment) ? sum + payment.amount : sum),
        0,
      ),
    );
  }
  const dayStart = asOf;
  const paymentsToday = datedPayments.filter((payment) => payment.date === dayStart);
  const revenue = {
    last7Days: sumPayments((payment) => payment.date >= addDays(asOf, -7) && payment.date <= asOf),
    monthToDate: sumPayments(
      (payment) => payment.date >= `${asOf.slice(0, 7)}-01` && payment.date <= asOf,
    ),
    last30Days: sumPayments((payment) => payment.date >= addDays(asOf, -30) && payment.date <= asOf),
    yearToDate: sumPayments(
      (payment) => payment.date >= `${asOf.slice(0, 4)}-01-01` && payment.date <= asOf,
    ),
  };

  let openContracts = 0;
  let openQuotes = 0;
  let openReservations = 0;
  let quotesEventWithin14Days = 0;
  const horizon = addDays(asOf, 14);
  if (contractFilePresent) {
    for (const contract of contracts) {
      const letter = statusLetter(contract.status);
      if (letter === "R" || letter === "O") openContracts += 1;
      if (letter === "Q") openQuotes += 1;
      if (letter === "R") openReservations += 1;
      if (
        letter === "Q" &&
        contract.begDate &&
        contract.begDate >= asOf &&
        contract.begDate <= horizon
      ) {
        quotesEventWithin14Days += 1;
      }
    }
  } else {
    // This POR database has no ContractFile. Contract.csv is legal text, not jobs.
    // Current pipeline comes from Transactions: not archived, not cancelled, and
    // still open on or after the as-of date. BegDate, else delivery, else event end.
    for (const tx of transactions) {
      if (!transactionIsOpen(tx, asOf)) continue;
      const letter = statusLetter(tx.status);
      if (letter === "R" || letter === "O") openContracts += 1;
      if (letter === "Q") openQuotes += 1;
      if (letter === "R") openReservations += 1;
      const begin = tx.begDate || tx.delivery || tx.eventEnd;
      if (letter === "Q" && begin && begin >= asOf && begin <= horizon) {
        quotesEventWithin14Days += 1;
      }
    }
  }

  const deliveriesToday = transactions.filter(
    (tx) => !tx.archived && !tx.cancelled && tx.delivery === asOf,
  ).length;
  const returnsDueToday = transactions.filter(
    (tx) => !tx.archived && !tx.cancelled && tx.pickup === asOf,
  ).length;

  const yearAgo = addDays(asOf, -365);
  const importedContractNumbers = new Set(orders.map((order) => order.contractNumber));
  const storedPayments = datedPayments.filter(
    (payment) =>
      payment.date >= yearAgo ||
      (payment.contractNumber && importedContractNumbers.has(payment.contractNumber)),
  );

  const syncedAt = input.syncedAt || new Date().toISOString();
  const snapshot = {
    version: 1,
    syncedAt,
    sourceHost: "POR-CSV-IMPORT",
    sourceDatabase: "POR",
    inventory: {
      totalItems: rentable.length,
      totalQuantity,
      availableQuantity,
      outQuantity,
      categories,
      items: snapshotItems,
    },
    money: {
      arOpenBalance,
      arCustomerCount,
      aging,
      paymentsLast24h: {
        count: paymentsToday.length,
        volume: round2(paymentsToday.reduce((sum, payment) => sum + payment.amount, 0)),
      },
      revenue,
    },
    ops: {
      openContracts,
      deliveriesToday,
      returnsDueToday,
    },
    sales: {
      openQuotes,
      openReservations,
      quotesEventWithin14Days,
      serviceItems,
      catalogItems,
    },
  };

  const catalogState = {
    source: "POR CSV import ItemFile",
    syncedAt,
    activeItems: catalog.length,
    items: catalog.map((item) => ({
      sku: item.sku,
      name: item.name,
      categoryCode: item.categoryCode,
      category: item.category,
      num: item.num,
      ratePerDay: item.ratePerDay,
      qty: item.qty,
      available: item.available,
    })),
  };

  const reservationState = {
    source: "POR CSV import Transactions+TransactionItems",
    syncedAt,
    reservations,
  };

  const counts = {
    customers: customers.length,
    activeItems: catalog.length,
    rentableItems: rentable.length,
    categories: categories.length,
    orders: orders.length,
    ordersUpcoming: orders.filter((order) => order.window === "upcoming").length,
    ordersRecent: orders.filter((order) => order.window === "recent").length,
    orderLines: orders.reduce((sum, order) => sum + order.lines.length, 0),
    reservations: reservations.length,
    paymentsStored: storedPayments.length,
    paymentsSource: payments.length,
    ordersSkippedCancelled: skippedCancelled,
    ordersSkippedOutsideWindow: skippedOutside,
    arCustomerCount,
  };

  return {
    problems,
    counts,
    customers,
    orders,
    payments: storedPayments,
    categories,
    snapshot,
    catalogState,
    reservationState,
    skipped: {
      cancelled: skippedCancelled,
      outsideWindow: skippedOutside,
    },
  };
}

function agingBucket(ageDate, asOf) {
  if (!ageDate || ageDate >= addDays(asOf, -30)) return "current";
  if (ageDate >= addDays(asOf, -60)) return "days30";
  if (ageDate >= addDays(asOf, -90)) return "days60";
  if (ageDate >= addDays(asOf, -120)) return "days90";
  return "days120Plus";
}

export function buildReview(model) {
  const customers = [...model.customers]
    .sort(
      (a, b) =>
        Math.abs(b.currentBalance) - Math.abs(a.currentBalance) ||
        a.name.localeCompare(b.name),
    )
    .slice(0, 200)
    .map((customer) => ({
      id: customer.id,
      name: customer.name,
      phone: customer.phone,
      email: customer.email,
      city: customer.city,
      inactive: customer.inactive,
      balance: customer.currentBalance,
    }));
  const orders = [...model.orders]
    .sort((a, b) => {
      if (a.window !== b.window) return a.window === "upcoming" ? -1 : 1;
      return (b.delivery || "").localeCompare(a.delivery || "");
    })
    .slice(0, 200);
  const payments = [...model.payments]
    .sort((a, b) => (b.date || "").localeCompare(a.date || ""))
    .slice(0, 100)
    .map((payment) => ({
      id: payment.id,
      date: payment.date,
      amount: payment.amount,
      contractNumber: payment.contractNumber,
      customerId: payment.customerId,
    }));
  return {
    version: 1,
    categories: model.categories,
    customers,
    orders,
    payments,
    customerTotal: model.customers.length,
    orderTotal: model.orders.length,
    paymentTotal: model.payments.length,
  };
}
