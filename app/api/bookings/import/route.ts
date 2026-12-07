import { timingSafeEqual } from "crypto";
import { importRentalBook, type RentalImportPayload } from "@/lib/rental-import";
import { rentalErrorBody } from "@/lib/rental-book";
import { isAuthError, requireOwner } from "@/lib/server-auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

function bearerMatches(request: Request): boolean {
  const secret = process.env.POR_SYNC_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (!match) return false;
  const given = Buffer.from(match[1].trim());
  const expected = Buffer.from(secret);
  if (given.length !== expected.length) return false;
  return timingSafeEqual(given, expected);
}

/** Upsert customers, items, contracts, and payments. See docs/RENTAL_BOOK.md. */
export async function POST(request: Request) {
  if (!bearerMatches(request)) {
    const gate = await requireOwner();
    if (isAuthError(gate)) return gate;
  }
  try {
    const body = (await request.json()) as RentalImportPayload;
    const result = await importRentalBook(body);
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    const wrapped = rentalErrorBody(err);
    return NextResponse.json(wrapped.body, { status: wrapped.status });
  }
}
