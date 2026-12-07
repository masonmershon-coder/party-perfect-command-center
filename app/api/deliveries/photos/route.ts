import {
  deleteDeliveryPhoto,
  isSafePhotoId,
  normalizeStopPhoto,
  saveDeliveryPhoto,
} from "@/lib/delivery-photos";
import { mutateDeliveryBoard } from "@/lib/delivery-store";
import type { PhotoCaption } from "@/lib/delivery";
import { isAuthError, requireSession } from "@/lib/server-auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;

  try {
    const form = await request.formData();
    const file = form.get("file");
    const stopId = String(form.get("stopId") || "").trim().slice(0, 80);
    const captionRaw = String(form.get("caption") || "site");
    const caption: PhotoCaption =
      captionRaw === "setup" || captionRaw === "damage" ? captionRaw : "site";
    if (!stopId) {
      return NextResponse.json({ error: "Missing stop." }, { status: 400 });
    }
    if (!(file instanceof File)) {
      return NextResponse.json({ error: "Choose a photo." }, { status: 400 });
    }
    if (file.size > 12 * 1024 * 1024) {
      return NextResponse.json(
        { error: "That photo is over 12MB. Take another, closer shot." },
        { status: 400 },
      );
    }

    const id = crypto.randomUUID();
    const normalized = await normalizeStopPhoto(
      Buffer.from(await file.arrayBuffer()),
      file.type || "",
    );
    await saveDeliveryPhoto({
      id,
      stopId,
      bytes: normalized.bytes,
      mimeType: normalized.mimeType,
    });

    const result = await mutateDeliveryBoard({
      action: "add-photo",
      id: stopId,
      photo: { id, caption, createdAt: new Date().toISOString() },
    });
    if (result.error) {
      await deleteDeliveryPhoto(id);
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json({ ok: true, photoId: id });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Photo upload failed." },
      { status: 400 },
    );
  }
}

export async function DELETE(request: Request) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  const url = new URL(request.url);
  const stopId = (url.searchParams.get("stopId") || "").trim().slice(0, 80);
  const photoId = (url.searchParams.get("photoId") || "").trim();
  if (!stopId || !isSafePhotoId(photoId)) {
    return NextResponse.json({ error: "Missing photo." }, { status: 400 });
  }
  const result = await mutateDeliveryBoard({
    action: "remove-photo",
    id: stopId,
    photoId,
  });
  if (result.error) {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  await deleteDeliveryPhoto(photoId);
  return NextResponse.json({ ok: true });
}
