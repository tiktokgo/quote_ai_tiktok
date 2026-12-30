import { rest } from "@/lib/wa-cloud/store";
import type { Business } from "@/lib/wa-cloud/receptionist/db";

/**
 * The receptionist tells the owner, on Tiktok's own WhatsApp (the same chat as the quote bot, through ManyChat),
 * when something needs them: a customer asked for a person, or a draft quote is ready.
 *
 * - The owner's ManyChat contact comes from the portal token (Bubble sends Current User's Manychat_id) and is kept
 *   on the business row (owner_manychat_id) when the portal opens.
 * - The text goes into the ManyChat custom field `wa_owner_alert`; the flow MANYCHAT_FLOW_OWNER_ALERT sends it.
 *   That flow starts with an approved WhatsApp template ({{1}} = the field), because the owner may not have written
 *   to Tiktok in the last 24 hours. Template variables can't hold line breaks, so the text is one line.
 * - Nothing is set → nothing is sent ("skip:…"). Never throws: an alert must not break the customer's answer.
 * - Only the owner gets it. Nothing here writes to the customer.
 */

const API = "https://api.manychat.com/fb";
const FIELD = "wa_owner_alert";
const MAX = 900;

async function manychat(path: string, body: Record<string, unknown>): Promise<void> {
  const key = process.env.MANYCHAT_API_KEY;
  if (!key) throw new Error("MANYCHAT_API_KEY not configured");
  const res = await fetch(`${API}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok || /"status"\s*:\s*"error"/.test(text)) throw new Error(`manychat ${path} HTTP ${res.status}: ${text.slice(0, 200)}`);
}

/** One line for a WhatsApp template variable: no line breaks, no tabs, no runs of 4+ spaces. */
export function oneLine(text: string): string {
  const t = text.replace(/[\r\n\t]+/g, " · ").replace(/ {2,}/g, " ").trim();
  return t.length > MAX ? `${t.slice(0, MAX - 1)}…` : t;
}

/** 9725… → 05… for the owner's eyes. */
const local = (p: string) => (p.startsWith("972") ? "0" + p.slice(3) : "+" + p);

export function handoffText(customer: string, lastWords: string): string {
  const said = lastWords.trim() ? ` "${lastWords.trim().slice(0, 200)}"` : "";
  return oneLine(`🙋 לקוח ביקש לדבר איתך: ${local(customer)}.${said} לענות לו: https://wa.me/${customer}`);
}

export function draftText(customer: string, title: string, quoteUrl: string, priceNote = ""): string {
  return oneLine(`📄 טיוטת הצעה מוכנה${title ? `: ${title}` : ""} (${local(customer)}).${priceNote ? ` ${priceNote}` : ""} לבדוק ולשלוח: ${quoteUrl}`);
}

export async function alertOwner(business: Business, text: string): Promise<string> {
  const flow = process.env.MANYCHAT_FLOW_OWNER_ALERT;
  const contact = business.owner_manychat_id ?? "";
  if (!flow) return "skip:no_flow";
  if (!/^\d{1,20}$/.test(contact)) return "skip:no_contact";
  try {
    const subscriber_id = Number(contact);
    await manychat("/subscriber/setCustomFieldByName", { subscriber_id, field_name: FIELD, field_value: oneLine(text) });
    await manychat("/sending/sendFlow", { subscriber_id, flow_ns: flow });
    return "sent";
  } catch (e) {
    console.error("[wa-cloud/owner-alert]", e instanceof Error ? e.message : e);
    return "failed";
  }
}

/** Keeps the owner's ManyChat contact on the business row (called when the portal opens). */
export async function rememberOwnerContact(phoneNumberId: string, manychatId: string, current?: string | null): Promise<void> {
  if (!/^\d{1,20}$/.test(manychatId) || manychatId === current) return;
  const res = await rest(`wa_cloud_businesses?phone_number_id=eq.${encodeURIComponent(phoneNumberId)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ owner_manychat_id: manychatId }),
  });
  if (!res.ok) console.error(`[wa-cloud/owner-alert] remember contact HTTP ${res.status}`);
}
