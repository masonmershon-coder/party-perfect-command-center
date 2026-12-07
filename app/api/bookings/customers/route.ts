import { isAuthError, requireSession } from "@/lib/server-auth";
import { searchRentalCustomers } from "@/lib/rental-book";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  const url = new URL(request.url);
  const q = url.searchParams.get("q") || "";
  const customers = await searchRentalCustomers(q);
  return NextResponse.json({ customers });
}
