import { isAuthError, requireSession } from "@/lib/server-auth";
import { searchRentalItems } from "@/lib/rental-book";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  const url = new URL(request.url);
  const q = url.searchParams.get("q") || "";
  const limit = Number(url.searchParams.get("limit") || 8);
  const items = await searchRentalItems(q, limit);
  return NextResponse.json({ items });
}
