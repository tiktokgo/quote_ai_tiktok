/**
 * The WhatsApp conversation log: what a user wrote (or said), what the bot answered and what the
 * quote looked like after each AI turn. Supabase table `wa_log` (tiktok-hq/docs/snippets/mcp_keys.sql).
 * Unlike v2_events it holds content (client names, prices), so it is a separate, closed table and its
 * rows live 30 days. Read by the weekly bot review to find bugs. A failure to write never reaches the user.
 */

const KEEP_DAYS = 30;
const MAX_BODY = 4000;
/** Tables that hold content and are emptied of rows older than KEEP_DAYS. */
const SHORT_LIVED = ["wa_log", "mcp_log"];

function rest(path: string, init: RequestInit): Promise<Response> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase not configured");
  return fetch(`${url.replace(/\/$/, "")}/rest/v1/${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", apikey: key, ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}), Prefer: "return=minimal", ...init.headers },
    signal: AbortSignal.timeout(4000),
  });
}

/** Delete rows older than KEEP_DAYS from both content logs. Runs on about one write in fifty. */
export async function pruneLogs(): Promise<void> {
  const before = new Date(Date.now() - KEEP_DAYS * 24 * 3600 * 1000).toISOString();
  for (const table of SHORT_LIVED) {
    try {
      await rest(`${table}?at=lt.${encodeURIComponent(before)}`, { method: "DELETE" });
    } catch { /* next write tries again */ }
  }
}

export interface WaLogRow {
  contact_id: string;
  user_id?: string;
  /** in = from the user, out = what the bot sent, note = what the bot decided (no content). */
  direction: "in" | "out" | "note";
  /** in: text | voice | file | action. out: the ManyChat flow (text, summary, saved, choice, task). */
  kind?: string;
  body?: string;
  result?: string;
  /** The quote draft after an AI turn, as JSON. */
  quote?: string;
}

export async function waLog(row: WaLogRow): Promise<void> {
  if (process.env.WA_LOG === "off") return;
  try {
    await rest("wa_log", {
      method: "POST",
      body: JSON.stringify({
        contact_id: row.contact_id,
        user_id: row.user_id ?? null,
        direction: row.direction,
        kind: row.kind ?? null,
        body: row.body ? row.body.slice(0, MAX_BODY) : null,
        result: row.result ? row.result.slice(0, 200) : null,
        quote: row.quote ? row.quote.slice(0, 8000) : null,
      }),
    });
    if (Math.random() < 0.02) await pruneLogs();
  } catch { /* the log is best effort */ }
}
