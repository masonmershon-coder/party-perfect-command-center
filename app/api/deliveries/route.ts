import { deliveryDayPayload, mutateDeliveryBoard } from "@/lib/delivery-store";
import { isIsoDate, tulsaToday, type DeliveryAction } from "@/lib/delivery";
import { isAuthError, requireSession } from "@/lib/server-auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

function viewDateOf(body: { viewDate?: string; date?: string }): string {
  if (body.viewDate && isIsoDate(body.viewDate)) return body.viewDate;
  if (body.date && isIsoDate(body.date)) return body.date;
  return tulsaToday();
}

export async function GET(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  const url = new URL(request.url);
  const date = url.searchParams.get("date") || tulsaToday();
  if (!isIsoDate(date)) {
    return NextResponse.json({ error: "Pick a date." }, { status: 400 });
  }
  const payload = await deliveryDayPayload(date);
  return NextResponse.json(payload);
}

export async function POST(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  let body: DeliveryAction & { viewDate?: string };
  try {
    body = (await request.json()) as DeliveryAction & { viewDate?: string };
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || !("action" in body)) {
    return NextResponse.json({ error: "Missing action." }, { status: 400 });
  }
  const result = await mutateDeliveryBoard(body);
  if (result.error) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  const payload = await deliveryDayPayload(viewDateOf(body));
  return NextResponse.json(payload);
}
