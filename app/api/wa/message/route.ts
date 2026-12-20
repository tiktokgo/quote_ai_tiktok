import { NextRequest, after } from "next/server";
import OpenAI from "openai";
import { safeEqual } from "@/lib/auth";
import { transcribeWithUsage } from "@/lib/voiceQuote";
import { track, costUsd } from "@/lib/v2/track";
import { runTurn } from "@/lib/wa/ai";
import { lookupUser, saveQuote, addExpense, createTask } from "@/lib/wa/bubble";
import { reply, endConversation, startConversation, hasSavedFlow, hasChoiceFlow, hasTaskFlow, contactInfo, OPT_OUT_TAG } from "@/lib/wa/manychat";
import { loadSession, saveSession, deleteSession } from "@/lib/wa/session";
import type { WaSession } from "@/lib/wa/session";
import { formatSummary } from "@/lib/wa/summary";
import { isVoiceUrl, downloadVoice, fileKind } from "@/lib/wa/audio";
import { routerMode, classify, isReceiptImage, isScreenshot } from "@/lib/wa/router";
import { burstCount, answeredRecently, firstInBurst, wonClaim } from "@/lib/wa/batch";
import { extractTask, formatTask } from "@/lib/wa/task";
import { storePhoto, MAX_QUOTE_PHOTOS } from "@/lib/wa/photo";
import { waLog } from "@/lib/wa/log";
import type { WaUser } from "@/lib/wa/bubble";

// Transcription + up to 3 gpt-4o calls, after the response was sent. An expense waits ~15s for the rest of a burst (the first file is answered at once).
export const maxDuration = 60;

/**
 * POST /api/wa/message — called by a ManyChat External Request (tiktok-hq/docs/whatsapp-quote.md).
 * Header x-wa-secret: WA_WEBHOOK_SECRET.
 * Body: { contact_id, text?, audio_url?, action?: "start" | "save" | "cancel" | "message" | "assist" | "human" }
 * "assist" / "human" = the router's buttons when it was not sure (MANYCHAT_FLOW_CHOICE).
 * WA_ROUTER_MODE (lib/wa/router.ts) decides what happens to a message outside an open quote.
 * action "message" = read the last message from ManyChat (the Default Reply router sends this).
 * Answers at once ({ ok: true }) and replies on WhatsApp through the ManyChat API,
 * because ManyChat stops waiting after ~10s.
 */

const SIGNUP_URL = () => process.env.WA_SIGNUP_URL || "https://app.tik-tok.co.il";
const PURCHASE_URL = () => process.env.WA_PURCHASE_URL || "https://app.tik-tok.co.il/purchase";
/** The "what can I do here" menu goes to the same contact at most once a month. */
const MENU_EVERY_MS = 30 * 24 * 3600 * 1000;
/** An open task draft takes corrections for this long; after it a free message is routed anew. */
const TASK_IDLE_MS = 30 * 60 * 1000;

/**
 * An open quote draft takes edits for this long. After it a new message is most likely about
 * something else (a quote written at 8:00, a receipt sent at 18:00), so it is routed anew and the
 * draft is closed. Router "on" only: without the router a message outside a quote gets no answer.
 * The save button of the old summary answers "not open any more".
 */
const QUOTE_IDLE_MS = Math.max(60_000, Number(process.env.WA_QUOTE_IDLE_MS ?? 2 * 3600 * 1000) || 2 * 3600 * 1000);
/** Photos that come this soon after a save are meant for the quote that was just saved. */
const AFTER_SAVE_MS = 30 * 60 * 1000;
/** Between the message for the client and "saved" (they share one ManyChat field). */
const FORWARD_GAP_MS = Math.max(0, Number(process.env.WA_FORWARD_GAP_MS ?? 2000) || 0);
/** Receipts waiting for an answer in one draft. */
const MAX_ASK_FILES = 10;

/** How long a message waits for the next one of the same burst before the AI answers. */
const BURST_WAIT_MS = Math.max(0, Number(process.env.WA_BURST_WAIT_MS ?? 2500) || 0);

const T = {
  start: "🎤 ספרו לי על הצעת המחיר: למי, מה העבודה וכמה זה עולה. אפשר לכתוב או להקליט.",
  noAccount: () => `כדי ליצור הצעת מחיר מוואטסאפ צריך משתמש בתיקתוק, עם מספר הטלפון הזה.\nפותחים כאן, בחינם: ${SIGNUP_URL()}`,
  upgrade: `ניצלת את 5 ההצעות החינמיות. כדי להמשיך ליצור הצעות עם AI, אפשר לשדרג את המנוי באפליקציה של תיקתוק או דרך הקישור הבא:
${PURCHASE_URL()}`,
  noSpeech: "לא הצלחתי לשמוע את ההקלטה 🙈 אפשר לנסות שוב, או לכתוב.",
  nothingToSave: "עוד אין הצעה לשמור. ספרו לי למי ההצעה ומה העבודה.",
  /**
   * A message the owner forwards to the client as it is (long press → forward): sent on its own, before "saved",
   * so it carries nothing that is only for the owner. Fixed wording, no AI. Only when Bubble sent the client's link.
   */
  forClient: (q: { client?: string; title?: string; company?: string; url: string }) => {
    const title = (q.title ?? "").replace(/^הצעת מחיר\s*[—–:-]?\s*/, "").trim();
    return [
      q.client ? `שלום ${q.client},` : "שלום,",
      title ? `מצורפת הצעת המחיר: ${title}.` : "מצורפת הצעת המחיר.",
      "לצפייה ולאישור ההצעה:",
      q.url,
      "",
      "אשמח לענות על כל שאלה.",
      ...(q.company ? [q.company] : []),
    ].join("\n");
  },
  // With the client's link (ready_url from Bubble) there are two links; without it, the one message as before.
  saved: (url?: string, readyUrl?: string, forwarded = false) =>
    (url && readyUrl
      ? `✅ הצעת המחיר נשמרה בתיקתוק.\n\n${forwarded ? "👆 ההודעה שמעל מוכנה ללקוח: לחיצה ארוכה עליה, ואז \"העבר\".\n\n" : ""}לעריכה ולתצוגה מקדימה (רק לך):\n${url}\n\nהקישור להצעה המוכנה, להעביר ללקוח:\n${readyUrl}\n\n`
      : `✅ הצעת המחיר נשמרה כטיוטה בתיקתוק.${url ? `\nלצפייה, עריכה ושליחה ללקוח:\n${url}` : ""}\n\n`) +
    (hasSavedFlow() ? "רוצים להכין עוד הצעה? 👇" : "רוצים להכין עוד הצעה? כתבו \"התחלה\"."),
  cancelled: "ההצעה בוטלה. כדי להתחיל חדשה כתבו \"התחלה\".",
  expired: "ההצעה הזו כבר לא פתוחה. כדי להתחיל חדשה כתבו \"התחלה\".",
  error: "משהו השתבש אצלנו 😕 נסו שוב בעוד רגע.",
  fileInQuote: "📎 קיבלתי קובץ, אבל להצעת מחיר אפשר לצרף רק תמונות.\nכדי לשמור את הקובץ כהוצאה, סיימו קודם את ההצעה (\"שמור\" או \"ביטול\") ושלחו אותו שוב.",
  // A receipt-looking image while a quote is open: ask, never guess (an invoice in a client's quote, or a job photo in the expenses).
  fileAsk: (n: number) => `🧾 ${n > 1 ? "התמונות נראות" : "התמונה נראית"} כמו קבלה או חשבונית, ויש הצעת מחיר פתוחה.\nמה לעשות ${n > 1 ? "איתן" : "איתה"}?\n\n*1* - לשמור כהוצאה\n*2* - לצרף להצעת המחיר`,
  askExpense: (n: number) => `✅ ${n > 1 ? `${n} קבצים נשמרו כהוצאות` : "נשמר כהוצאה"}. הצעת המחיר עדיין פתוחה.`,
  // Photos that came before the quote's details. ManyChat does not pass a photo's caption on, and people write the whole request there.
  photoNoDetails: "📷 קיבלתי, ואצרף את התמונות להצעת המחיר.\n\nעכשיו כתבו או הקליטו את פרטי ההצעה *בהודעה נפרדת*: למי, מה העבודה וכמה זה עולה.\n(טקסט שנכתב מתחת לתמונה לא מגיע אליי.)",
  // Photos right after a quote was saved: the user means that quote, and the bot cannot change a saved quote.
  photoAfterSave: "📷 קיבלתי את התמונות. ההצעה כבר נשמרה, ולהצעה שנשמרה אני לא יכול להוסיף תמונות מכאן: מוסיפים אותן באפליקציה, דרך קישור העריכה שקיבלתם.\n\nרוצים הצעה חדשה עם התמונות האלה? כתבו או הקליטו את הפרטים *בהודעה נפרדת*.\nבפעם הבאה: שלחו את התמונות לפני שלוחצים \"יצירת הצעה\".",
  photosTotal: (n: number, total: number) => `📷 סה״כ נוספו ${n} תמונות להצעה (${total} מתוך ${MAX_QUOTE_PHOTOS}).`,
  photoAdded: (n: number) => `📷 התמונה נוספה להצעה (${n} מתוך ${MAX_QUOTE_PHOTOS}).`,
  photoFull: `📷 בהצעה כבר יש ${MAX_QUOTE_PHOTOS} תמונות, וזה המקסימום. את התמונה הזו לא הוספתי.`,
  photoType: "📷 לא הצלחתי לקרוא את התמונה. נסו לשלוח אותה שוב כתמונה רגילה (לא כקובץ).",
  photoSize: "📷 התמונה גדולה מדי. נסו לשלוח אותה כתמונה רגילה ולא כקובץ.",
  // Router (WA_ROUTER_MODE=on)
  choice: "לא הייתי בטוח מה צריך 🙂 להכין הצעת מחיר, או להעביר לנציג?",
  human: "👤 העברתי לנציג, נחזור אליך כאן בהקדם.",
  assistStale: "🙂 כתבו או הקליטו מה צריך, למשל \"תכין לי הצעה ל...\", ואני על זה.",
  // "קבלה" / "חשבונית" with no file is often a request to issue one for a client (found 2026-12-09), so say both.
  sendFile: "📎 כדי להוסיף הוצאה: שלחו כאן תמונה או PDF של הקבלה, ואני אוסיף אותה להוצאות.\n\nרציתם להפיק קבלה או חשבונית ללקוח? את זה עושים באפליקציה של תיקתוק, מכאן אני עוד לא מפיק מסמכים.",
  expenseFirst: "✅ התקבל! אפשר לשלוח עוד, גם כמה ביחד 📎",
  expenseTotal: (n: number) => `✅ סה״כ התקבלו ${n} קבצים`,
  expenseLimit: `ניצלת את 5 המסמכים החינמיים. כדי להמשיך להוסיף הוצאות מוואטסאפ, אפשר לשדרג את המנוי באפליקציה של תיקתוק או דרך הקישור הבא:
${PURCHASE_URL()}`,
  expenseNoUser: "לא מצאנו חשבון תיקתוק שמחובר לוואטסאפ הזה 🙁 פנו אלינו ונסדר את זה",
  // Tasks and meetings (phase 2)
  taskSaved: "✅ נשמר במשימות שלך בתיקתוק.",
  taskCancelled: "בוטל, לא נשמר כלום.",
  fileInTask: "📎 קיבלתי קובץ, אבל עכשיו אנחנו באמצע משימה. כתבו \"שמור\" או \"ביטול\", ואז שלחו את הקובץ שוב.",
  newQuote: (old: string) => `📝 מתחיל הצעה חדשה. הטיוטה "${old}" לא נשמרה.`,
  // A support message, once per MENU_EVERY_MS per contact.
  menu: `היי 👋 קיבלנו את ההודעה, ונציג אמיתי (לא בוט 🙂) יחזור אליך בהקדם.

אגב, כאן בוואטסאפ אפשר גם:
📝 *הצעת מחיר*: לכתוב או להקליט, למשל "תכין הצעה לצביעת דירה ל..."
🧾 *הוצאה*: לשלוח צילום של קבלה, והיא נכנסת להוצאות העסק
📅 *משימה או פגישה*: "תזכיר לי מחר בעשר להתקשר לדני", והיא נכנסת ליומן`,
  // No account linked to this number: maybe there is one on another number (a person links it).
  menuNoAccount: () => `היי 👋 קיבלנו את ההודעה, ונציג אמיתי (לא בוט 🙂) יחזור אליך בהקדם.

לא מצאנו חשבון תיקתוק שמחובר למספר הזה.
• *כבר יש לך חשבון?* הנציג יחבר אותו
• *עוד אין?* פותחים כאן בחינם: ${SIGNUP_URL()}

עם חשבון, אפשר כאן בוואטסאפ:
📝 הצעת מחיר, בכתב או בהקלטה
🧾 הוצאה: צילום של קבלה
📅 משימה או פגישה ביומן`,
};

// Typed words that act like the buttons.
const SAVE_WORDS = /^(שמור|לשמור|שמירה|אישור|מאשר|מאשרת)[.!]?$/;
const CANCEL_WORDS = /^(ביטול|בטל|לבטל)[.!]?$/;
/** A new quote request ("תכין לי הצעת מחיר ל...", "צריך הצעה חדשה") — not an edit of the open draft. */
const NEW_QUOTE_WORDS = /^(תכין|תכיני|תכינו|הכן|תיצור|צור|תעשה|תוציא|תפיק|אני צריך|צריך|בוא נכין|נכין)(\s.{0,25})?\sהצע(ה|ת)|^(.{0,15}\s)?הצע(ה|ת מחיר) חדשה?(?![א-ת])/;
/** A message that is only a greeting: the one place the monthly "what can I do here" menu fits. */
const GREETING = /^((היי|הי|שלום|אהלן|הלו|בוקר טוב|ערב טוב|צהריים טובים|מה נשמע|מה קורה|מה שלומך|hi|hello|hey)[\s!.,?🙂😊👋]*){1,3}$/iu;
/** Asking to see the open quote again. */
const SHOW_WORDS = /(איפה|תראה|תראי|שלח|תשלח|לשלוח|לראות|הראה).{0,20}הצעה|^(איפה|ההצעה)\??$/;
/** Answers to T.fileAsk. */
/** The caption of ManyChat's "change something" button. ManyChat answers the click itself ("מה לשנות?"); the text is not a request. */
const EDIT_BUTTON = /^לשנות\s*\/\s*להוסיף משהו[.!]?$/;
const AS_EXPENSE = /^(1|הוצאה|כהוצאה|לשמור כהוצאה|הוצאות)[.!]?$/;
const AS_PHOTO = /^(2|להצעה|לצרף|לצרף להצעה|לצרף להצעת המחיר|הצעה)[.!]?$/;
const ACTIONS = ["start", "save", "cancel", "message", "assist", "human"];
interface Body {
  contact_id?: unknown;
  text?: unknown;
  audio_url?: unknown;
  action?: unknown;
}

export async function POST(req: NextRequest) {
  const secret = process.env.WA_WEBHOOK_SECRET;
  if (!secret) return Response.json({ ok: false, error: "not_configured" }, { status: 503 });
  if (!safeEqual(req.headers.get("x-wa-secret") ?? "", secret)) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }

  let body: Body;
  try {
    body = await req.json();
  } catch {
    return Response.json({ ok: false, error: "invalid_json" }, { status: 400 });
  }
  const contactId = String(body.contact_id ?? "").trim();
  if (!/^\d{1,20}$/.test(contactId)) return Response.json({ ok: false, error: "bad_contact_id" }, { status: 400 });
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  const action = str(body.action);
  if (action && !ACTIONS.includes(action)) return Response.json({ ok: false, error: "bad_action" }, { status: 400 });
  const msg = action === "message" ? null : toMessage(str(body.text), str(body.audio_url), action);
  if (msg && !msg.action && !msg.text && !msg.audioUrl && !msg.fileUrl) return Response.json({ ok: false, error: "empty" }, { status: 400 });

  after(() => handle(contactId, msg));
  return Response.json({ ok: true });
}

/** fileUrl = an image or PDF the user sent (a possible expense) — never sent to transcription. */
type Msg = { text: string; audioUrl: string; fileUrl: string; action: string };

function toMessage(text: string, audioUrl: string, action: string): Msg {
  text = text.slice(0, 4000);
  let fileUrl = "";
  // ManyChat hands us a voice note, an image or a PDF as the "text" of the message.
  if (!audioUrl && isVoiceUrl(text)) {
    const kind = fileKind(text);
    if (kind === "image" || kind === "pdf") fileUrl = text;
    else audioUrl = text;
    text = "";
  }
  if (!action && SAVE_WORDS.test(text)) action = "save";
  if (!action && CANCEL_WORDS.test(text)) action = "cancel";
  return { text, audioUrl, fileUrl, action };
}

/**
 * WA_ROUTER_MODE=shadow: where a message outside a quote would go. Logged only — no answer,
 * no Bubble call. Never throws: a router failure must not reach the user.
 */
async function shadowRoute(msg: Msg, user: WaUser | null): Promise<{ props: Record<string, string | number | null>; cost: number }> {
  if (!user) return { props: { route: "non_user" }, cost: 0 };
  if (msg.fileUrl && fileKind(msg.fileUrl) !== "image") return { props: { route: "expense", why: "file", kind: "pdf" }, cost: 0 };
  if (msg.fileUrl) {
    // Users also send screenshots of a problem to support: only a receipt is an expense.
    try {
      const r = await isReceiptImage(new OpenAI({ apiKey: process.env.OPENAI_API_KEY }), msg.fileUrl);
      return { props: { route: r.receipt ? "expense" : "support", why: r.receipt ? "receipt" : "not_receipt", kind: "image" }, cost: r.cost };
    } catch (err) {
      console.error("[wa/router] receipt check failed:", err instanceof Error ? err.message : err);
      return { props: { route: null, why: "error", kind: "image" }, cost: 0 };
    }
  }
  if (!msg.text && !msg.audioUrl) return { props: { route: null }, cost: 0 };
  let cost = 0;
  try {
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
    let said = msg.text;
    if (msg.audioUrl) {
      const t = await transcribeWithUsage(openai, await downloadVoice(msg.audioUrl), user.industry || undefined);
      cost += costUsd("gpt-4o-transcribe", t.usage) ?? 0;
      said = [said, t.text].filter(Boolean).join("\n");
    }
    if (!said) return { props: { route: null, why: "no_speech" }, cost };
    const c = await classify(openai, said);
    cost += c.cost;
    return { props: { route: c.route, confidence: Math.round(c.confidence * 100) / 100 }, cost };
  } catch (err) {
    console.error("[wa/router] shadow failed:", err instanceof Error ? err.message : err);
    return { props: { route: null, why: "error" }, cost };
  }
}


/**
 * msg null = action "message": read the user's last message from ManyChat ourselves.
 * Putting it in the External Request body breaks the JSON when it has a quote (מע"מ) or a line break.
 */
async function handle(contactId: string, incoming: Msg | null) {
  let userId: string | undefined;
  let cost = 0;
  let msg: Msg = incoming ?? { text: "", audioUrl: "", fileUrl: "", action: "" };
  const report = (props: Record<string, string | number | boolean | null>) => {
    const c = cost;
    cost = 0; // an expense reports twice (saved, then replied): count the cost once
    // The same row (no content) also closes the turn in the conversation log, for known users only.
    const noted = userId ? waLog({ contact_id: contactId, user_id: userId, direction: "note", result: String(props.result ?? ""), body: JSON.stringify(props) }) : Promise.resolve();
    return Promise.all([track({ event: "wa_message", user_id: userId, session_id: `wa:${contactId}`, cost_usd: c || undefined, props: { ...props, voice: !!msg.audioUrl, file: !!msg.fileUrl, action: msg.action || null } }), noted]).then(() => undefined);
  };
  // With the router on, ManyChat sends us every message, not only after "התחלה".
  // Then "no account" and "upgrade" answer only quote actions, not every support question.
  const mode = routerMode(contactId);
  const quoteOnly = mode === "off";
  const shadow = async (result: string, user: WaUser | null) => {
    const r = await shadowRoute(msg, user);
    cost += r.cost;
    return report({ result, router: "shadow", ...r.props });
  };
  /** The monthly menu: not if sent in the last MENU_EVERY_MS, and one per burst of messages. true = sent. */
  const sendMenu = async (text: string, props: Record<string, string | number | null>): Promise<boolean> => {
    if (await answeredRecently(contactId, "menu", MENU_EVERY_MS)) return false;
    const marker = crypto.randomUUID().slice(0, 8);
    await report({ result: "menu_claim", batch: marker, ...props });
    if (!(await wonClaim(contactId, marker, "menu_claim"))) return false;
    await reply(contactId, text);
    await report({ result: "menu", ...props });
    return true;
  };
  // A routed message that fails before we decided to answer stays with support, with no error text.
  let speak = true;
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  // WA_BLOCKED_CONTACTS: ManyChat ids that asked never to hear from the bot. No answer, no AI, no Bubble;
  // a person can still answer them from Live Chat. (An unsubscribed contact who writes is subscribed
  // again by ManyChat, and its tags cannot be edited while unsubscribed, so the list lives here.)
  const blocked = (process.env.WA_BLOCKED_CONTACTS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (blocked.includes(contactId)) {
    await endConversation(contactId);
    return report({ result: "blocked" });
  }

  try {
    // The contact's tags on every message: "opted_out" (set by the "הסר" automation) silences the bot
    // for good, even after ManyChat re-subscribes the contact because they wrote to us.
    // If ManyChat can't tell us, stay silent: better no answer than one to someone who asked to stop.
    speak = false;
    const info = await contactInfo(contactId);
    speak = true;
    if (info.tags.includes(OPT_OUT_TAG)) {
      await endConversation(contactId);
      return report({ result: "blocked", why: "opted_out" });
    }
    if (!incoming) {
      msg = toMessage(info.lastInput.trim(), "", "");
      if (!msg.action && !msg.text && !msg.audioUrl && !msg.fileUrl) return report({ result: "empty" });
    }
    const user = await lookupUser(contactId);
    if (!user) {
      if (quoteOnly || msg.action === "start") { await reply(contactId, T.noAccount()); await endConversation(contactId); return report({ result: "no_account" }); }
      if (mode === "shadow") return shadow("no_account_silent", null);
      // A greeting ("היי", "שלום") from a number with no linked account: "a person will answer" + how to open
      // (or link) an account, once a month. Anything else (often a reply to our own notification) stays for a person.
      if (mode === "on" && !msg.action && GREETING.test(msg.text.trim()) && !msg.fileUrl) {
        speak = false;
        try {
          if (await sendMenu(T.menuNoAccount(), { why: "no_account", route: "support", router: "on" })) return;
          return report({ result: "no_account_silent", route: "support", router: "on" });
        } catch (err) {
          console.error("[wa/message] no-account menu failed:", err instanceof Error ? err.message : err);
        }
      }
      return report({ result: "no_account_silent", router: mode });
    }
    userId = user.userId;
    // What came in, for the conversation log. A voice note is logged in hear(), once it is transcribed.
    if (msg.action) await waLog({ contact_id: contactId, user_id: userId, direction: "in", kind: "action", body: msg.action });
    else if (msg.fileUrl) await waLog({ contact_id: contactId, user_id: userId, direction: "in", kind: "file", body: fileKind(msg.fileUrl) ?? "file" });
    else if (msg.text) await waLog({ contact_id: contactId, user_id: userId, direction: "in", kind: "text", body: msg.text });
    const overLimit = async () => { await reply(contactId, T.upgrade); await endConversation(contactId); return report({ result: "over_limit" }); };
    if (!user.canContinue && (quoteOnly || msg.action === "start")) return overLimit();

    /** Text + transcript of the voice note. "" = nothing heard. */
    const hear = async (): Promise<string> => {
      let said = msg.text;
      if (msg.audioUrl) {
        const t = await transcribeWithUsage(openai, await downloadVoice(msg.audioUrl), user.industry || undefined);
        cost += costUsd("gpt-4o-transcribe", t.usage) ?? 0;
        said = [said, t.text].filter(Boolean).join("\n");
        await waLog({ contact_id: contactId, user_id: user.userId, direction: "in", kind: "voice", body: t.text || "[nothing heard]" });
      }
      return said;
    };

    /**
     * People write one request as several short messages ("... תוספת נסיעה 50", then "שח"). Each message is its own
     * request here, with its own copy of the session, and an AI turn takes seconds: the turn that saved last
     * erased what the other built (found 2026-12-09: a finished summary lost its items to a turn that saw only "של").
     * So: the message is first written into the stored session, then waits a moment. Only the last message of
     * the burst answers, on all of them together. null = a newer message answers for this one.
     * opening = this message opens a new conversation (the stored session, if any, is replaced).
     */
    const joinBurst = async (session: WaSession, opening: boolean): Promise<WaSession | null> => {
      const mine = session.messages[session.messages.length - 1];
      const base = session.messages.length - 1;
      const isMine = (x?: { role: string; content: string }) => !!x && x.role === "user" && x.content === mine.content;
      const holds = (s: WaSession) => s.messages.slice(s.messages.length >= 30 ? -4 : Math.min(base, s.messages.length)).some(isMine);
      const began = Date.now();
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt === 0 && opening) await saveSession(session);
        else {
          const stored = await loadSession(contactId, user.userId);
          if (!stored) return null; // saved or cancelled a moment ago
          if (!holds(stored)) { stored.messages.push(mine); await saveSession(stored); }
          else if (attempt) break;
        }
        await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 250)));
      }
      await new Promise((r) => setTimeout(r, Math.max(0, BURST_WAIT_MS - (Date.now() - began))));
      const stored = await loadSession(contactId, user.userId);
      return stored && isMine(stored.messages[stored.messages.length - 1]) ? stored : null;
    };
    /** After the AI answered: the stored session as it is now, or null when a message arrived meanwhile (it will answer). */
    const stillLast = async (session: WaSession): Promise<WaSession | null> => {
      const now = await loadSession(contactId, user.userId);
      return now && now.messages.length === session.messages.length && now.messages[now.messages.length - 1]?.content === session.messages[session.messages.length - 1]?.content ? now : null;
    };
    const merged = (extra: Record<string, string | number | null>, why: string) => { speak = false; return report({ result: "merged", why, ...extra }); };

    /** One AI quote turn on session.messages (the user's message is already the last one) and the reply. */
    const quoteTurn = async (given: WaSession, extra: Record<string, string | number | null> = {}, opening = false) => {
      speak = true;
      const session = await joinBurst(given, opening);
      if (!session) return merged(extra, "newer_message");
      const ctx = { company_name: user.companyName || "העסק", industry: user.industry || "כללי", user_id: user.userId };
      const turn = await runTurn(openai, ctx, session.messages, session.quote);
      cost += turn.cost;
      const now = await stillLast(session);
      if (!now) return merged(extra, "during_ai");
      session.messages.push({ role: "assistant", content: turn.text });
      // Photos are not the AI's to change, and one may have arrived while it was thinking: keep what is stored now.
      const images = [...new Set([...(session.quote.images ?? []), ...(now.quote.images ?? [])])].slice(0, MAX_QUOTE_PHOTOS);
      session.quote = images.length ? { ...turn.quote, images } : turn.quote;
      await saveSession(session);
      // What the AI wrote and the draft it left: the summary the user gets is built from these.
      await waLog({ contact_id: contactId, user_id: user.userId, direction: "note", kind: "ai", result: turn.updated ? "updated" : "no_change", body: turn.text, quote: JSON.stringify(session.quote) });
      const hasQuote = !!session.quote.items?.length;
      // "איפה ההצעה?" / "שלח לי את ההצעה": show the summary again (with its buttons) even with no change.
      const asked = SHOW_WORDS.test([...session.messages].reverse().find((m) => m.role === "user")?.content ?? "");
      if (turn.updated && hasQuote) await reply(contactId, formatSummary(session.quote, turn.text), "summary");
      else if (asked && hasQuote) await reply(contactId, formatSummary(session.quote), "summary");
      else await reply(contactId, turn.text);
      return report({ result: "ai_reply", updated: turn.updated, items: session.quote.items?.length ?? 0, turn: session.messages.length, ...turn.flags, ...extra });
    };

    /** A task / meeting draft from all the user's messages so far, and its summary with [לשמור] / [ביטול]. */
    const taskTurn = async (given: WaSession, extra: Record<string, string | number | null> = {}, opening = false) => {
      speak = true;
      const session = await joinBurst(given, opening);
      if (!session) return merged(extra, "newer_message");
      const r = await extractTask(openai, session.messages);
      cost += r.cost;
      if (!(await stillLast(session))) return merged(extra, "during_ai");
      session.quote = { task: r.task };
      await saveSession(session);
      await reply(contactId, formatTask(r.task, hasTaskFlow()), "task");
      return report({ result: "task_draft", task_type: r.task.task_type, has_date: !!r.task.date, has_time: !!r.task.time, turn: session.messages.length, ...extra });
    };

    /** An image or PDF outside a quote → Bubble whatsapp_expenses; one answer per burst. */
    const expense = async () => {
      speak = true;
      const r = await addExpense(contactId, msg.fileUrl);
      if (r === "user_not_found") { await reply(contactId, T.expenseNoUser); return report({ result: "expense_no_user", router: "on" }); }
      const marker = crypto.randomUUID().slice(0, 8);
      if (r === "not_eligible") {
        await report({ result: "expense_blocked", batch: marker, router: "on" });
        speak = false;
        if ((await burstCount(contactId, marker, "expense_blocked", "expense_blocked_replied")) == null) return;
        if (await answeredRecently(contactId, "expense_blocked_replied")) return;
        await reply(contactId, T.expenseLimit);
        return report({ result: "expense_blocked_replied", router: "on" });
      }
      await report({ result: "expense_saved", batch: marker, router: "on" });
      speak = false; // saved already: a failure from here must not say "something went wrong"
      // The first file of a burst is answered at once; the rest wait for the burst to end.
      try {
        if (await firstInBurst(contactId, marker, "expense_saved", "expense_replied")) await reply(contactId, T.expenseFirst);
      } catch (err) {
        console.error("[wa/message] first-in-burst check failed:", err instanceof Error ? err.message : err);
      }
      const n = await burstCount(contactId, marker, "expense_saved", "expense_replied");
      if (n == null) return; // a newer file in this burst answers for all
      // One file got its "✅ התקבל" already. Several files: one total. Either way the row closes the burst.
      if (n > 1) await reply(contactId, T.expenseTotal(n));
      return report({ result: "expense_replied", n, router: "on" });
    };

    // Several files sent together arrive as parallel requests, each with its own copy of the session:
    // add to what is stored now, and check after a moment that another request did not write over it.
    const pushFile = async (field: "images" | "ask_files", url: string, max: number): Promise<{ n: number; index: number } | "full" | "gone"> => {
      let n = 0, index = -1;
      for (let attempt = 0; attempt < 4; attempt++) {
        const fresh = await loadSession(contactId, user.userId);
        if (!fresh || fresh.quote.task) return "gone";
        const list = fresh.quote[field] ?? [];
        n = list.length;
        index = list.indexOf(url);
        if (index >= 0) { if (attempt) break; }
        else {
          if (list.length >= max) return "full";
          fresh.quote = { ...fresh.quote, [field]: [...list, url] };
          n = list.length + 1;
          index = list.length;
          await saveSession(fresh);
        }
        await new Promise((r) => setTimeout(r, 250 + Math.floor(Math.random() * 400)));
      }
      return { n, index };
    };
    /** One photo into the quote. Answers the user itself when it cannot. */
    const addPhoto = async (url: string): Promise<number | null> => {
      const stored = await storePhoto(url, user.userId);
      if (!stored.ok) { await reply(contactId, stored.why === "size" ? T.photoSize : T.photoType); await report({ result: "photo_rejected", why: stored.why }); return null; }
      const r = await pushFile("images", stored.url, MAX_QUOTE_PHOTOS);
      if (r === "gone") { await report({ result: "photo_no_session" }); return null; }
      if (r === "full") { await reply(contactId, T.photoFull); await report({ result: "photo_full" }); return null; }
      return r.n;
    };

    /**
     * A photo for the quote, answered once per burst like expenses (lib/wa/batch.ts): the first photo is answered
     * at once, and when several came together one more message gives the total. noDetails = the draft has no
     * items yet, so the answer asks for them (the caption under a photo never reaches us).
     */
    const photoIn = async (url: string, noDetails: boolean, first?: string) => {
      speak = true;
      const n = await addPhoto(url);
      if (n == null) return;
      const marker = crypto.randomUUID().slice(0, 8);
      const turns = (await loadSession(contactId, user.userId))?.messages.length ?? 0;
      await report({ result: "photo_added", n, batch: marker });
      speak = false; // added already: a failure from here must not say "something went wrong"
      try {
        if (await firstInBurst(contactId, marker, "photo_added", "photo_replied")) await reply(contactId, first ?? (noDetails ? T.photoNoDetails : T.photoAdded(n)));
      } catch (err) {
        console.error("[wa/message] first-photo check failed:", err instanceof Error ? err.message : err);
      }
      const burst = await burstCount(contactId, marker, "photo_added", "photo_replied");
      if (burst == null) return; // a newer photo of this burst answers for all
      if (burst > 1) {
        const now = await loadSession(contactId, user.userId);
        // The user wrote meanwhile and got a summary that counts the photos: a late total under it is only noise.
        if (now && now.messages.length === turns) await reply(contactId, T.photosTotal(burst, now.quote.images?.length ?? n));
      }
      return report({ result: "photo_replied", n: burst });
    };

    /** WA_ROUTER_MODE=on: a message outside an open quote. */
    const routeOn = async () => {
      speak = false;
      if (msg.fileUrl) {
        if (fileKind(msg.fileUrl) === "image") {
          const r = await isReceiptImage(openai, msg.fileUrl);
          cost += r.cost;
          if (!r.receipt) {
            // A real photo (not a screenshot for support) is most likely meant for a quote: keep it and say how to go on.
            // People send the photos first, with the whole request as a caption that never reaches us.
            if (user.canContinue) {
              let screen = true;
              try {
                const k = await isScreenshot(openai, msg.fileUrl);
                cost += k.cost;
                screen = k.screen;
              } catch (err) {
                console.error("[wa/message] screenshot check failed:", err instanceof Error ? err.message : err);
              }
              if (!screen) {
                if (!(await loadSession(contactId, user.userId))) await saveSession({ contact_id: contactId, user_id: user.userId, messages: [], quote: { held: true } });
                const afterSave = await answeredRecently(contactId, "saved", AFTER_SAVE_MS).catch(() => false);
                return photoIn(msg.fileUrl, true, afterSave ? T.photoAfterSave : undefined);
              }
            }
            await endConversation(contactId);
            return report({ result: "routed", route: "support", why: "not_receipt", router: "on" });
          }
        }
        return expense();
      }
      const said = await hear();
      if (!said) { await endConversation(contactId); return report({ result: "routed", route: null, why: "no_speech", router: "on" }); }
      const c = await classify(openai, said);
      cost += c.cost;
      const props = { route: c.route, confidence: Math.round(c.confidence * 100) / 100, router: "on" };
      // While this message was being read, an earlier one may have opened a quote or a task: then this is its next line.
      if (c.route !== "quote" && c.route !== "task") {
        const opened = await loadSession(contactId, user.userId);
        if (opened && !opened.quote.pending) {
          opened.messages.push({ role: "user", content: said });
          return opened.quote.task ? taskTurn(opened, { ...props, why: "joined" }) : quoteTurn(opened, { ...props, why: "joined" });
        }
      }

      if (c.route === "quote") {
        if (!user.canContinue) return overLimit();
        await startConversation(contactId);
        return quoteTurn({ contact_id: contactId, user_id: user.userId, messages: [{ role: "user", content: said }], quote: {} }, props, true);
      }
      if (c.route === "expense") {
        speak = true;
        await reply(contactId, T.sendFile);
        await endConversation(contactId);
        return report({ result: "routed", ...props });
      }
      if (c.route === "task") {
        // Same as a quote: the conversation stays open (⏳) until save or cancel.
        await startConversation(contactId);
        return taskTurn({ contact_id: contactId, user_id: user.userId, messages: [{ role: "user", content: said }], quote: {} }, props, true);
      }
      if (c.route === "unsure" && hasChoiceFlow()) {
        // The message waits in a "pending" session until a button is pressed.
        speak = true;
        await saveSession({ contact_id: contactId, user_id: user.userId, messages: [{ role: "user", content: said }], quote: { pending: true } });
        await reply(contactId, T.choice, "choice");
        await endConversation(contactId);
        return report({ result: "asked", ...props });
      }
      // support, auto_reply, unsure without the CHOICE flow: stays in Live Chat for a person.
      await endConversation(contactId);
      // Only a bare greeting ("היי", "שלום") gets "we got it, a person will answer" + what the bot can do,
      // once per MENU_EVERY. A question, a problem or a reply to our own message waits for a person:
      // the menu there broke the conversation (a reply to our notification got "a person will answer" + upgrade).
      // Never to an auto-reply ("תודה שפנית ל...").
      if (c.route === "support" && GREETING.test(said.trim())) {
        try {
          if (await sendMenu(T.menu, props)) return;
        } catch (err) {
          // The message still waits for a person in Live Chat: no error text.
          console.error("[wa/message] menu failed:", err instanceof Error ? err.message : err);
        }
      }
      return report({ result: "routed", ...props });
    };

    if (msg.action === "start") {
      // An empty row marks the conversation as open; without one, messages go back to support (below).
      await saveSession({ contact_id: contactId, user_id: user.userId, messages: [], quote: {} });
      await reply(contactId, T.start);
      return report({ result: "started" });
    }
    if (msg.action === "cancel") {
      const open = await loadSession(contactId, user.userId).catch(() => null);
      await deleteSession(contactId);
      await reply(contactId, open?.quote.task ? T.taskCancelled : T.cancelled);
      await endConversation(contactId);
      return report({ result: "cancelled" });
    }

    let session = await loadSession(contactId, user.userId);

    // The router asked "quote or human?" about this message.
    if (session?.quote.pending) {
      if (msg.action === "human") {
        await deleteSession(contactId);
        await reply(contactId, T.human);
        await endConversation(contactId);
        return report({ result: "to_human" });
      }
      if (msg.action === "assist") {
        if (!user.canContinue) { await deleteSession(contactId); return overLimit(); }
        session.quote = {};
        await startConversation(contactId);
        return await quoteTurn(session, { route: "quote", why: "button" }, true);
      }
      // Anything else: forget the question and route the new message.
      await deleteSession(contactId);
      session = null;
    }

    // A task draft left without save/cancel: after TASK_IDLE_MS a new message is a new request
    // (a quote, a support question), not a correction. Its buttons still work.
    const idle = session?.updated_at ? Date.now() - new Date(session.updated_at).getTime() : 0;
    if (session?.quote.task && !msg.action && idle > TASK_IDLE_MS) {
      await deleteSession(contactId);
      session = null;
    }

    // A quote draft left for QUOTE_IDLE_MS: the new message is routed as a new request. Its buttons still work.
    if (session && !session.quote.task && !msg.action && mode === "on" && idle > QUOTE_IDLE_MS) {
      await waLog({ contact_id: contactId, user_id: user.userId, direction: "note", result: "draft_expired", quote: JSON.stringify(session.quote) });
      await deleteSession(contactId);
      session = null;
    }

    // No open conversation (a day without activity, or ManyChat still "on" from before):
    // off/shadow — no answer, the message stays in Live Chat for a person. on — the router decides.
    // The save button of an old summary still gets an answer.
    // A button of an old "quote or human?" question (another message came in between): still answer it.
    if (msg.action === "human") {
      await reply(contactId, T.human);
      if (!session) await endConversation(contactId);
      return report({ result: "to_human", why: "stale_button" });
    }
    if (msg.action === "assist" && !session) {
      await reply(contactId, T.assistStale);
      return report({ result: "stale_button" });
    }
    if (!session) {
      if (msg.action === "save") await reply(contactId, T.expired);
      if (mode === "on" && !msg.action) return await routeOn();
      await endConversation(contactId);
      if (mode === "off" || msg.action) return report({ result: "no_session" });
      return shadow("no_session", user);
    }

    // An open task / meeting: save, or a correction that updates the draft. Not limited by the 5 free quotes.
    if (session.quote.task) {
      if (msg.action === "assist" || msg.action === "human") return report({ result: "stale_button" });
      if (msg.fileUrl && !msg.text) {
        await reply(contactId, T.fileInTask);
        return report({ result: "file_in_task" });
      }
      if (msg.action === "save") {
        const task = session.quote.task;
        await createTask(user.userId, task);
        await deleteSession(contactId);
        await reply(contactId, T.taskSaved);
        await endConversation(contactId);
        return report({ result: "task_saved", task_type: task.task_type, has_date: !!task.date, has_time: !!task.time });
      }
      const said = await hear();
      if (!said) { await reply(contactId, T.noSpeech); return report({ result: "no_speech" }); }
      session.messages.push({ role: "user", content: said });
      return await taskTurn(session);
    }

    if (!user.canContinue) return overLimit();
    if (msg.action === "assist" || msg.action === "human") return report({ result: "stale_button" });
    // Sent to the AI it came back as a second full summary with "מה תרצה לשנות?" (found 2026-12-20).
    if (!msg.action && !msg.fileUrl && !msg.audioUrl && EDIT_BUTTON.test(msg.text.trim())) return report({ result: "edit_button" });

    // The user answers "expense or photo?" about receipt-looking images sent into this draft.
    const asked = session.quote.ask_files ?? [];
    if (asked.length && !msg.fileUrl && !msg.action && !msg.audioUrl && (AS_EXPENSE.test(msg.text) || AS_PHOTO.test(msg.text))) {
      speak = true;
      const fresh = await loadSession(contactId, user.userId);
      const files = fresh?.quote.ask_files ?? [];
      if (fresh && files.length) {
        const { ask_files: _done, ...rest } = fresh.quote;
        void _done;
        fresh.quote = rest;
        await saveSession(fresh); // closed before acting: a second "1" must not save the same files twice
        if (AS_EXPENSE.test(msg.text)) {
          let ok = 0;
          for (const url of files) {
            const r = await addExpense(contactId, url);
            if (r === "user_not_found") { await reply(contactId, T.expenseNoUser); return report({ result: "expense_no_user", why: "in_quote" }); }
            if (r === "not_eligible") { await reply(contactId, T.expenseLimit); return report({ result: "expense_blocked_replied", why: "in_quote", n: ok }); }
            ok++;
          }
          await reply(contactId, T.askExpense(ok));
          return report({ result: "expense_in_quote", n: ok });
        }
        let n: number | null = null;
        for (const url of files) { n = await addPhoto(url); if (n == null) return; }
        await reply(contactId, T.photoAdded(n ?? 0));
        return report({ result: "photo_added", n, why: "asked" });
      }
    }

    // A photo in the middle of a quote joins the quote (same `images` the /v2 page sends). A PDF does not.
    if (msg.fileUrl && !msg.text && !msg.action) {
      if (fileKind(msg.fileUrl) !== "image") {
        // With the router on a PDF is an expense, as it is outside a quote; the draft stays open.
        if (mode === "on") return await expense();
        await reply(contactId, T.fileInQuote);
        return report({ result: "file_in_quote" });
      }
      speak = true;
      if (mode === "on") {
        // A receipt or an invoice is probably an expense, not a photo for the client's quote: ask.
        let receipt = false;
        try {
          const r = await isReceiptImage(openai, msg.fileUrl);
          cost += r.cost;
          receipt = r.receipt;
        } catch (err) {
          console.error("[wa/message] receipt check failed:", err instanceof Error ? err.message : err);
        }
        // Photos that are only waiting for a quote are not an open quote yet: a receipt is an expense, as outside a quote.
        if (receipt && session.quote.held) return await expense();
        if (receipt) {
          const r = await pushFile("ask_files", msg.fileUrl, MAX_ASK_FILES);
          if (r === "gone") return report({ result: "photo_no_session" });
          if (r !== "full") {
            // Several receipts together: the first in the list asks for all of them.
            if (r.index === 0) {
              if (r.n > 1) await reply(contactId, T.fileAsk(r.n));
              else {
                await new Promise((res) => setTimeout(res, BURST_WAIT_MS));
                const now = await loadSession(contactId, user.userId);
                await reply(contactId, T.fileAsk(now?.quote.ask_files?.length || 1));
              }
            }
            return report({ result: "file_asked", n: r.n });
          }
          // More receipts than we keep a question for: fall through, it joins the quote and the user is told.
        }
      }
      if ((session.quote.images?.length ?? 0) >= MAX_QUOTE_PHOTOS) { await reply(contactId, T.photoFull); return report({ result: "photo_full" }); }
      return await photoIn(msg.fileUrl, !session.quote.items?.length);
    }

    if (msg.action === "save") {
      if (!session.quote.items?.length) { await reply(contactId, T.nothingToSave); return report({ result: "nothing_to_save" }); }
      const saved = await saveQuote(session.quote, user.userId);
      await deleteSession(contactId);
      // First the message for the client, then "saved" with its button, so the button stays last on the screen.
      let forwarded = false;
      if (saved.url && saved.readyUrl) {
        try {
          await reply(contactId, T.forClient({ client: session.quote.client?.name?.trim(), title: session.quote.title, company: user.companyName?.trim(), url: saved.readyUrl }));
          forwarded = true;
          // Both messages go through one ManyChat field: give the first a moment to leave before the field changes.
          await new Promise((r) => setTimeout(r, FORWARD_GAP_MS));
        } catch (err) {
          console.error("[wa/message] client message failed:", err instanceof Error ? err.message : err);
        }
      }
      await reply(contactId, T.saved(saved.url, saved.readyUrl, forwarded), "saved");
      await endConversation(contactId);
      return report({ result: "saved", mode: session.quote.pricing_mode ?? null, items: session.quote.items.length });
    }

    const said = await hear();
    if (!said) { await reply(contactId, T.noSpeech); return report({ result: "no_speech" }); }
    // Photos were kept for a quote that was never asked for in words: only a message that fits a quote goes on
    // with them. Anything else (a support question, a task) is routed as if the photos were not there.
    if (session.quote.held) {
      const c = await classify(openai, said);
      cost += c.cost;
      if (c.route !== "quote" && c.route !== "unsure") {
        await deleteSession(contactId);
        msg = { ...msg, text: said, audioUrl: "" }; // already transcribed
        return await routeOn();
      }
      await startConversation(contactId);
      session.messages.push({ role: "user", content: said });
      return await quoteTurn(session, { route: c.route, why: "after_photos" });
    }
    // "תכין לי הצעת מחיר ל..." while an unsaved draft is open: a new quote, not an edit of the old one
    // (a painting request was merged into an open "קידום אתרים" draft and kept its items).
    if (session.quote.items?.length && NEW_QUOTE_WORDS.test(said.trim())) {
      const old = session.quote.title || "הקודמת";
      await reply(contactId, T.newQuote(old));
      return await quoteTurn({ contact_id: contactId, user_id: user.userId, messages: [{ role: "user", content: said }], quote: {} }, { why: "new_quote" }, true);
    }
    session.messages.push({ role: "user", content: said });
    return await quoteTurn(session);
  } catch (err) {
    console.error("[wa/message] error:", err instanceof Error ? err.message : err);
    if (speak) await reply(contactId, T.error).catch(() => {});
    // The reason, short and without the user's words: Vercel logs are kept only for a short time.
    const reason = (err instanceof Error ? err.message : String(err)).replace(/\s+/g, " ").slice(0, 120);
    return report({ result: "error", router: mode, err: reason });
  }
}
