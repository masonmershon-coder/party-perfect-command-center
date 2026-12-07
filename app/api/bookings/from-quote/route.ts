import { bookingFromSavedQuote } from "@/lib/rental-import";
import { rentalErrorBody } from "@/lib/rental-book";
import { isAuthError, requireSession } from "@/lib/server-auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  try {
    const body = (await request.json()) as { savedQuoteId?: string };
    const id = String(body.savedQuoteId || "").trim();
    if (!id) {
      return NextResponse.json({ error: "savedQuoteId is required." }, { status: 400 });
    }
    const result = await bookingFromSavedQuote(
      id,
      gate.role === "owner" ? "owner" : "showroom",
    );
    return NextResponse.json(result, { status: result.already ? 200 : 201 });
  } catch (err) {
    const wrapped = rentalErrorBody(err);
    return NextResponse.json(wrapped.body, { status: wrapped.status });
  }
}
