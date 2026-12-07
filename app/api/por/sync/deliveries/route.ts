import { isValidPorDeliveryPush } from "@/lib/delivery";
import { mergePorDeliveries } from "@/lib/delivery-store";
import { isPorSyncConfigured } from "@/lib/por-snapshot";
import type { PorDeliveryPush } from "@/lib/delivery";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 60;

function authorize(request: Request) {
  const secret = process.env.POR_SYNC_SECRET?.trim();
  if (!secret) return false;
  const header = request.headers.get("authorization") || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  return Boolean(bearer) && bearer === secret;
}

/**
 * ENTERPRISE sync: contract-level delivery and pickup jobs.
 * Does not replace reservation lines used for quoting availability.
 * Authorization: Bearer POR_SYNC_SECRET
 */
export async function POST(request: Request) {
  if (!isPorSyncConfigured()) {
    return NextResponse.json(
      { error: "POR_SYNC_SECRET is not configured." },
      { status: 503 },
    );
  }
  if (!authorize(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const body = (await request.json()) as unknown;
    if (!isValidPorDeliveryPush(body)) {
      return NextResponse.json(
        {
          error:
            "Invalid deliveries. Expected { jobs:[{contract,customerName,address,deliveryDate,pickupDate,items}], windowStart, windowEnd }.",
        },
        { status: 400 },
      );
    }
    const push: PorDeliveryPush = {
      ...body,
      syncedAt: body.syncedAt || new Date().toISOString(),
      source: body.source || "ENTERPRISE Sync-PorSnapshot",
    };
    const board = await mergePorDeliveries(push);
    const porStops = board.stops.filter((stop) => stop.source === "por" && !stop.hidden);
    return NextResponse.json({
      ok: true,
      jobs: push.jobs.length,
      stops: porStops.length,
      syncedAt: push.syncedAt,
    });
  } catch (error) {
    return NextResponse.json(
      {
        error: error instanceof Error ? error.message : "Failed to store deliveries.",
      },
      { status: 500 },
    );
  }
}
