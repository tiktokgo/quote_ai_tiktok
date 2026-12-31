import { normalizePhone, sendTemplate, sendText } from "@/lib/wa-cloud/graph";
import { configFor } from "@/lib/wa-cloud/connections";
import { entitlementOf } from "@/lib/wa-cloud/entitlement";
import { recentMessages, rest, saveMessage } from "@/lib/wa-cloud/store";
import type { Business } from "@/lib/wa-cloud/receptionist/db";
import { decide, renderTemplate, sanitizeSettings, type MissedCallSettings } from "./settings";

/**
 * A call to the business's mobile was not answered and got forwarded to Tiktok's Twilio number.
 * The route answers Twilio at once (short line, hang up); this runs after it and sends the WhatsApp.
 * Log table: wa_cloud_missed_calls (tiktok-hq/docs/snippets/wa_cloud_receptionist.sql).
 */

export interface MissedCall {
  callSid: string;
  /** The caller, as Twilio gives it ("+9725…", or "anonymous" / empty when hidden). */
  from: string;
  /** Our Twilio number that received the call. */
  to: string;
  /** The number that forwarded the call, when the carrier passes it (SIP Diversion). Unknown in Israel. */
  forwardedFrom: string;
}

const enc = encodeURIComponent;

/**
 * Which business the call belongs to. First by ForwardedFrom (the owner's mobile), which would let ONE
 * Twilio number serve every business; else by the Twilio number itself (one number per business).
 */
export async function findBusinessForCall(call: MissedCall): Promise<{ business: Business; matchedBy: "forwarded_from" | "twilio_number" } | null> {
  const byField = async (field: "owner_phone" | "twilio_number", digits: string) => {
    const res = await rest(`wa_cloud_businesses?missed_call->>${field}=eq.${enc(digits)}&select=*&limit=1`);
    if (!res.ok) throw new Error(`wa_cloud_businesses read HTTP ${res.status}`);
    return ((await res.json()) as Business[])[0] ?? null;
  };
  const fwd = call.forwardedFrom ? normalizePhone(call.forwardedFrom) : null;
  if (fwd) {
    const b = await byField("owner_phone", fwd);
    if (b) return { business: b, matchedBy: "forwarded_from" };
  }
  const to = normalizePhone(call.to);
  if (to) {
    const b = await byField("twilio_number", to);
    if (b) return { business: b, matchedBy: "twilio_number" };
  }
  return null;
}

/** Record the call once. False = this CallSid was already handled (Twilio retried). */
export async function claimCall(call: MissedCall, phoneNumberId: string | null, caller: string | null): Promise<boolean> {
  const res = await rest("wa_cloud_missed_calls?on_conflict=call_sid", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify({
      call_sid: call.callSid,
      phone_number_id: phoneNumberId,
      caller,
      to_number: normalizePhone(call.to),
      forwarded_from: call.forwardedFrom ? normalizePhone(call.forwardedFrom) : null,
    }),
  });
  if (!res.ok) throw new Error(`wa_cloud_missed_calls write HTTP ${res.status}`);
  return ((await res.json()) as unknown[]).length > 0;
}

async function setOutcome(callSid: string, outcome: string): Promise<void> {
  const res = await rest(`wa_cloud_missed_calls?call_sid=eq.${enc(callSid)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ outcome: outcome.slice(0, 200) }),
  });
  if (!res.ok) console.error(`wa_cloud_missed_calls outcome HTTP ${res.status}`);
}

async function sentRecently(phoneNumberId: string, caller: string, days: number): Promise<boolean> {
  if (days <= 0) return false;
  const since = new Date(Date.now() - days * 86400_000).toISOString();
  const res = await rest(
    `wa_cloud_missed_calls?phone_number_id=eq.${enc(phoneNumberId)}&caller=eq.${enc(caller)}&outcome=like.sent*&at=gte.${enc(since)}&select=id&limit=1`,
  );
  if (!res.ok) throw new Error(`wa_cloud_missed_calls read HTTP ${res.status}`);
  return ((await res.json()) as unknown[]).length > 0;
}

/** The caller wrote to the business in the last 24 hours: WhatsApp allows free text without a template. */
async function windowOpen(phoneNumberId: string, caller: string): Promise<boolean> {
  const msgs = await recentMessages(phoneNumberId, caller, 20);
  const lastIn = [...msgs].reverse().find((m) => m.direction === "in");
  return !!lastIn?.at && Date.now() - Date.parse(lastIn.at) < 24 * 3600_000;
}

/** The business's settings; anything unreadable counts as "off". */
export function settingsOf(b: Business): MissedCallSettings {
  try {
    return sanitizeSettings(b.missed_call ?? {});
  } catch {
    return { ...sanitizeSettings({}), enabled: false };
  }
}

/** Demo page: save the settings of an existing business row. False = no such row yet. */
export async function saveSettings(phoneNumberId: string, s: MissedCallSettings): Promise<boolean> {
  if (s.twilio_number) {
    const res = await rest(`wa_cloud_businesses?missed_call->>twilio_number=eq.${enc(s.twilio_number)}&phone_number_id=neq.${enc(phoneNumberId)}&select=phone_number_id&limit=1`);
    if (!res.ok) throw new Error(`wa_cloud_businesses read HTTP ${res.status}`);
    if (((await res.json()) as unknown[]).length) throw new Error("twilio_number_taken");
  }
  const res = await rest(`wa_cloud_businesses?phone_number_id=eq.${enc(phoneNumberId)}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({ missed_call: s, updated_at: new Date().toISOString() }),
  });
  if (!res.ok) throw new Error(`wa_cloud_businesses write HTTP ${res.status}`);
  return ((await res.json()) as unknown[]).length > 0;
}

/** Demo page: the latest calls of one business (numbers and outcomes, no content). */
export async function recentCalls(phoneNumberId: string, limit = 15) {
  const res = await rest(`wa_cloud_missed_calls?phone_number_id=eq.${enc(phoneNumberId)}&select=call_sid,caller,forwarded_from,outcome,at&order=at.desc&limit=${limit}`);
  if (!res.ok) throw new Error(`wa_cloud_missed_calls read HTTP ${res.status}`);
  return (await res.json()) as { call_sid: string; caller: string | null; forwarded_from: string | null; outcome: string; at: string }[];
}

/** False = the trial ended / the add-on was cancelled in Tiktok (Bubble unreadable → true). */
export async function mayRun(business: Business): Promise<boolean> {
  return !business.bubble_user_id || (await entitlementOf(business.bubble_user_id))?.entitled !== false;
}

/** Decide and send. Returns a short outcome for the log ("sent:template", "skip:cooldown", …). */
export async function handleMissedCall(call: MissedCall, business: Business, opts: { claimed?: boolean } = {}): Promise<string> {
  const caller = /^\+?\d{8,15}$/.test(call.from.trim()) ? normalizePhone(call.from) : null;
  if (!opts.claimed && !(await claimCall(call, business.phone_number_id, caller))) return "skip:duplicate";

  let outcome: string;
  try {
    outcome = await send(call, business, caller);
  } catch (e) {
    outcome = `failed:${e instanceof Error ? e.message : String(e)}`;
  }
  await setOutcome(call.callSid, outcome);
  return outcome;
}

async function send(call: MissedCall, business: Business, caller: string | null): Promise<string> {
  // The env test number, or a business that connected its number (Embedded Signup).
  const cfg = await configFor(business.phone_number_id);
  if (!cfg) return "skip:no_token";
  if (!(await mayRun(business))) return "skip:not_entitled";
  const s = settingsOf(business);

  const d = decide(s, caller, {
    now: new Date(),
    sentRecently: caller ? await sentRecently(business.phone_number_id, caller, s.cooldown_days) : false,
    windowOpen: caller ? await windowOpen(business.phone_number_id, caller) : false,
  });
  if (!d.send) return `skip:${d.reason}`;

  const text = renderTemplate(s.template_text, business.company_name);
  const id = d.via === "text"
    ? await sendText(cfg, caller!, text)
    : await sendTemplate(cfg, caller!, s.template_name, s.language, [business.company_name]);
  await saveMessage({ phone_number_id: business.phone_number_id, customer: caller!, direction: "out", kind: d.via === "text" ? "text" : "template", body: text, wa_message_id: id });
  return `sent:${d.via}`;
}
