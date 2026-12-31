import { rest } from "@/lib/wa-cloud/store";
import type { QuoteV2 } from "@/lib/v2/quote";

/**
 * Receptionist state in Supabase (tiktok-hq/docs/snippets/wa_cloud_receptionist.sql):
 *  - wa_cloud_businesses: one row per connected WhatsApp number (phone_number_id) — who the business is,
 *    its profession and rules, and whether the bot answers.
 *  - wa_cloud_conversations: one row per (number, customer) — what the bot collected so far, the draft,
 *    and whether the owner took over.
 */

export interface Business {
  phone_number_id: string;
  company_name: string;
  profession: string;
  /** Free text from the owner: service areas, minimum job, hours, things not to promise. */
  rules: string;
  /** Extra questions the owner wants asked, one per line. */
  extra_questions: string;
  enabled: boolean;
  /** The name the bot introduces itself with ("אבי"); empty = just "the digital assistant of …". */
  assistant_name: string;
  /** Bubble user the drafts are saved for (stage B). */
  bubble_user_id: string | null;
  /** "לא עניתם? וואטסאפ אוטומטי" settings (lib/wa-cloud/missed-call/settings.ts); null = never set. */
  missed_call?: unknown;
  /** The owner's ManyChat contact on Tiktok's WhatsApp: "a customer asked for you" / "draft ready" go there (owner-alert.ts). */
  owner_manychat_id?: string | null;
}

/** The draft as the bot laid it out, and once saved in Tiktok (stage B): its id, the owner's link, where the prices came from. */
export type Draft = Partial<QuoteV2> & {
  quote_id?: string;
  quote_url?: string;
  price_note?: string;
  /** Set while the draft is being priced and saved in Tiktok, so a second run does not save it twice (claimDraft). */
  saving_at?: string;
};

export type ConversationStatus = "collecting" | "draft_ready" | "owner";

export interface Conversation {
  phone_number_id: string;
  customer: string;
  status: ConversationStatus;
  /** What the bot learned, as short "question → answer" notes. */
  facts: Record<string, string>;
  draft: Draft | null;
  /** The owner replied himself: the bot stays quiet until this time. */
  paused_until: string | null;
  /** The last incoming message the bot answered (dedupe of Meta retries). */
  last_handled_id: string | null;
  updated_at?: string;
}

const enc = encodeURIComponent;

export async function getBusiness(phoneNumberId: string): Promise<Business | null> {
  const res = await rest(`wa_cloud_businesses?phone_number_id=eq.${enc(phoneNumberId)}&select=*&limit=1`);
  if (!res.ok) throw new Error(`wa_cloud_businesses read HTTP ${res.status}`);
  const rows = (await res.json()) as Business[];
  return rows[0] ?? null;
}

export async function getConversation(phoneNumberId: string, customer: string): Promise<Conversation | null> {
  const res = await rest(
    `wa_cloud_conversations?phone_number_id=eq.${enc(phoneNumberId)}&customer=eq.${enc(customer)}&select=*&limit=1`,
  );
  if (!res.ok) throw new Error(`wa_cloud_conversations read HTTP ${res.status}`);
  const rows = (await res.json()) as Conversation[];
  return rows[0] ?? null;
}

export function newConversation(phoneNumberId: string, customer: string): Conversation {
  return { phone_number_id: phoneNumberId, customer, status: "collecting", facts: {}, draft: null, paused_until: null, last_handled_id: null };
}

/**
 * Insert the row for (number, customer), or change ONLY the given fields of an existing one. The bot, the owner
 * (from the phone) and the portal write to the same row at the same time: each writes just what it decided,
 * so a slow run never puts an old value back over someone else's.
 */
export async function patchConversation(phoneNumberId: string, customer: string, fields: Partial<Omit<Conversation, "phone_number_id" | "customer">>): Promise<void> {
  const res = await rest("wa_cloud_conversations?on_conflict=phone_number_id,customer", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ ...fields, phone_number_id: phoneNumberId, customer, updated_at: new Date().toISOString() }),
  });
  if (!res.ok) throw new Error(`wa_cloud_conversations write HTTP ${res.status}`);
}

/**
 * Take the right to answer one message and write what the bot decided. False = another run already answered it
 * (Meta delivered the same message twice); checked by the database in one step, so it is never sent twice.
 */
export async function claimAnswer(phoneNumberId: string, customer: string, messageId: string, fields: Partial<Omit<Conversation, "phone_number_id" | "customer" | "last_handled_id">>): Promise<boolean> {
  const made = await rest("wa_cloud_conversations?on_conflict=phone_number_id,customer", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify({ phone_number_id: phoneNumberId, customer }),
  });
  if (!made.ok) throw new Error(`wa_cloud_conversations insert HTTP ${made.status}`);
  const res = await rest(
    `wa_cloud_conversations?phone_number_id=eq.${enc(phoneNumberId)}&customer=eq.${enc(customer)}&or=${enc(`(last_handled_id.is.null,last_handled_id.neq."${messageId}")`)}`,
    { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ ...fields, last_handled_id: messageId, updated_at: new Date().toISOString() }) },
  );
  if (!res.ok) throw new Error(`wa_cloud_conversations answer claim HTTP ${res.status}`);
  return ((await res.json()) as unknown[]).length > 0;
}

/** A run that was cut off leaves its claim behind; after this long another run may take the draft. */
const CLAIM_MS = 5 * 60 * 1000;

/** The draft is in Tiktok, or another run is saving it right now. */
export function draftTaken(d: Draft | null, now = Date.now()): boolean {
  return !!d && (!!d.quote_id || (!!d.saving_at && now - Date.parse(d.saving_at) < CLAIM_MS));
}

/** Take the draft for saving in Tiktok. False = already saved, or another run has it (checked by the database, in one step). */
export async function claimDraft(phoneNumberId: string, customer: string, draft: Draft): Promise<boolean> {
  const stale = new Date(Date.now() - CLAIM_MS).toISOString();
  const res = await rest(
    `wa_cloud_conversations?phone_number_id=eq.${enc(phoneNumberId)}&customer=eq.${enc(customer)}&draft->>quote_id=is.null&or=${enc(`(draft->>saving_at.is.null,draft->>saving_at.lt."${stale}")`)}`,
    { method: "PATCH", headers: { Prefer: "return=representation" }, body: JSON.stringify({ draft: { ...draft, saving_at: new Date().toISOString() } }) },
  );
  if (!res.ok) throw new Error(`wa_cloud_conversations claim HTTP ${res.status}`);
  return ((await res.json()) as unknown[]).length > 0;
}

export const OWNER_PAUSE_MS = 2 * 3600 * 1000;

/** The owner wrote to the customer himself: the bot keeps quiet in this conversation for 2 hours. */
export async function pauseForOwner(phoneNumberId: string, customer: string): Promise<void> {
  await patchConversation(phoneNumberId, customer, { paused_until: new Date(Date.now() + OWNER_PAUSE_MS).toISOString() });
}

/** Portal "להחזיר את המזכירה": end the owner's quiet time now; the bot answers the customer's next message. */
export async function resumeConversation(phoneNumberId: string, customer: string): Promise<boolean> {
  const c = await getConversation(phoneNumberId, customer);
  if (!c) return false;
  await patchConversation(phoneNumberId, customer, {
    paused_until: null,
    ...(c.status === "owner" ? { status: c.draft ? "draft_ready" as const : "collecting" as const } : {}),
  });
  return true;
}

export function isPaused(c: Conversation, now = Date.now()): boolean {
  return !!c.paused_until && Date.parse(c.paused_until) > now;
}

/** Demo page only: create or update the business row of the env number. */
export async function saveBusiness(b: Business): Promise<void> {
  const res = await rest("wa_cloud_businesses?on_conflict=phone_number_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({ ...b, updated_at: new Date().toISOString() }),
  });
  if (!res.ok) throw new Error(`wa_cloud_businesses write HTTP ${res.status}`);
}

/** Everything customers wrote to a number: what the bot collected, the messages, the calls. */
export async function deleteCustomerData(phoneNumberId: string): Promise<void> {
  for (const table of ["wa_cloud_conversations", "wa_cloud_messages", "wa_cloud_missed_calls"]) {
    const res = await rest(`${table}?phone_number_id=eq.${enc(phoneNumberId)}`, { method: "DELETE" });
    if (!res.ok) throw new Error(`${table} delete HTTP ${res.status}`);
  }
}

/** Demo page only: start a test conversation over (its state and its message log). */
export async function resetConversation(phoneNumberId: string, customer: string): Promise<void> {
  const q = `phone_number_id=eq.${enc(phoneNumberId)}&customer=eq.${enc(customer)}`;
  for (const table of ["wa_cloud_conversations", "wa_cloud_messages"]) {
    const res = await rest(`${table}?${q}`, { method: "DELETE" });
    if (!res.ok) throw new Error(`${table} delete HTTP ${res.status}`);
  }
}
