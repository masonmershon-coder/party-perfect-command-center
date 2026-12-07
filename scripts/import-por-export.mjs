#!/usr/bin/env node
/**
 * Load a read-only Point of Rental CSV export into Command Center.
 *
 *   node scripts/import-por-export.mjs --dir <folder> --dry-run
 *   node scripts/import-por-export.mjs --dir <folder> --target test
 *   node scripts/import-por-export.mjs --dir <folder> --target test --validate
 *   node scripts/import-por-export.mjs --promote --confirm-live
 *
 * Default target is TEST. LIVE writes require --confirm-live.
 * Output is counts and validation problems only — no customer fields.
 */
import { execute, formatReport } from "./por-import/run.mjs";

function usage() {
  return `Usage:
  node scripts/import-por-export.mjs --dir <export-folder> --dry-run [--as-of YYYY-MM-DD]
  node scripts/import-por-export.mjs --dir <export-folder> [--target test]
  node scripts/import-por-export.mjs --dir <export-folder> --target test --validate
  node scripts/import-por-export.mjs --promote --confirm-live

Target defaults to test (Redis prefix pp:por-test:json:, or POR_IMPORT_REDIS_REST_URL).
--target live and --promote write live Redis keys and require --confirm-live.
`;
}

function parseArgs(argv) {
  const out = {
    dir: "",
    target: "test",
    dryRun: false,
    validate: false,
    promote: false,
    confirmLive: false,
    asOf: "",
    recentDays: 180,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run" || arg === "dry-run") out.dryRun = true;
    else if (arg === "--validate" || arg === "validate") out.validate = true;
    else if (arg === "--promote" || arg === "promote") out.promote = true;
    else if (arg === "--confirm-live") out.confirmLive = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--dir") out.dir = argv[++i] || "";
    else if (arg === "--target") out.target = String(argv[++i] || "").toLowerCase();
    else if (arg === "--as-of") out.asOf = argv[++i] || "";
    else if (arg === "--recent-days") out.recentDays = Number(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(usage());
  process.exit(0);
}
if (!args.promote && !args.dir) {
  console.error(usage());
  process.exit(2);
}
if (args.target !== "test" && args.target !== "live") {
  console.error("TARGET must be test or live.");
  process.exit(2);
}
if (!Number.isFinite(args.recentDays) || args.recentDays < 1 || args.recentDays > 3650) {
  console.error("--recent-days must be between 1 and 3650.");
  process.exit(2);
}

const mode = args.promote
  ? "promote"
  : args.dryRun
    ? "dry-run"
    : args.validate
      ? "validate"
      : "import";

const result = await execute({
  mode,
  dir: args.dir,
  target: args.target,
  asOf: args.asOf || undefined,
  recentDays: args.recentDays,
  confirmLive: args.confirmLive,
});
console.log(formatReport(result.report));
process.exit(result.exitCode);
