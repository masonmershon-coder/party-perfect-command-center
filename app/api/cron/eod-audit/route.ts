import { runAndSaveEodAudit } from "@/lib/eod-audit-store";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Evening close for Tulsa.
 * Vercel cron is UTC: 0 2 * * * → 8:00 PM CST / 9:00 PM CDT, same business date.
 * Secure with CRON_SECRET — Authorization: Bearer <CRON_SECRET>.
 */
function authorize(request: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const query = new URL(request.url).searchParams.get("secret") || "";
  return bearer === secret || query === secret;
}

export async function GET(request: Request) {
  if (!authorize(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const audit = await runAndSaveEodAudit("cron");
    return NextResponse.json({
      ok: true,
      businessDate: audit.businessDate,
      generatedAt: audit.generatedAt,
      status: audit.summary.status,
      actionCount: audit.summary.actionCount,
      watchCount: audit.summary.watchCount,
      headline: audit.summary.headline,
    });
  } catch (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error instanceof Error ? error.message : "End-of-day audit failed",
      },
      { status: 500 },
    );
  }
}
