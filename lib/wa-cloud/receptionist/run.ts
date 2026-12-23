import { envConfig, sendText } from "@/lib/wa-cloud/graph";
import { recentMessages, saveMessage } from "@/lib/wa-cloud/store";
import { getBusiness, getConversation, isPaused, newConversation, saveConversation, OWNER_PAUSE_MS } from "./db";
import { runTurn } from "./engine";

/**
 * Runs after the webhook has answered Meta (next/server `after`), once per incoming customer message.
 *
 * - Debounce: customers often send 2-3 short messages in a row. Each run waits a few seconds and only
 *   the run of the LATEST message answers, with all of them in the history.
 * - Dedupe: Meta retries webhooks; a message id that was already answered is skipped.
 * - The owner first: if the owner replied in the last 2 hours, or the bot handed the conversation over,
 *   the bot stays quiet.
 * - Only the number whose token Tiktok holds is answered. Until Embedded Signup stores a token per
 *   business, that is the env number (the test number).
 */

const DEBOUNCE_MS = 4000;
const ANSWERABLE = new Set(["text", "image", "button", "interactive", "audio", "document"]);

export interface Incoming {
  phoneNumberId: string;
  customer: string;
  messageId: string;
  kind: string;
}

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
  const cfg = envConfig();
  if (!cfg || cfg.phoneNumberId !== msg.phoneNumberId) return "skip:no_token";

  const business = await getBusiness(msg.phoneNumberId);
  if (!business?.enabled) return "skip:disabled";

  await wait(opts.debounceMs ?? DEBOUNCE_MS);

  const all = await recentMessages(msg.phoneNumberId, msg.customer, 40);
  const lastIn = [...all].reverse().find((m) => m.direction === "in");
  if (lastIn?.wa_message_id !== msg.messageId) return "skip:newer_message";

  const conversation = (await getConversation(msg.phoneNumberId, msg.customer)) ?? newConversation(msg.phoneNumberId, msg.customer);
  if (conversation.last_handled_id === msg.messageId) return "skip:duplicate";
  if (isPaused(conversation)) return "skip:owner";
  // The owner's 2 hours are over: the bot picks the conversation up again where it was.
  if (conversation.status === "owner") conversation.status = conversation.draft ? "draft_ready" : "collecting";

  const history = all
    .filter((m) => m.direction === "in" || m.direction === "out")
    .map((m) => ({ direction: m.direction as "in" | "out", body: bodyOf(m) }));

  const turn = await runTurn({ business, conversation, history, customerPhone: msg.customer });
  if (!turn.reply) return "skip:empty_reply";

  // Claim the message before sending, so a retried webhook that slipped past the check does not answer twice.
  conversation.last_handled_id = msg.messageId;
  conversation.facts = turn.facts;
  if (turn.draft) conversation.draft = turn.draft;
  if (turn.ready && conversation.status === "collecting") conversation.status = "draft_ready";
  if (turn.handoff) {
    conversation.status = "owner";
    conversation.paused_until = new Date(Date.now() + OWNER_PAUSE_MS).toISOString();
  }
  await saveConversation(conversation);

  const sentId = await sendText(cfg, msg.customer, turn.reply);
  await saveMessage({ phone_number_id: msg.phoneNumberId, customer: msg.customer, direction: "out", kind: "text", body: turn.reply, wa_message_id: sentId });
  console.log(`[wa-cloud/receptionist] answered ${msg.messageId} ready=${turn.ready} handoff=${turn.handoff} cost=$${turn.costUsd.toFixed(4)}`);
  return turn.handoff ? "answered:handoff" : turn.ready ? "answered:ready" : "answered";
}
