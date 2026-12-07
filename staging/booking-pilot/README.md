# Persistent reservation and shortage panel for Command Center

Patch baseline: Party Perfect Command Center shared main, a10a09a49eae74241da8a7dc77b6d3d973176154. This is a local review patch, not a production deploy, and the active MacBook checkout may differ.

## Staff workflow

The existing Quoting screen shows a local-developer-only booking panel with two fictional quote requests of 8 chairs each. Total fictional inventory is 10. On Reserve, one request gets stock. The other stays visible as Needs resolution with a calculated 6-chair shortage, a date-matched substitute, and calendar days until the rental. It does not hold any of the last two chairs. Cancellation releases only reserved stock. The pending request stays pending until staff explicitly recheck and reserve. No online checkout, purchasing or POR access.

The panel uses the packaged PostgreSQL migration in a file-backed PGlite preview database. Restarting the same isolated app process with the same local ledger ID reopens that state. Do not copy dev database files or fixture credential values to production.

## Test and deployment boundary

Use a disposable worktree with no live .env files. Check compatibility against the actual work branch using git apply --check before applying the patch. Run npm ci on the patched lockfile. The pilot is disabled unless Next runs in development, local opt-in is set, an isolated ledger name is supplied, the request is loopback, and a Command Center session is authenticated. It is disabled when hosted on Vercel. This feature is for a single local application process; it is not a substitute for a staging Postgres instance.

- Type check: node node_modules/typescript/bin/tsc --noEmit
- Rules and DB tests (Node 24): node --test scripts/booking-pilot.test.mjs staging/booking-pilot/ledger.test.mjs
- Real HTTP app smoke: python3 staging/booking-pilot/http-smoke.py
- Optional two-browser-session test: install Playwright and Chromium; run python3 staging/booking-pilot/browser-smoke.py. Supply CHROMIUM_EXECUTABLE for an existing binary. Optional PP_PILOT_SCREENSHOT saves the fictional shortage panel.

GET /api/quotes/booking-pilot?view=availability returns only fictional stock, dates, and source. It accepts no writes. It is the contract to use when wiring a read-only Mike adapter in staging, not evidence Mike is connected. Scope a separate Mike read identity before connecting it. Do not give it the staff mutation session.

Next: verify the active MacBook branch, port tested logic to the real staff quote IDs and an isolated hosted PostgreSQL staging database, and run two simultaneous connections there. The single-SKU preview does not implement live web-intake conversion, actual purchase lead times, rental packages, multiple line items, or real customer records. Resolve those as later gates rather than widening this feature's permissions.

## Verified with this patch

TypeScript and nine automated rule/database tests passed. The actual Next HTTP server was stopped and restarted; both reservation and shortage survived. The narrow availability route showed two chairs remaining, then ten after cancellation, and rejected writes. Two independently authenticated Chromium sessions opened Command Center's Quoting screen and verified Reserve, Needs resolution, the dated substitute, Cancel, and Recheck and reserve. Only the fixture ledger was accessed.
