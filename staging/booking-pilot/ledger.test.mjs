import { PGlite } from "@electric-sql/pglite";
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const migration = await readFile(new URL("./reservation-stage.sql", import.meta.url), "utf8");
const first="2030-01-15", pickup="2030-01-17";
async function fixture(t, dir) {
  const db = new PGlite(dir);
  t.after(async () => { if (!db.closed) await db.close(); });
  await db.exec(migration);
  await db.exec(`INSERT INTO quote_desk_stage.stock VALUES
    ('CHAIR-A','Demo folding chair',10,'folding-chair'),
    ('CHAIR-B','Demo resin folding chair',7,'folding-chair'),
    ('CHAIR-C','Demo wood folding chair',3,'folding-chair'),
    ('TABLE-A','Demo table',20,'rectangle-table')`);
  return db;
}
const reserve = async (db,id,n=8,s="CHAIR-A",start=first,end=pickup) =>
  (await db.query("SELECT * FROM quote_desk_stage.reserve_or_flag($1,$2,$3,$4,$5)",[id,s,start,end,n])).rows[0];
const available = async (db,s="CHAIR-A",start=first,end=pickup) =>
  (await db.query("SELECT quote_desk_stage.availability($1,$2,$3) AS n",[s,start,end])).rows[0].n;
const cancel = async (db,id) =>
  (await db.query("SELECT * FROM quote_desk_stage.cancel_request($1)",[id])).rows[0];
const options = async (db,start=first,end=pickup) =>
  (await db.query("SELECT * FROM quote_desk_stage.alternatives($1,$2,$3)",["CHAIR-A",start,end])).rows;

test("10 chairs: reserve 8, save second request with a six-chair shortage, reopen, cancel, resolve", async t=>{
  const dir=await mkdtemp(join(tmpdir(),"pp-ledger-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const db=await fixture(t,dir);
  assert.equal((await reserve(db,"Q1")).state,"reserved");
  assert.equal((await reserve(db,"Q1")).state,"reserved");
  assert.equal(await available(db),2);
  const short=await reserve(db,"Q2");
  assert.equal(short.state,"needs_resolution");
  assert.equal(short.shortage_when_checked,6);
  assert.equal(await available(db),2);
  assert.deepEqual((await options(db)).map(x=>[x.sku,x.available]),[["CHAIR-B",7],["CHAIR-C",3]]);
  await db.close();
  const reopened=new PGlite(dir);
  try {
    assert.equal(await available(reopened),2);
    assert.equal((await reopened.query("SELECT state FROM quote_desk_stage.reservation_request WHERE quote_id='Q2'")).rows[0].state,"needs_resolution");
    assert.equal((await cancel(reopened,"Q1")).state,"cancelled");
    assert.equal((await cancel(reopened,"Q1")).state,"cancelled");
    assert.equal(await available(reopened),10);
    assert.equal((await reserve(reopened,"Q1")).state,"cancelled");
    assert.equal((await reserve(reopened,"Q2")).state,"reserved");
    assert.equal(await available(reopened),2);
  } finally { await reopened.close(); }
});
test("pickup day is occupied, but next-day booking is free", async t=>{
  const db=await fixture(t);
  await reserve(db,"Q1");
  assert.equal(await available(db,"CHAIR-A",pickup,pickup),2);
  assert.equal(await available(db,"CHAIR-A","2030-01-18","2030-01-18"),10);
});
test("alternative quantities are checked for requested dates and exclude unrelated stock", async t=>{
  const db=await fixture(t);
  await reserve(db,"B",6,"CHAIR-B");
  const items=await options(db);
  assert.deepEqual(items.map(x=>[x.sku,x.available]),[["CHAIR-C",3],["CHAIR-B",1]]);
});
test("disjoint reservations count peak occupied stock, not total units across days", async t=>{
  const db=await fixture(t);
  await reserve(db,"Q1",8,"CHAIR-A",first,first);
  await reserve(db,"Q2",8,"CHAIR-A",pickup,pickup);
  assert.equal(await available(db),2);
});
test("quote ID retries cannot silently change SKU, dates or quantity", async t=>{
  const db=await fixture(t);
  await reserve(db,"Q1");
  await assert.rejects(reserve(db,"Q1",3),/explicit revision/);
  assert.equal(await available(db),2);
});
test("cancelling an unresolved request frees no stock because it held none", async t=>{
  const db=await fixture(t);
  await reserve(db,"Q1"); await reserve(db,"Q2");
  assert.equal((await cancel(db,"Q2")).state,"cancelled");
  assert.equal(await available(db),2);
});
test("the schema is inaccessible to unprivileged public users", async t=>{
  const db=await fixture(t);
  await db.exec("CREATE ROLE fixture_staff; SET ROLE fixture_staff");
  await assert.rejects(available(db),/permission denied/);
  await db.exec("RESET ROLE");
});
test("staff snapshot shows current shortage, days remaining and dated alternatives; nothing auto-confirms", async t=>{
  const db=await fixture(t);
  await reserve(db,"Q1"); await reserve(db,"Q2");
  const snapshot=async id=>
    (await db.query("SELECT quote_desk_stage.resolution_snapshot($1) AS s",[id])).rows[0].s;
  const before=await snapshot("Q2");
  assert.equal(before.shortage_now,6);
  assert.equal(before.available_to_new_requests,2);
  assert.equal(before.alternatives[0].available,7);
  assert.ok(Number.isInteger(before.days_until_first_day));
  await cancel(db,"Q1");
  const after=await snapshot("Q2");
  assert.equal(after.shortage_now,0);
  assert.equal(after.state,"needs_resolution");
  assert.equal(after.available_to_new_requests,10);
  assert.equal((await reserve(db,"Q2")).state,"reserved");
  assert.equal((await snapshot("Q2")).shortage_now,null);
});
