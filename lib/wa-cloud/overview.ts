import { rest } from "@/lib/wa-cloud/store";

/**
 * The portal's home ("סקירה"): this week's numbers and what is waiting for the owner.
 *   - handoff: the receptionist passed the conversation to the owner (complaint, asked for a person…) and the
 *     owner has not written in it since.
 *   - draft: a draft quote was saved in Tiktok for this customer.
 *   - no_reply: a missed call got the WhatsApp message, but the caller never wrote back.
 * Pure part (buildOverview) is separate from the reads, so it can be tested without Supabase.
 */

const DAY = 24 * 3600 * 1000;
const WEEK = 7 * DAY;
const WAIT_WINDOW = 14 * DAY;

export interface OvConversation {
  customer: string;
  status: string;
  draft: { title?: string; quote_url?: string; quote_id?: string } | null;
  facts: Record<string, string>;
  updated_at?: string;
}
export interface OvMessage { customer: string; direction: string; kind?: string | null; body?: string | null; at: string }
export interface OvCall { caller: string | null; outcome: string; at: string; call_sid: string }

export interface WaitingItem {
  kind: "handoff" | "draft" | "no_reply";
  customer: string;
  at: string;
  /** A short line: the customer's last words, the quote's title, … */
  text: string;
  quote_url?: string;
}
export interface Overview {
  /** conversations_prev: the same count for the week before, for the "↑ 4" next to it. */
  stats: { conversations: number; conversations_prev: number; missed_caught: number; drafts: number; waiting: number };
  waiting: WaitingItem[];
  /** The newest conversation and its last few messages, for the home page's chat preview. */
  latest: { customer: string; at: string; messages: { direction: "in" | "out"; kind?: string | null; body: string; at: string }[] } | null;
}

const t = (iso?: string | null) => (iso ? Date.parse(iso) : 0);

export function buildOverview(convs: OvConversation[], msgs: OvMessage[], calls: OvCall[], now = Date.now()): Overview {
  const real = calls.filter((c) => !c.call_sid.startsWith("SIM"));
  const byCustomer = new Map<string, OvMessage[]>();
  for (const m of msgs) {
    if (m.direction !== "in" && m.direction !== "out") continue;
    const list = byCustomer.get(m.customer) ?? [];
    list.push(m);
    byCustomer.set(m.customer, list);
  }
  for (const list of byCustomer.values()) list.sort((a, b) => t(a.at) - t(b.at));
  const lastOf = (c: string) => byCustomer.get(c)?.at(-1);
  const lastIn = (c: string) => [...(byCustomer.get(c) ?? [])].reverse().find((m) => m.direction === "in");

  const waiting: WaitingItem[] = [];
  for (const c of convs) {
    if (now - t(c.updated_at) > WAIT_WINDOW) continue;
    const last = lastOf(c.customer);
    const ownerSpoke = last?.direction === "out" && last.kind === "owner";
    if (c.status === "owner" && !ownerSpoke) {
      waiting.push({ kind: "handoff", customer: c.customer, at: last?.at ?? c.updated_at ?? "", text: (lastIn(c.customer)?.body ?? "").slice(0, 120) });
    } else if (c.draft?.quote_url) {
      const text = c.draft.title || Object.values(c.facts ?? {}).slice(0, 2).join(", ");
      waiting.push({ kind: "draft", customer: c.customer, at: c.updated_at ?? "", text: text.slice(0, 120), quote_url: c.draft.quote_url });
    }
  }
  // A caller who got the message and did not write back: once per caller, the latest call.
  const seen = new Set(waiting.map((w) => w.customer));
  for (const call of real) {
    if (!call.caller || !call.outcome.startsWith("sent:") || now - t(call.at) > WAIT_WINDOW || seen.has(call.caller)) continue;
    seen.add(call.caller);
    const wrote = (byCustomer.get(call.caller) ?? []).some((m) => m.direction === "in" && t(m.at) >= t(call.at));
    if (!wrote) waiting.push({ kind: "no_reply", customer: call.caller, at: call.at, text: "" });
  }
  waiting.sort((a, b) => t(b.at) - t(a.at));

  const customersIn = (from: number, to: number) =>
    new Set(msgs.filter((m) => m.direction === "in" && now - t(m.at) > from && now - t(m.at) <= to).map((m) => m.customer)).size;

  let latest: Overview["latest"] = null;
  for (const [customer, list] of byCustomer) {
    const last = list.at(-1)!;
    if (!list.some((m) => m.direction === "in")) continue;
    if (!latest || t(last.at) > t(latest.at)) {
      latest = {
        customer,
        at: last.at,
        messages: list.filter((m) => m.body).slice(-4).map((m) => ({ direction: m.direction as "in" | "out", kind: m.kind, body: (m.body ?? "").slice(0, 300), at: m.at })),
      };
    }
  }

  return {
    latest,
    stats: {
      conversations: customersIn(-1, WEEK),
      conversations_prev: customersIn(WEEK, 2 * WEEK),
      missed_caught: real.filter((c) => c.outcome.startsWith("sent:") && now - t(c.at) <= WEEK).length,
      drafts: convs.filter((c) => c.draft?.quote_id && now - t(c.updated_at) <= WEEK).length,
      waiting: waiting.length,
    },
    waiting,
  };
}

export async function overviewOf(phoneNumberId: string, now = Date.now()): Promise<Overview> {
  const pn = encodeURIComponent(phoneNumberId);
  const since = encodeURIComponent(new Date(now - WAIT_WINDOW).toISOString());
  const [c, m, k] = await Promise.all([
    rest(`wa_cloud_conversations?phone_number_id=eq.${pn}&updated_at=gte.${since}&select=customer,status,facts,draft,updated_at&order=updated_at.desc&limit=200`),
    rest(`wa_cloud_messages?phone_number_id=eq.${pn}&at=gte.${since}&direction=in.(in,out)&select=customer,direction,kind,body,at&order=at.desc&limit=1000`),
    rest(`wa_cloud_missed_calls?phone_number_id=eq.${pn}&at=gte.${since}&select=call_sid,caller,outcome,at&order=at.desc&limit=300`),
  ]);
  for (const r of [c, m, k]) if (!r.ok) throw new Error(`overview read HTTP ${r.status}`);
  return buildOverview((await c.json()) as OvConversation[], (await m.json()) as OvMessage[], (await k.json()) as OvCall[], now);
}
