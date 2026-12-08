import { loadPorImportReview } from "@/lib/por-import-read";
import { porDataTarget } from "@/lib/por-data-target";
import { isAuthError, requireSession } from "@/lib/server-auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Spot-check the TEST import. Does not read or write live POR keys. */
export async function GET(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;

  const query = new URL(request.url).searchParams.get("q") || "";
  try {
    const review = await loadPorImportReview(
      query,
      gate.role === "owner",
      porDataTarget(),
    );
    return NextResponse.json(review);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not read the TEST import.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
