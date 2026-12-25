import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "crypto";
import { envConfig, type CloudConfig } from "@/lib/wa-cloud/graph";
import { rest } from "@/lib/wa-cloud/store";

/**
 * The businesses that connected their own WhatsApp number through Embedded Signup — Supabase table
 * `wa_cloud_connections` (tiktok-hq/docs/snippets/wa_cloud_receptionist.sql). One row per number.
 *
 * The business's token (and the PIN of a new number) are stored ENCRYPTED (AES-256-GCM), and in their own
 * table, so nothing that reads wa_cloud_businesses (the panels) can ever hand them out.
 * Key: WA_CLOUD_TOKEN_KEY (32 bytes, base64) when set; otherwise derived from META_APP_SECRET — then a new
 * app secret means every business connects again.
 */

export interface Connection {
  phone_number_id: string;
  waba_id: string;
  display_phone: string;
  verified_name: string;
  /** The number stays on the WhatsApp Business app too. */
  coexistence: boolean;
  /** The Tiktok (Bubble) user who connected it. */
  bubble_user_id: string | null;
  token_enc: string;
  pin_enc: string | null;
  /** Coexistence: the one-time contacts / history sync requests (Meta's request_id), empty = not asked yet. */
  contacts_sync_id: string | null;
  history_sync_id: string | null;
  connected_at?: string;
}

/** What may leave the server (no token, no PIN). */
export type PublicConnection = Omit<Connection, "token_enc" | "pin_enc">;

export function publicConnection(c: Connection): PublicConnection {
  const out: Partial<Connection> = { ...c };
  delete out.token_enc;
  delete out.pin_enc;
  return out as PublicConnection;
}

function key(): Buffer {
  const own = process.env.WA_CLOUD_TOKEN_KEY;
  if (own) {
    const k = Buffer.from(own, "base64");
    if (k.length !== 32) throw new Error("WA_CLOUD_TOKEN_KEY must be 32 bytes (base64)");
    return k;
  }
  const secret = process.env.META_APP_SECRET;
  if (!secret) throw new Error("not_configured");
  return Buffer.from(hkdfSync("sha256", secret, "tiktok-wa-cloud", "business-token-v1", 32));
}

export function seal(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return "v1:" + Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

export function open(sealed: string): string {
  if (!sealed.startsWith("v1:")) throw new Error("bad_sealed");
  const b = Buffer.from(sealed.slice(3), "base64");
  const d = createDecipheriv("aes-256-gcm", key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

const enc = encodeURIComponent;

export async function getConnection(phoneNumberId: string): Promise<Connection | null> {
  const res = await rest(`wa_cloud_connections?phone_number_id=eq.${enc(phoneNumberId)}&select=*&limit=1`);
  if (!res.ok) throw new Error(`wa_cloud_connections read HTTP ${res.status}`);
  return ((await res.json()) as Connection[])[0] ?? null;
}

export async function connectionsOf(bubbleUserId: string | null): Promise<Connection[]> {
  const filter = bubbleUserId ? `bubble_user_id=eq.${enc(bubbleUserId)}&` : "";
  const res = await rest(`wa_cloud_connections?${filter}select=*&order=connected_at.desc&limit=50`);
  if (!res.ok) throw new Error(`wa_cloud_connections read HTTP ${res.status}`);
  return (await res.json()) as Connection[];
}

/** Insert or replace the row of a number (a reconnect replaces the token). */
export async function saveConnection(c: Connection): Promise<void> {
  const res = await rest("wa_cloud_connections?on_conflict=phone_number_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ ...c, connected_at: c.connected_at ?? new Date().toISOString() }),
  });
  if (!res.ok) throw new Error(`wa_cloud_connections write HTTP ${res.status}`);
}

export async function updateConnection(phoneNumberId: string, patch: Partial<Connection>): Promise<void> {
  const res = await rest(`wa_cloud_connections?phone_number_id=eq.${enc(phoneNumberId)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(patch),
  });
  if (!res.ok) throw new Error(`wa_cloud_connections write HTTP ${res.status}`);
}

/** Forget a business's token(s): by number, or every number of a WhatsApp account (it disconnected us). Returns how many. */
export async function removeConnections(by: { phoneNumberId?: string; wabaId?: string }): Promise<number> {
  const filter = by.phoneNumberId ? `phone_number_id=eq.${enc(by.phoneNumberId)}` : by.wabaId ? `waba_id=eq.${enc(by.wabaId)}` : "";
  if (!filter) return 0;
  const res = await rest(`wa_cloud_connections?${filter}`, { method: "DELETE", headers: { Prefer: "return=representation" } });
  if (!res.ok) throw new Error(`wa_cloud_connections delete HTTP ${res.status}`);
  return ((await res.json()) as unknown[]).length;
}

/**
 * How to send from a number: the env test number, or the token the business gave us when it connected.
 * null = Tiktok holds no token for this number (the bot and the missed-call message stay quiet).
 */
export async function configFor(phoneNumberId: string): Promise<CloudConfig | null> {
  const env = envConfig();
  if (env && env.phoneNumberId === phoneNumberId) return env;
  const c = await getConnection(phoneNumberId);
  if (!c) return null;
  return { token: open(c.token_enc), phoneNumberId: c.phone_number_id, wabaId: c.waba_id };
}
