import { put } from "@vercel/blob";
import { isVoiceUrl } from "./audio";

/**
 * A photo sent on WhatsApp in the middle of a quote. ManyChat hands us a link to its own bucket;
 * the quote must not depend on that link staying alive, so the photo is copied to the same
 * Vercel Blob folder the /v2 page uploads to, and the quote keeps our link.
 */

export const MAX_QUOTE_PHOTOS = 10;
const MAX_BYTES = 8 * 1024 * 1024;

/** What the file really is, from its first bytes: the link's extension and the server's header are not trusted. */
function sniff(b: Uint8Array): { ext: string; type: string } | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", type: "image/jpeg" };
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: "png", type: "image/png" };
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50)
    return { ext: "webp", type: "image/webp" };
  return null;
}

export type PhotoResult = { ok: true; url: string } | { ok: false; why: "type" | "size" };

/** Copies the photo to our storage. Only ManyChat's bucket is fetched (same allowlist as voice notes). */
export async function storePhoto(fileUrl: string, userId: string): Promise<PhotoResult> {
  if (!isVoiceUrl(fileUrl)) throw new Error("photo host not allowed");
  const res = await fetch(fileUrl.trim(), { redirect: "error", signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`photo HTTP ${res.status}`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_BYTES) return { ok: false, why: "size" };
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_BYTES) return { ok: false, why: "size" };
  const kind = sniff(new Uint8Array(buf.slice(0, 12)));
  if (!kind) return { ok: false, why: "type" };
  const safeUser = userId.replace(/[^\w-]/g, "").slice(0, 40) || "user";
  const name = `quote-photos/${safeUser}/wa-${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${kind.ext}`;
  const blob = await put(name, buf, { access: "public", contentType: kind.type });
  return { ok: true, url: blob.url };
}
