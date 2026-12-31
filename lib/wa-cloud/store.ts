/**
 * Messages that went through the Cloud API (in from the webhook, out from our sends) — Supabase table
 * `wa_cloud_messages` (tiktok-hq/docs/snippets/wa_cloud_messages.sql). Holds message text, so it is a
 * closed table (service role only) and rows older than KEEP_DAYS are deleted. A failure to write never
 * breaks the webhook's answer to Meta.
 */

/** Privacy policy 23.6. Covers the messages, what the bot collected in a conversation, and the missed-call log. */
export const KEEP_DAYS = 30;
const MAX_BODY = 4000;

export function rest(path: string, init: RequestInit = {}): Promise<Response> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase not configured");
  return fetch(`${url.replace(/\/$/, "")}/rest/v1/${path}`, {
    ...init,
    // Same key handling as lib/wa/log.ts
    headers: { "Content-Type": "application/json", apikey: key, ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}), ...init.headers },
    signal: AbortSignal.timeout(4000),
  });
}

export interface CloudMessage {
  phone_number_id: string;
  /** The customer's number (digits). */
  customer: string;
  direction: "in" | "out" | "status";
  kind?: string;
  body?: string;
  wa_message_id?: string;
  status?: string;
  at?: string;
}

export async function saveMessage(m: CloudMessage): Promise<void> {
  try {
    await rest("wa_cloud_messages", {
      method: "POST",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        phone_number_id: m.phone_number_id,
        customer: m.customer,
        direction: m.direction,
        kind: m.kind ?? null,
        body: m.body ? m.body.slice(0, MAX_BODY) : null,
        wa_message_id: m.wa_message_id ?? null,
        status: m.status ?? null,
      }),
    });
    if (Math.random() < 0.02) await prune();
  } catch (e) {
    console.error("wa_cloud_messages write failed:", e instanceof Error ? e.message : e);
  }
}

/** The latest messages with one customer on one number, oldest first. */
export async function recentMessages(phoneNumberId: string, customer: string, limit = 30): Promise<CloudMessage[]> {
  const enc = encodeURIComponent;
  const res = await rest(
    `wa_cloud_messages?phone_number_id=eq.${enc(phoneNumberId)}&customer=eq.${enc(customer)}&select=direction,kind,body,wa_message_id,status,at&order=at.desc&limit=${limit}`,
  );
  if (!res.ok) throw new Error(`wa_cloud_messages read HTTP ${res.status}`);
  // Meta retries a webhook it did not get a 200 for in time, so the same message can be stored twice.
  const seen = new Set<string>();
  return ((await res.json()) as CloudMessage[]).reverse().filter((m) => {
    if (m.direction === "status" || !m.wa_message_id) return true;
    if (seen.has(m.wa_message_id)) return false;
    seen.add(m.wa_message_id);
    return true;
  });
}

async function prune(): Promise<void> {
  const before = new Date(Date.now() - KEEP_DAYS * 24 * 3600 * 1000).toISOString();
  // A conversation goes 30 days after its last activity (a quote that was saved stays in Tiktok).
  for (const [table, column] of [["wa_cloud_messages", "at"], ["wa_cloud_conversations", "updated_at"], ["wa_cloud_missed_calls", "at"]]) {
    try {
      const res = await rest(`${table}?${column}=lt.${encodeURIComponent(before)}`, { method: "DELETE" });
      if (!res.ok) console.error(`${table} prune HTTP ${res.status}`);
    } catch { /* next write tries again */ }
  }
}
