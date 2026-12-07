import { isSafePhotoId, readDeliveryPhoto } from "@/lib/delivery-photos";
import { isAuthError, requireSession } from "@/lib/server-auth";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const gate = await requireSession();
  if (isAuthError(gate)) return gate;
  const { id } = await params;
  if (!isSafePhotoId(id)) {
    return new NextResponse("Not found", { status: 404 });
  }
  const photo = await readDeliveryPhoto(id);
  if (!photo) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(new Uint8Array(photo.bytes), {
    headers: {
      "Content-Type": photo.mimeType,
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
