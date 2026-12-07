import { eodPayload, runAndSaveEodAudit } from "@/lib/eod-audit-store";
import { describeEodRules } from "@/lib/eod-audit";
import { isAuthError, requireSession } from "@/lib/server-auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Live end-of-day preview plus saved history.
 * Any signed-in staff member can read and save. Dollar amounts stay on the owner session.
 */
export async function GET() {
  const session = await requireSession();
  if (isAuthError(session)) return session;

  try {
    const payload = await eodPayload(session.role === "owner");
    return NextResponse.json({ ...payload, rules: describeEodRules() });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not build the end-of-day audit.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

/** Save today's Tulsa audit. Replaces an earlier save for the same business date. */
export async function POST() {
  const session = await requireSession();
  if (isAuthError(session)) return session;

  try {
    await runAndSaveEodAudit("manual");
    const payload = await eodPayload(session.role === "owner");
    return NextResponse.json({ ...payload, rules: describeEodRules() });
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Could not save the end-of-day audit.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
