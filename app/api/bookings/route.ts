import { isAuthError, requireSession } from "@/lib/server-auth";
import {
  createRentalBooking,
  listRentalBookings,
  rentalErrorBody,
  type BookingWriteInput,
} from "@/lib/rental-book";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export async function GET() {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  const payload = await listRentalBookings();
  return NextResponse.json(payload);
}

export async function POST(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  try {
    const body = (await request.json()) as BookingWriteInput;
    const result = await createRentalBooking(body, gate.role === "owner" ? "owner" : "showroom");
    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    const wrapped = rentalErrorBody(err);
    return NextResponse.json(wrapped.body, { status: wrapped.status });
  }
}
