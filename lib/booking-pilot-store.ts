import { PGlite } from "@electric-sql/pglite";
import { mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PILOT_CAPACITY, PILOT_DATES, PILOT_SKU } from "@/lib/booking-pilot";

export const fixtureQuoteIds = ["WEB-1", "WEB-2"] as const;
type QuoteId = (typeof fixtureQuoteIds)[number];
type State = "draft" | "reserved" | "needs_resolution" | "cancelled";
type Resolution = {
  state: Exclude<State,"draft">;
  shortage_now: number | null;
  days_until_first_day: number;
  alternatives: {sku:string; label:string; available:number}[];
};

const store = globalThis as typeof globalThis & { ppPersistentBookingPilot?: Promise<PGlite> };

function ledgerName() {
  const name = process.env.PP_LOCAL_BOOKING_LEDGER || "";
  return /^[a-zA-Z0-9_-]{8,80}$/.test(name) ? name : null;
}
export function hasLocalLedgerName() { return ledgerName() !== null; }

async function initialize() {
  const name = ledgerName();
  if (!name) throw new Error("A local pilot ledger ID is required.");
  // An isolated local fixture directory, not a configurable database URL.
  const root = join(tmpdir(), "party-perfect-quote-pilot-v1", name);
  await mkdir(root,{recursive:true,mode:0o700});
  const db = new PGlite(join(root,"db"));
  try {
    const {rows} = await db.query<{schema_name:string|null}>(
      "SELECT to_regnamespace('quote_desk_stage')::text AS schema_name");
    if (!rows[0]?.schema_name) {
      const sql = await readFile(join(process.cwd(),"staging","booking-pilot","reservation-stage.sql"), "utf8");
      await db.exec(sql);
    }
    await db.query(`INSERT INTO quote_desk_stage.stock VALUES
       ($1, 'Fictional folding chair', $2, 'demo-folding'),
       ('DEMO-RESIN', 'Fictional resin folding chair', 7, 'demo-folding')
       ON CONFLICT (sku) DO NOTHING`,[PILOT_SKU,PILOT_CAPACITY]);
    return db;
  } catch (error) {
    await db.close();
    throw error;
  }
}
function database() {
  return store.ppPersistentBookingPilot ??= initialize().catch(error=>{
    delete store.ppPersistentBookingPilot;
    throw error;
  });
}
export function isFixtureQuote(id:string): id is QuoteId {
  return fixtureQuoteIds.some(value=>value===id);
}
export async function pilotAvailability() {
  const db = await database();
  const result = await db.query<{available:number}>(
    "SELECT quote_desk_stage.availability($1,$2,$3) as available",
    [PILOT_SKU,PILOT_DATES.start,PILOT_DATES.end]);
  return { sku:PILOT_SKU, source:"Fictional persistent Quote Desk pilot", ...PILOT_DATES,
    available:result.rows[0].available, capacity:PILOT_CAPACITY };
}
export async function pilotSnapshot() {
  const db = await database();
  const requests = await db.query<{id:QuoteId; available:number; resolution:Resolution|null}>(
    `SELECT v.id, quote_desk_stage.resolution_snapshot(v.id) as resolution,
      quote_desk_stage.availability($3,$4,$5) as available
      FROM (VALUES ($1::text),($2::text)) v(id)`,
    [...fixtureQuoteIds,PILOT_SKU,PILOT_DATES.start,PILOT_DATES.end]);
  return { sku:PILOT_SKU, source:"Fictional persistent Quote Desk pilot", ...PILOT_DATES,
    capacity:PILOT_CAPACITY, available:requests.rows[0].available, quotes:requests.rows.map(({id,resolution})=>({
      id, quantity:8, status:resolution?.state ?? "draft", resolution,
    }))};
}
export async function changePilotReservation(id: QuoteId, action:"reserve"|"cancel") {
  const db = await database();
  if (action === "cancel") {
    const {rows} = await db.query<{state:State}>(
      "SELECT state FROM quote_desk_stage.reservation_request WHERE quote_id=$1",[id]);
    if (!rows.length) return {status:409, error:"Draft has no reservation request to cancel."};
    await db.query("SELECT quote_desk_stage.cancel_request($1)",[id]);
  } else {
    const {rows} = await db.query<{state:State}>(
      "SELECT state FROM quote_desk_stage.reserve_or_flag($1,$2,$3,$4,8)",
      [id,PILOT_SKU,PILOT_DATES.start,PILOT_DATES.end]);
    if (rows[0].state === "cancelled")
      return {status:409,error:"Cancelled request cannot be reserved again."};
  }
  return {status:200};
}
