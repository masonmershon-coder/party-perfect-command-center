import { exportHours, TimeClockError } from "@/lib/timeclock";
import { shopDate, weekStartOfDate } from "@/lib/timeclock-calc";
import { isAuthError, requireOwner } from "@/lib/server-auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const gate = await requireOwner();
  if (isAuthError(gate)) return gate;
  try {
    const url = new URL(request.url);
    const start =
      url.searchParams.get("start")?.trim() ||
      weekStartOfDate(shopDate(new Date()));
    const days = Number(url.searchParams.get("days") ?? "7");
    const file = await exportHours(start, Number.isFinite(days) ? days : 7);
    if (url.searchParams.get("format") === "json") {
      return NextResponse.json({
        filename: file.filename,
        start: file.start,
        end: file.end,
        days: file.days,
        rowCount: file.rowCount,
        employeeCount: file.employeeCount,
        totalMinutes: file.totalMinutes,
        overtimeMinutes: file.overtimeMinutes,
        openNames: file.openNames,
      });
    }
    return new NextResponse(file.csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    if (error instanceof TimeClockError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error("[timeclock] export failed", error);
    return NextResponse.json(
      { error: "Couldn't build the hours file." },
      { status: 500 },
    );
  }
}
