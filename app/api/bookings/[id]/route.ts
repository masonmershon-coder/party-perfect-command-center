import { isAuthError, requireSession } from "@/lib/server-auth";
import {
  addRentalPayment,
  getRentalBooking,
  rentalErrorBody,
  reserveRentalBooking,
  setRentalBookingStatus,
  updateRentalBooking,
  type BookingWriteInput,
  type RentalPayment,
} from "@/lib/rental-book";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  const { id } = await context.params;
  const row = await getRentalBooking(id);
  if (!row) return NextResponse.json({ error: "Booking not found." }, { status: 404 });
  return NextResponse.json(row);
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  const { id } = await context.params;
  const actor = gate.role === "owner" ? "owner" : "showroom";
  try {
    const body = (await request.json()) as BookingWriteInput & {
      action?: "save" | "reserve" | "out" | "returned" | "cancelled" | "quote" | "payment";
      forceOverride?: boolean;
      overrideReason?: string;
      amount?: number;
      method?: RentalPayment["method"];
      kind?: RentalPayment["kind"];
      paymentNote?: string;
    };
    const action = body.action || "save";
    if (action === "reserve") {
      const result = await reserveRentalBooking(id, actor, {
        force: body.forceOverride,
        reason: body.overrideReason,
      });
      return NextResponse.json(result);
    }
    if (action === "out" || action === "returned" || action === "cancelled" || action === "quote") {
      const booking = await setRentalBookingStatus(id, action);
      return NextResponse.json({ booking });
    }
    if (action === "payment") {
      const result = await addRentalPayment(id, {
        amount: Number(body.amount) || 0,
        method: body.method,
        kind: body.kind,
        note: body.paymentNote,
      });
      return NextResponse.json(result);
    }
    const result = await updateRentalBooking(id, body);
    return NextResponse.json(result);
  } catch (err) {
    const wrapped = rentalErrorBody(err);
    return NextResponse.json(wrapped.body, { status: wrapped.status });
  }
}
