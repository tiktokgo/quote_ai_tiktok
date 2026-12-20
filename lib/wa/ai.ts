import type { TaskDraft } from "./task";
import OpenAI from "openai";
import { buildSystemPromptV2 } from "@/lib/v2/systemPrompt";
import { guardUpdate } from "@/lib/v2/guard";
import { UNITS, mergeQuoteV2, computeTotals, exVat } from "@/lib/v2/quote";
import { costUsd } from "@/lib/v2/track";
import type { AIContext } from "@/lib/verifyToken";
import type { QuoteV2, QuoteUpdateV2, QuoteItemV2 } from "@/lib/v2/quote";

/**
 * One AI turn for the WhatsApp quote chat. Same model, prompt, guard and merge as
 * /api/v2/chat — copied here on purpose so the live /v2 popup is not touched
 * (tiktok-hq/docs/whatsapp-quote.md). Merge the two once WhatsApp is stable.
 * Differences: a channel note, and suggested_items are shown as a numbered list in the summary
 * (no chips) — the user answers with numbers ("תוסיף 1 ו-3").
 */

const UPDATE_QUOTE_TOOL: OpenAI.Chat.ChatCompletionTool = {
  type: "function",
  function: {
    name: "update_quote",
    description:
      "Update the quote shown to the user. Send only fields that changed — except items: when items change, send the FULL list. Never compute totals.",
    parameters: {
      type: "object",
      properties: {
        pricing_mode: { type: "string", enum: ["total", "per_item"] },
        title: { type: "string" },
        industry: { type: "string" },
        client: {
          type: "object",
          properties: {
            name: { type: "string" },
            address: { type: "string" },
            phone: { type: "string" },
            email: { type: "string" },
          },
        },
        items: {
          type: "array",
          description: "The full list of line items, in order.",
          items: {
            type: "object",
            required: ["name"],
            properties: {
              name: { type: "string", description: "Short item name in Hebrew, no prices" },
              description: { type: "string", description: "Details in Hebrew, may be empty, no prices" },
              quantity: { type: "number", description: "Default 1" },
              unit: { type: "string", enum: [...UNITS] },
              unit_price: { type: "number", description: "Price for ONE unit in ILS, 0 if not said or free" },
            },
          },
        },
        total: { type: "number", description: "total mode only: the one price the user said, in ILS" },
        has_tax: { type: "boolean", description: "Add 18% VAT on top of the prices (both modes)." },
        price_includes_vat: { type: "boolean", description: "true when the user said the prices in THIS message already INCLUDE VAT ('כולל מע\"מ'). Send the prices exactly as said — the system converts them. Never compute it yourself." },
        discount_amount: { type: "number", description: "Discount in ILS (both modes). Never change pricing_mode because of a discount." },
        discount_percent: { type: "number", description: "When the user said a percentage (both modes)" },
        warranty: { type: "string" },
        terms: { type: "string" },
        comments: { type: "string" },
        suggested_items: {
          type: "array",
          description: "4-6 related items the user did NOT mention, offered as optional additions. Never also put them in items.",
          items: {
            type: "object",
            required: ["name"],
            properties: { name: { type: "string" }, description: { type: "string" } },
          },
        },
      },
    },
  },
};

/** How a job becomes line items. One wording for WhatsApp and for the MCP connector. */
export const ITEMS_RULE =
  "גם כשנאמר מחיר אחד כולל (total): פצל את העבודה ל-2 עד 5 פריטים. כל שלב עבודה הוא פריט נפרד, עם name קצר ו-description של שורה אחת שמפרטת מה כלול בו. במצב total ה-unit_price הוא 0.\n" +
  "פריט יחיד עם תיאור מפורט רק כשהעבודה היא באמת פעולה אחת שאין מה לפצל בה.\n" +
  "במצב per_item אל תפצל פריט שהמשתמש נתן לו מחיר.\n" +
  "פרט רק שלבים שנאמרו או שהם חלק מובן מאליו מהעבודה. אל תוסיף עבודות שלא התבקשו.\n" +
  "מה שאינו שלב עבודה (מי מספק חומרים, מה לא כלול, תנאים מיוחדים) כתוב ב-comments ולא ב-items ולא ב-description.\n";

const WHATSAPP_NOTE =
  `## ערוץ: וואטסאפ\n` +
  `אתה העוזר האוטומטי של תיקתוק להכנת הצעות מחיר — לא אדם, ולא עמית או מישהו מהצוות. ` +
  `לעולם אל תכתוב כאילו אתה אדם (לא "אני בסדר, תודה", לא "מה שלומך", לא "סליחה על העיכוב"). ` +
  `אם שואלים שאלה על האפליקציה, על המנוי או על משהו שאינו ההצעה הזו — אל תענה עליה ואל תמציא תשובה. ` +
  `כתוב רק: "זו שאלה לצוות שלנו 🙂 נציג יחזור אליך כאן בהקדם."\n` +
  `המשתמש כותב או מקליט לך מוואטסאפ, בלי מסך. אחרי כל update_quote המערכת שולחת לו סיכום של ההצעה עם כפתורים "לשמור" ו"לשנות".\n` +
  `לכן: אל תכתוב את ההצעה, הפריטים או ה-suggested_items בטקסט (הסיכום מציג את ה-suggested_items כרשימה ממוספרת). 1-2 משפטים קצרים בלבד.\n` +
  `כשאין מה לשאול: "אפשר לשמור, או לכתוב / להקליט מה לשנות."\n` +
  `ההודעות מוקלדות בטלפון או מתומללות מהקלטה, אז יש בהן שגיאות: תקן שגיאות כתיב ותמלול ברורות בשמות הפריטים ובכותרת ` +
  `(למשל "תביעת דירה" ← "צביעת דירה"). שמות של אנשים ומקומות — בדיוק כמו שנאמרו.\n` +
  ITEMS_RULE +
  `כשהמשתמש עונה על שאלה שלך (שם לקוח, כתובת, טלפון, מחיר, מע״מ) — תמיד קרא ל-update_quote עם התשובה, גם אם היא רק שם ("לישראל יששכר" ← client.name). ` +
  `אם הוא לא רוצה למסור פרט (למשל "בלי כתובת") — אל תשאל עליו שוב.`;

/**
 * A quote with one total price ("3000 for the job", lines without prices) gets a priced extra
 * ("travel 50"). The 3000 has no line to live on, so it must get one: the work becomes one main
 * line that carries the total, and the lines it replaces go into its description.
 * Decided by the amounts, not by what the model happened to send. The model may:
 *  - move to per_item and keep the old lines at 0 (the total would be lost),
 *  - merge the old lines into one line by itself (the guard would then throw its items away),
 *  - forget to change pricing_mode (the extra would be dropped without a word).
 * Returns null when there is nothing to keep, or when the user priced the lines himself.
 */
type Plan = { main: { name: string; description: string; quantity: number; unit_price: number }; extras: Partial<QuoteItemV2>[]; saidTotal: boolean };

function planMainLine(current: Partial<QuoteV2>, update: QuoteUpdateV2, lastUser: string): Plan | null {
  const total = current.total ?? 0;
  if (current.pricing_mode === "per_item" || total <= 0 || !Array.isArray(update.items)) return null;
  const nameOf = (it: { name?: string } | undefined) => (it?.name ?? "").toString().trim();
  const price = (it: { unit_price?: number } | undefined) => Number(it?.unit_price) || 0;
  const oldNames = (current.items ?? []).map(nameOf).filter(Boolean);
  const before = new Set(oldNames);
  const items = update.items.filter((it) => nameOf(it));
  const old = items.filter((it) => before.has(nameOf(it)));
  const added = items.filter((it) => !before.has(nameOf(it)));
  if (old.some((it) => price(it) > 0)) return null;        // the user priced the existing lines himself
  let priced = added.filter((it) => price(it) > 0);
  if (!priced.length) return null;                          // no new money in this message

  const sum = (list: typeof priced) => list.reduce((s, it) => s + price(it) * (Number(it.quantity) > 0 ? Number(it.quantity) : 1), 0);
  const said = Number(update.total);
  const newTotal = Number.isFinite(said) && said > 0 && said !== total;
  // Still one total price and the model changed it itself ("3050") — nothing is lost.
  if (update.pricing_mode !== "per_item" && newTotal) return null;

  // A line the model made to carry the total — not an extra. A real extra that happens to cost
  // the same ("הובלה 3000") is told apart by the number appearing in what the user wrote.
  const title = (current.title ?? "").trim();
  const userSaidTotal = lastUser.replace(/[,\s]/g, "").includes(String(total));
  const carrier = priced.find((it) => price(it) === total && (nameOf(it) === title || !userSaidTotal));
  if (carrier) priced = priced.filter((it) => it !== carrier);
  const unpriced = added.filter((it) => price(it) === 0);
  // Every old line replaced by priced lines and none carries the total: the user re-priced the job.
  if (!old.length && oldNames.length && !carrier && !unpriced.length) return null;
  if (!priced.length) return null;                          // only the model's main line, no extra

  const base = newTotal && said !== total + sum(priced) ? said : total;
  const main = {
    name: title || nameOf(carrier) || oldNames[0] || "עבודה",
    description: oldNames.join(", "),
    quantity: 1,
    unit_price: base,
  };
  // New lines without a price stay as lines only when the old lines were kept as they were;
  // when the model rewrote the list they are the old work under new names.
  return { main, extras: old.length ? added.filter((it) => it !== carrier) : priced, saidTotal: base !== total };
}

/** The guard, plus keeping the total (above). One function so both always run in the right order. */
export function safeUpdate(current: Partial<QuoteV2>, raw: QuoteUpdateV2, lastUser: string): QuoteUpdateV2 {
  const plan = planMainLine(current, raw, lastUser);
  const update = guardUpdate(current, raw, lastUser);
  if (!plan) {
    // The guard threw the items away but the move to another pricing mode stayed: lines at 0, total gone.
    if (Array.isArray(raw.items) && update.items === undefined && update.pricing_mode && update.pricing_mode !== (current.pricing_mode ?? "total")) {
      delete update.pricing_mode;
    }
    return update;
  }
  let { main, extras } = plan;
  if (update.price_includes_vat) {
    // Only what was said in this message includes VAT. The total already in the quote is before VAT
    // and must not be converted again — so convert here and do not leave it to the merge.
    extras = extras.map((it) => ({ ...it, unit_price: exVat(Number(it.unit_price) || 0) }));
    if (plan.saidTotal) main = { ...main, unit_price: exVat(main.unit_price) };
    delete update.price_includes_vat;
    update.has_tax = true;
  }
  delete update.total;
  console.log("[wa/ai] kept the total as a main line");
  return { ...update, pricing_mode: "per_item", items: [main, ...extras] };
}

/**
 * WhatsApp only (the connector has no photos). The model never sees the photos: the server attaches them.
 * Without this it answered "אי אפשר להוסיף תמונות להצעה" (found 2026-12-20), which is false.
 */
const PHOTOS_NOTE =
  `## תמונות\n` +
  `המשתמש יכול לשלוח תמונות כאן בוואטסאפ, והמערכת מצרפת אותן בעצמה להצעה הפתוחה (עד 10). אתה לא רואה אותן ולא מצרף אותן. ` +
  `לעולם אל תכתוב שאי אפשר להוסיף תמונות.\n` +
  `כשהמשתמש מבקש לצרף או להוסיף תמונות, ענה בדיוק כך, בלי update_quote: ` +
  `"להצעה פתוחה: שלחו את התמונות כאן, והן יצורפו. להצעה שכבר נשמרה מוסיפים תמונות באפליקציה, דרך קישור העריכה שקיבלתם."\n` +
  `כשהמשתמש מבקש נוסח הודעה לשליחה ללקוח שלו עם הקישור להצעה: זה לא חלק מההצעה, אל תנסח בעצמך. ענה: "אחרי לחיצה על 'יצירת הצעה' נשלחת כאן הודעה מוכנה להעברה ללקוח, עם הקישור."`;

/** Both channels. "12 לינואר" said in December is next January: a date that already passed is never what was meant. */
const DATES_NOTE =
  `## תאריכים\n` +
  `תאריך של עבודה או אירוע הוא תמיד היום או בעתיד. כשנאמרו יום וחודש בלי שנה, כתוב את הפעם הקרובה שעוד לא עברה לפי התאריך של היום. אל תכתוב תאריך שכבר עבר.`;

export type ChatMessage = { role: "user" | "assistant"; content: string };
export type Suggestion = { name: string; description?: string };
/** The quote kept in wa_sessions: the draft, plus the items last offered in the summary. */
/** pending: the router asked "quote or human?" and the first message waits in messages[0] (route.ts). */
/** task: the router opened a task / meeting instead of a quote (lib/wa/task.ts). */
/** held: photos sent before any quote was asked for — kept until the user writes what the quote is (route.ts). */
/** ask_files: images that look like receipts, sent in the middle of a quote — waiting for "expense or photo?" (route.ts). */
export type WaQuote = Partial<QuoteV2> & { suggested_items?: Suggestion[]; pending?: boolean; task?: TaskDraft; ask_files?: string[]; held?: boolean };

const MAX_SUGGESTIONS = 6;

/** What to ask next when the model updated the quote but wrote no text. */
function nextQuestion(q: Partial<QuoteV2>): string {
  if (!q.client?.name && !q.client?.address) return "למי ההצעה ולאיזו כתובת?";
  if (!q.client?.name) return "מה שם הלקוח?";
  if (!q.client?.address) return "ומה הכתובת?";
  if (q.pricing_mode !== "per_item" && !q.total) return "מה המחיר? אפשר סכום אחד לכל העבודה, או מחיר לכל פריט.";
  if (q.has_tax === undefined) return "האם להוסיף מע״מ?";
  return "אפשר לשמור, או לכתוב / להקליט מה לשנות.";
}

const FALSE_UPDATE = /(עדכנתי|הוספתי|שמרתי|נרשם|הכנתי|יצרתי|שיניתי|הסרתי|מחקתי)/;
/** The last bot message asked for a quote field: the answer must go into the quote, not only into the chat. */
const ASKED_FIELD = /(למי ההצעה|שם הלקוח|הכתובת|לאיזו כתובת|מה המחיר|להוסיף מע.?מ)/;

export interface TurnResult {
  text: string;
  quote: WaQuote;
  updated: boolean;
  cost: number;
  flags: { forced: boolean; refilled: boolean };
}

/** channelNote: extra rules for a channel other than WhatsApp (the MCP connector). Without it nothing changes. */
export async function runTurn(openai: OpenAI, ctx: AIContext, history: ChatMessage[], draft: WaQuote, channelNote?: string): Promise<TurnResult> {
  // ask_files is dropped here on purpose: any other message closes the "expense or photo?" question.
  /* eslint-disable @typescript-eslint/no-unused-vars */
  const { suggested_items: offered = [], ask_files: _asked, held: _held, ...current } = draft;
  // A draft that holds only photos is not a quote yet: the "already exists, change only what was asked" note would be wrong.
  const hasContent = Object.keys(current).some((k) => k !== "images");
  /* eslint-enable @typescript-eslint/no-unused-vars */
  const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [
    { role: "system", content: buildSystemPromptV2(ctx) },
    { role: "system", content: WHATSAPP_NOTE },
    { role: "system", content: DATES_NOTE },
  ];
  if (channelNote) messages.push({ role: "system", content: channelNote });
  else {
    // Photos already in this draft: "add the photo" right after sending one is answered with "it is attached", not with how to send.
    const n = current.images?.length ?? 0;
    const have = n
      ? `\nבהצעה הזאת כבר ${n === 1 ? "מצורפת תמונה אחת" : `מצורפות ${n} תמונות`}. כשהמשתמש מבקש לצרף או להוסיף תמונות, ענה במקום המשפט שלמעלה: "${n === 1 ? "התמונה ששלחתם כבר מצורפת להצעה" : `${n} התמונות ששלחתם כבר מצורפות להצעה`}. אפשר לשלוח כאן עוד."`
      : "";
    messages.push({ role: "system", content: PHOTOS_NOTE + have });
  }
  if (offered.length) {
    messages.push({
      role: "system",
      content:
        `## פריטים שהוצעו למשתמש בסיכום האחרון (ממוספרים)\n` +
        offered.map((s, i) => `${i + 1}. ${s.name}${s.description ? ` — ${s.description}` : ""}`).join("\n") +
        `\nכשהמשתמש עונה במספרים ("תוסיף 1 ו-3", "כן 2,4", "את כולם") — הוסף בדיוק את הפריטים האלה ל-items ` +
        `(רשימה מלאה, כולל הקיימים), עם ה-name וה-description שלהם. במצב per_item: unit_price=0 אם לא נאמר מחיר.`,
    });
  }
  if (hasContent) {
    const t = computeTotals(current);
    messages.push({
      role: "system",
      content:
        `## ההצעה כבר קיימת — המשתמש ערך אותה, ואסור לאבד את מה שבה\n` +
        `שנה רק את מה שהמשתמש ביקש בהודעה האחרונה. זו לא טיוטה ראשונה — אל תיצור הצעה מחדש.\n` +
        `הודעה שהיא רק שם / טלפון / כתובת / מייל → עדכן רק את client, בלי items, warranty, terms, comments או title.\n` +
        `שלח items רק אם ביקש לשנות פריטים (ואז רשימה מלאה, כולל כל הפריטים הקיימים כמו שהם).\n` +
        `מצב ההצעה הנוכחי:\n${JSON.stringify(current)}\n` +
        (current.pricing_mode === "per_item" ? `פריטים בלי מחיר: ${t.missingPrices}.` : ""),
    });
  }
  messages.push(...history);

  let cost = 0;
  const flags = { forced: false, refilled: false };

  const res = await openai.chat.completions.create({
    model: "gpt-4o",
    messages,
    tools: [UPDATE_QUOTE_TOOL],
    tool_choice: "auto",
    parallel_tool_calls: false,
    temperature: 0.3,
  });
  cost += costUsd("gpt-4o", res.usage) ?? 0;
  const msg = res.choices[0]?.message;
  let text = msg?.content ?? "";
  let update: QuoteUpdateV2 | null = null;

  const call = msg?.tool_calls?.find((c) => c.type === "function" && c.function.name === "update_quote");
  if (call && call.type === "function") {
    try {
      update = JSON.parse(call.function.arguments) as QuoteUpdateV2;
    } catch {
      console.warn("[wa/ai] malformed tool args:", call.function.arguments.slice(0, 200));
    }
  } else if (FALSE_UPDATE.test(text) || (hasContent && ASKED_FIELD.test([...history].reverse().find((m) => m.role === "assistant")?.content ?? ""))) {
    // The model said it changed the quote but did not call the tool, or the user answered our question
    // about a field ("לישראל יששכר" after "למי ההצעה?") and the model only chatted — force the call.
    const forced = await openai.chat.completions.create({
      model: "gpt-4o",
      messages: [...messages, { role: "assistant", content: text }],
      tools: [UPDATE_QUOTE_TOOL],
      tool_choice: { type: "function", function: { name: "update_quote" } },
      temperature: 0,
    });
    cost += costUsd("gpt-4o", forced.usage) ?? 0;
    const fc = forced.choices[0]?.message?.tool_calls?.[0];
    if (fc && fc.type === "function") {
      try {
        update = JSON.parse(fc.function.arguments) as QuoteUpdateV2;
        flags.forced = true;
      } catch { /* ignore */ }
    }
  }

  let merged: Partial<QuoteV2> = current;
  let suggestions = offered;
  if (update) {
    if (Array.isArray(update.suggested_items) && update.suggested_items.length) suggestions = update.suggested_items;
    delete update.suggested_items;
    const lastUser = [...history].reverse().find((m) => m.role === "user")?.content ?? "";
    update = safeUpdate(current, update, lastUser);
    merged = mergeQuoteV2(current, update);
    // A quote with an amount but no items — ask once more, for items only.
    if (!merged.items?.length && ((merged.total ?? 0) > 0 || merged.title)) {
      try {
        const again = await openai.chat.completions.create({
          model: "gpt-4o",
          messages: [
            ...messages,
            { role: "system", content: `בטיוטה ששלחת אין פריטים: ${JSON.stringify(update)}\nשלח עכשיו update_quote עם items בלבד: 3-6 פריטים מקצועיים שמפרטים מה העבודה כוללת${merged.pricing_mode === "total" ? " (במצב total — unit_price=0)" : ""}.` },
          ],
          tools: [UPDATE_QUOTE_TOOL],
          tool_choice: { type: "function", function: { name: "update_quote" } },
          temperature: 0.2,
        });
        cost += costUsd("gpt-4o", again.usage) ?? 0;
        const fc = again.choices[0]?.message?.tool_calls?.[0];
        if (fc && fc.type === "function") {
          const items = (JSON.parse(fc.function.arguments) as QuoteUpdateV2).items;
          if (Array.isArray(items) && items.length) {
            update = { ...update, items };
            merged = mergeQuoteV2(current, update);
            flags.refilled = true;
          }
        }
      } catch { /* keep the draft without items */ }
    }
    if (!text.trim()) text = nextQuestion(merged);
  }
  if (!text.trim()) text = "לא הבנתי — אפשר לנסח שוב?";

  // Offer only what is not in the quote yet; numbering follows this list, which is what the summary shows.
  const inQuote = new Set((merged.items ?? []).map((it) => it.name.trim()));
  suggestions = suggestions.filter((s) => s?.name && !inQuote.has(s.name.trim())).slice(0, MAX_SUGGESTIONS);
  const quote: WaQuote = suggestions.length ? { ...merged, suggested_items: suggestions } : merged;

  return { text: text.trim().slice(0, 400), quote, updated: !!update, cost, flags };
}
