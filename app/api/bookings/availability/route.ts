import { isAuthError, requireSession } from "@/lib/server-auth";
import { checkRentalAvailability, rentalErrorBody, type BookingDraftLine } from "@/lib/rental-book";
import { rentalWindow } from "@/lib/rental-calc";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  try {
    const body = (await request.json()) as {
      lines?: BookingDraftLine[];
      eventStart?: string;
      eventEnd?: string;
      fulfillment?: "pickup" | "delivery";
      bufferDaysBefore?: number;
      bufferDaysAfter?: number;
      outDate?: string;
      backDate?: string;
      excludeBookingId?: string;
    };
    let outDate = String(body.outDate || "");
    let backDate = String(body.backDate || "");
    if (!outDate || !backDate) {
      const windowed = rentalWindow({
        eventStart: String(body.eventStart || ""),
        eventEnd: body.eventEnd,
        fulfillment: body.fulfillment,
        bufferDaysBefore: body.bufferDaysBefore,
        bufferDaysAfter: body.bufferDaysAfter,
      });
      if ("error" in windowed) {
        return NextResponse.json({
          ok: true,
          summary: windowed.error,
          outDate: "",
          backDate: "",
          lines: [],
        });
      }
      outDate = windowed.outDate;
      backDate = windowed.backDate;
    }
    const report = await checkRentalAvailability({
      lines: body.lines || [],
      outDate,
      backDate,
      excludeBookingId: body.excludeBookingId,
    });
    return NextResponse.json(report);
  } catch (err) {
    const wrapped = rentalErrorBody(err);
    return NextResponse.json(wrapped.body, { status: wrapped.status });
  }
}
