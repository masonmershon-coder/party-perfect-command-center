import {
  addEmployee,
  clockIn,
  clockOut,
  endBreak,
  getTimeClockSnapshot,
  savePunch,
  startBreak,
  TimeClockError,
  updateEmployee,
  voidPunch,
  type TimeView,
} from "@/lib/timeclock";
import { isAuthError, requireSession } from "@/lib/server-auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function fail(error: unknown) {
  if (error instanceof TimeClockError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error("[timeclock]", error);
  return NextResponse.json(
    { error: "Couldn't save that. Try again in a moment." },
    { status: 500 },
  );
}

function viewFrom(
  role: "employee" | "owner",
  source: { me?: unknown; day?: unknown; week?: unknown },
): TimeView {
  return {
    role,
    me: typeof source.me === "string" ? source.me.slice(0, 80) : undefined,
    day: typeof source.day === "string" ? source.day : undefined,
    week: typeof source.week === "string" ? source.week : undefined,
  };
}

export async function GET(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  try {
    const url = new URL(request.url);
    const snapshot = await getTimeClockSnapshot(
      viewFrom(gate.role, {
        me: url.searchParams.get("me") ?? undefined,
        day: url.searchParams.get("day") ?? undefined,
        week: url.searchParams.get("week") ?? undefined,
      }),
    );
    return NextResponse.json(snapshot);
  } catch (error) {
    return fail(error);
  }
}

function text(body: Record<string, unknown>, key: string): string {
  return typeof body[key] === "string" ? body[key] : "";
}

function breaksOf(value: unknown): { start: string; end: string }[] {
  if (!Array.isArray(value)) return [];
  const spans: { start: string; end: string }[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as { start?: unknown; end?: unknown };
    if (typeof row.start !== "string" || typeof row.end !== "string") continue;
    if (!row.start.trim() || !row.end.trim()) continue;
    spans.push({ start: row.start.trim(), end: row.end.trim() });
  }
  return spans;
}

export async function POST(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  try {
    const body = (await request.json()) as Record<string, unknown>;
    const view = viewFrom(gate.role, body);
    const action = text(body, "action");
    const employeeId = text(body, "employeeId");

    if (action === "clock-in") {
      return NextResponse.json(
        await clockIn({
          view,
          employeeId,
          crew: text(body, "crew"),
          jobNote: text(body, "jobNote"),
          jobQuoteId: text(body, "jobQuoteId"),
        }),
      );
    }
    if (action === "clock-out") {
      return NextResponse.json(await clockOut({ view, employeeId }));
    }
    if (action === "break-start") {
      return NextResponse.json(await startBreak({ view, employeeId }));
    }
    if (action === "break-end") {
      return NextResponse.json(await endBreak({ view, employeeId }));
    }
    if (action === "save-punch") {
      return NextResponse.json(
        await savePunch({
          view,
          shiftId: text(body, "shiftId") || undefined,
          employeeId,
          date: text(body, "date"),
          clockIn: text(body, "clockIn"),
          clockOut: text(body, "clockOut").trim() ? text(body, "clockOut").trim() : null,
          breaks: breaksOf(body.breaks),
          crew: text(body, "crew"),
          jobNote: text(body, "jobNote"),
          byName: text(body, "byName"),
          note: text(body, "note"),
        }),
      );
    }
    if (action === "void-punch") {
      return NextResponse.json(
        await voidPunch({
          view,
          shiftId: text(body, "shiftId"),
          byName: text(body, "byName"),
          note: text(body, "note"),
        }),
      );
    }
    if (action === "add-employee") {
      return NextResponse.json(
        await addEmployee({ view, name: text(body, "name"), crew: text(body, "crew") }),
      );
    }
    if (action === "update-employee") {
      return NextResponse.json(
        await updateEmployee({
          view,
          id: text(body, "id"),
          name: text(body, "name"),
          crew: text(body, "crew"),
          active: body.active !== false,
        }),
      );
    }
    return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  } catch (error) {
    return fail(error);
  }
}
