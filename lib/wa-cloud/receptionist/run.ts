import { sendText, showTyping } from "@/lib/wa-cloud/graph";
import { configFor } from "@/lib/wa-cloud/connections";
import { recentMessages, saveMessage, type CloudMessage } from "@/lib/wa-cloud/store";
import { claimAnswer, claimDraft, draftTaken, getBusiness, getConversation, isPaused, newConversation, patchConversation, OWNER_PAUSE_MS } from "./db";
import { runTurn } from "./engine";
import { saveToTiktok } from "./pricing";
import { addTask, draftTask, handoffTask, pausedToday } from "./followup";
import { alertOwner, draftText, handoffText } from "@/lib/wa-cloud/owner-alert";
import { entitlementOf } from "@/lib/wa-cloud/entitlement";

/**
 * Runs after the webhook has answered Meta (next/server `after`), once per incoming customer message.
 *
 * - Debounce: customers often send 2-3 short messages in a row. Each run waits a few seconds and only
 *   the run of the LATEST message answers, with all of them in the history. A message that arrives while the
 *   model is thinking makes that answer stale: it is dropped, and the newer message's run answers both.
 * - Dedupe: Meta retries webhooks; a message id that was already answered is skipped.
 * - The owner first: if the owner replied in the last 2 hours, or the bot handed the conversation over,
 *   the bot stays quiet.
 * - Only a number whose token Tiktok holds is answered: the env test number, or a business that connected
 *   through Embedded Signup (lib/wa-cloud/connections.ts).
 */

/** Short, so the chat feels quick: a message that comes later than this is caught by the second look, before sending. */
const DEBOUNCE_MS = 3000;
const ANSWERABLE = new Set(["text", "image", "button", "interactive", "audio", "document"]);

export interface Incoming {
  phoneNumberId: string;
  customer: string;
  messageId: string;
  kind: string;
}

/** The customer's latest message that gets an answer (a reaction or a sticker does not hold back the answer). */
const latestIn = (all: CloudMessage[]) => [...all].reverse().find((m) => m.direction === "in" && ANSWERABLE.has(m.kind ?? ""));

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function bodyOf(m: { body?: string | null; kind?: string | null }): string {
  if (m.body?.trim()) return m.body.trim();
  switch (m.kind) {
    case "image": return "[הלקוח שלח תמונה]";
    case "audio": return "[הלקוח שלח הקלטה קולית — אין לך את התוכן; בקש בעדינות לכתוב בהודעה]";
    case "document": return "[הלקוח שלח קובץ]";
    case "template": return "[נשלחה ללקוח הודעת פתיחה מהעסק]";
    default: return `[${m.kind ?? "הודעה"}]`;
  }
}

export async function handleIncoming(msg: Incoming, opts: { debounceMs?: number } = {}): Promise<string> {
  if (!ANSWERABLE.has(msg.kind)) return "skip:kind";
  const cfg = await configFor(msg.phoneNumberId);
  if (!cfg) return "skip:no_token";

  const business = await getBusiness(msg.phoneNumberId);
  if (!business?.enabled) return "skip:disabled";
  // The trial ended / the add-on was cancelled in Tiktok: stay quiet (Bubble unreadable → keep answering).
  if (business.bubble_user_id && (await entitlementOf(business.bubble_user_id))?.entitled === false) return "skip:not_entitled";

  await wait(opts.debounceMs ?? DEBOUNCE_MS);

  const [all, stored] = await Promise.all([
    recentMessages(msg.phoneNumberId, msg.customer, 40),
    getConversation(msg.phoneNumberId, msg.customer),
  ]);
  const lastIn = latestIn(all);
  if (lastIn?.wa_message_id !== msg.messageId) return "skip:newer_message";

  const conversation = stored ?? newConversation(msg.phoneNumberId, msg.customer);
  if (conversation.last_handled_id === msg.messageId) return "skip:duplicate";
  if (isPaused(conversation)) return "skip:owner";
  // The owner's 2 hours are over: the bot picks the conversation up again where it was.
  if (conversation.status === "owner") conversation.status = conversation.draft ? "draft_ready" : "collecting";

  const history = all
    .filter((m) => m.direction === "in" || m.direction === "out")
    .map((m) => ({ direction: m.direction as "in" | "out", body: bodyOf(m) }));

  const typing = showTyping(cfg, msg.messageId).catch((e) => console.error("[wa-cloud/receptionist] typing:", e instanceof Error ? e.message : e));
  const turn = await runTurn({ business, conversation, history, customerPhone: msg.customer });
  await typing;
  if (!turn.reply) return "skip:empty_reply";

  // The model took a few seconds. Look again: the owner may have answered from the phone meanwhile (then the bot
  // stays quiet), the customer may have written more (then that message's run answers), or another run may have
  // answered this message, or saved the draft in Tiktok.
  const [now, latest] = await Promise.all([
    getConversation(msg.phoneNumberId, msg.customer),
    recentMessages(msg.phoneNumberId, msg.customer, 40),
  ]);
  if (latestIn(latest)?.wa_message_id !== msg.messageId) return "skip:newer_message";
  if (now) {
    if (isPaused(now)) return "skip:owner";
    if (now.last_handled_id === msg.messageId) return "skip:duplicate";
    if (draftTaken(now.draft)) conversation.draft = now.draft;
  }
  const taken = draftTaken(conversation.draft);

  // Claim the message before sending, so a retried webhook that slipped past the check does not answer twice.
  conversation.last_handled_id = msg.messageId;
  conversation.facts = turn.facts;
  // Once the quote is saved in Tiktok it belongs to the owner: later details go to facts, not to a second quote.
  if (turn.draft && !taken) conversation.draft = turn.draft;
  if (turn.ready && conversation.status === "collecting") conversation.status = "draft_ready";
  const ownerOnIt = pausedToday(now?.paused_until ?? conversation.paused_until, OWNER_PAUSE_MS);
  if (turn.handoff) {
    conversation.status = "owner";
    conversation.paused_until = new Date(Date.now() + OWNER_PAUSE_MS).toISOString();
  }
  const mine = await claimAnswer(msg.phoneNumberId, msg.customer, msg.messageId, {
    status: conversation.status,
    facts: conversation.facts,
    ...(taken ? {} : { draft: conversation.draft }),
    ...(turn.handoff ? { paused_until: conversation.paused_until } : {}),
  });
  if (!mine) return "skip:duplicate";

  const sentId = await sendText(cfg, msg.customer, turn.reply);
  await saveMessage({ phone_number_id: msg.phoneNumberId, customer: msg.customer, direction: "out", kind: "text", body: turn.reply, wa_message_id: sentId });
  // The owner hears about it on Tiktok's WhatsApp (nothing is sent if the owner's contact or the flow is not set).
  if (turn.handoff) {
    const alert = await alertOwner(business, handoffText(msg.customer, lastIn?.body ?? ""));
    console.log(`[wa-cloud/receptionist] owner alert (handoff): ${alert}`);
    if (!ownerOnIt) {
      const task = await addTask(business.bubble_user_id, handoffTask(msg.customer, conversation.draft?.client?.name, lastIn?.body ?? ""));
      console.log(`[wa-cloud/receptionist] task (handoff): ${task}`);
    }
  }
  // Stage B, after the customer has the answer: price the draft from the business's own items and save it in Tiktok.
  let quoteCost = 0;
  if (conversation.status === "draft_ready" && conversation.draft && !taken && business.bubble_user_id) {
    const draft = conversation.draft;
    let claimed = false;
    try {
      claimed = await claimDraft(msg.phoneNumberId, msg.customer, draft);
      if (!claimed) return "answered:draft_taken";
      const saved = await saveToTiktok(draft, conversation.facts, business.bubble_user_id);
      claimed = false; // from here on the quote exists: never give the draft back for another save
      quoteCost = saved.costUsd;
      await patchConversation(msg.phoneNumberId, msg.customer, { draft: saved.draft });
      console.log(`[wa-cloud/receptionist] quote ${saved.draft.quote_id} saved for ${msg.customer}: ${saved.draft.price_note ?? ""}`);
      if (saved.draft.quote_url) {
        const alert = await alertOwner(business, draftText(msg.customer, saved.draft.title ?? "", saved.draft.quote_url, saved.draft.price_note));
        console.log(`[wa-cloud/receptionist] owner alert (draft): ${alert}`);
      }
      const task = await addTask(business.bubble_user_id, draftTask(msg.customer, saved.draft.client?.name, saved.draft.title ?? "", saved.draft.quote_url ?? ""));
      console.log(`[wa-cloud/receptionist] task (draft): ${task}`);
    } catch (e) {
      console.error("[wa-cloud/receptionist] save to Tiktok failed:", e instanceof Error ? e.message : e);
      // Not saved: let the customer's next message try again.
      if (claimed) await patchConversation(msg.phoneNumberId, msg.customer, { draft }).catch(() => {});
    }
  }
  console.log(`[wa-cloud/receptionist] answered ${msg.messageId} ready=${turn.ready} handoff=${turn.handoff} cost=${(turn.costUsd + quoteCost).toFixed(4)}`);
  return turn.handoff ? "answered:handoff" : turn.ready ? "answered:ready" : "answered";
}
