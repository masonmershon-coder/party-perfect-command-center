import { readDurableJson, writeDurableJson, isDurableBlobConfigured } from "./durable-json";

const MAX_INLINE = 450_000;

export interface StoredDeliveryPhoto {
  id: string;
  stopId: string;
  mimeType: string;
  createdAt: string;
  blobPathname?: string;
  dataUrl?: string;
  deleted?: boolean;
}

function photoKey(id: string) {
  return `deliveries/photos/${id}.json`;
}

function blobToken() {
  return process.env.BLOB_READ_WRITE_TOKEN?.trim() || "";
}

export function isSafePhotoId(id: string): boolean {
  return /^[A-Za-z0-9-]{8,80}$/.test(id);
}

function sniffHeic(bytes: Buffer, mimeHint: string): boolean {
  const hint = mimeHint.toLowerCase();
  if (hint.includes("heic") || hint.includes("heif")) return true;
  if (bytes.length < 12) return false;
  if (bytes.toString("ascii", 4, 8) !== "ftyp") return false;
  const brand = bytes.toString("ascii", 8, 12).toLowerCase();
  return brand.includes("heic") || brand.includes("heif") || brand.includes("mif1");
}

/** Shrink phone photos so a stop stays fast on cellular data. */
export async function normalizeStopPhoto(
  bytes: Buffer,
  mimeHint: string,
): Promise<{ bytes: Buffer; mimeType: string }> {
  let working = bytes;
  if (sniffHeic(bytes, mimeHint)) {
    const convert = (await import("heic-convert")).default;
    const out = await convert({ buffer: bytes, format: "JPEG", quality: 0.7 });
    working = Buffer.from(out);
  }

  const sharp = (await import("sharp")).default;
  let jpeg = await sharp(working, { failOn: "none" })
    .rotate()
    .resize({ width: 1280, height: 1280, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: 62 })
    .toBuffer();
  if (jpeg.length > 380_000) {
    jpeg = await sharp(jpeg).jpeg({ quality: 42 }).toBuffer();
  }
  if (jpeg.length > MAX_INLINE) {
    throw new Error("Photo is still too large. Move closer and try again.");
  }
  return { bytes: jpeg, mimeType: "image/jpeg" };
}

export async function saveDeliveryPhoto(input: {
  id: string;
  stopId: string;
  bytes: Buffer;
  mimeType: string;
}): Promise<void> {
  const record: StoredDeliveryPhoto = {
    id: input.id,
    stopId: input.stopId,
    mimeType: input.mimeType,
    createdAt: new Date().toISOString(),
  };

  if (isDurableBlobConfigured()) {
    const { put } = await import("@vercel/blob");
    const pathname = `pp-data/delivery/${input.id}.jpg`;
    await put(pathname, input.bytes, {
      access: "private",
      contentType: input.mimeType,
      addRandomSuffix: false,
      allowOverwrite: true,
      token: blobToken(),
    });
    record.blobPathname = pathname;
  } else {
    record.dataUrl = `data:${input.mimeType};base64,${input.bytes.toString("base64")}`;
  }

  await writeDurableJson(photoKey(input.id), record);
}

export async function readDeliveryPhoto(
  id: string,
): Promise<{ bytes: Buffer; mimeType: string } | null> {
  if (!isSafePhotoId(id)) return null;
  const record = await readDurableJson<StoredDeliveryPhoto | null>(photoKey(id), null);
  if (!record || record.deleted || record.id !== id) return null;

  if (record.blobPathname && isDurableBlobConfigured()) {
    const { get } = await import("@vercel/blob");
    const result = await get(record.blobPathname, {
      access: "private",
      token: blobToken(),
    });
    if (!result?.stream) return null;
    const bytes = Buffer.from(await new Response(result.stream).arrayBuffer());
    return {
      bytes,
      mimeType: result.blob?.contentType || record.mimeType || "image/jpeg",
    };
  }

  if (record.dataUrl?.startsWith("data:")) {
    const match = /^data:([^;]+);base64,([\s\S]+)$/.exec(record.dataUrl);
    if (!match) return null;
    return { bytes: Buffer.from(match[2], "base64"), mimeType: match[1] };
  }
  return null;
}

export async function deleteDeliveryPhoto(id: string): Promise<void> {
  if (!isSafePhotoId(id)) return;
  const record = await readDurableJson<StoredDeliveryPhoto | null>(photoKey(id), null);
  if (record?.blobPathname && isDurableBlobConfigured()) {
    try {
      const { del } = await import("@vercel/blob");
      await del(record.blobPathname, { token: blobToken() });
    } catch {
      // The board pointer is what drivers see. A leftover blob is harmless.
    }
  }
  await writeDurableJson(photoKey(id), {
    id,
    stopId: record?.stopId || "",
    mimeType: "image/jpeg",
    createdAt: record?.createdAt || new Date().toISOString(),
    deleted: true,
  });
}
