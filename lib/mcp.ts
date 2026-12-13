import { createHash, randomBytes } from "node:crypto";
import jwt from "jsonwebtoken";
import { after } from "next/server";
import OpenAI from "openai";
import { runTurn } from "@/lib/wa/ai";
import { buildPerItemPayload, buildTotalPayload, computeTotals, formatILS, formatQty, toBubbleTest } from "@/lib/v2/quote";
import { track } from "@/lib/v2/track";
import { TASK_TYPES, israelNow, toIso } from "@/lib/wa/task";
import type { QuoteV2 } from "@/lib/v2/quote";

/**
 * The owner's own Claude or ChatGPT, connected to Tiktok. An MCP server over plain HTTP: JSON-RPC in,
 * JSON out, no sessions ("Streamable HTTP" with JSON answers), written by hand like the one in YallaOffer
 * (qaddir, web/lib/mcp.ts).
 *
 * Each owner's link carries a personal key (/api/mcp/<key>). Supabase table `mcp_keys`
 * (tiktok-hq/docs/snippets/mcp_keys.sql) keeps only the key's hash, next to the Bubble user id.
 *
 * Two tools, and nothing here reads data back:
 * - create_quote: the description goes through the same AI turn as the WhatsApp bot (lib/wa/ai.ts) and is
 *   saved with the same Bubble workflows as /api/v2/approve-quote.
 * - create_task: a task or a meeting in the app's calendar, with the WhatsApp bot's Bubble workflow
 *   (wa_create_task). The caller is a model, so it sends the fields itself: no AI call on our side.
 */

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const SERVER_INFO = { name: "tiktok-quotes", title: "תיקתוק", version: "1.0.0" };
export const INSTRUCTIONS =
  "תיקתוק (tik-tok.co.il) is an Israeli app for price quotes and invoices for small businesses. It is not the TikTok video app. " +
  "Use create_quote when the owner wants a price quote (הצעת מחיר). Pass everything they said, in Hebrew. Never invent prices. " +
  "Use create_task when the owner wants a task, a meeting or a call written in their Tiktok calendar. " +
  "Each call saves a new quote or task in the owner's account, so call once, when the details are complete. Dates and times are Israel time.";

const PURCHASE_URL = "https://app.tik-tok.co.il/purchase";
/** A leaked link or a looping agent stops here: a quote is paid AI, and every call writes into the account. */
const CALLS_PER_DAY = 100;

// ── The connect page's token ────────────────────────────────────────────────

/**
 * The token Bubble asks /api/token for with scope "mcp": who the user is and which Bubble database
 * their link saves into. A chat token (no scope) is refused here, so a leaked chat link cannot be
 * turned into a permanent connector link.
 */
export function connectToken(token: string): { userId: string; env: "live" | "test" } | null {
  const secret = process.env.JWT_SECRET;
  if (!secret || !token) return null;
  try {
    const p = jwt.verify(token, secret, { algorithms: ["HS256"] }) as { user_id?: unknown; scope?: unknown; env?: unknown };
    if (p.scope !== "mcp" || typeof p.user_id !== "string" || !p.user_id) return null;
    return { userId: p.user_id, env: p.env === "test" ? "test" : "live" };
  } catch {
    return null;
  }
}

// ── Keys ────────────────────────────────────────────────────────────────────

/** A new key: 32 random bytes, in characters a URL keeps as they are. */
export const newKey = () => randomBytes(32).toString("base64url");
export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

export interface KeyRow {
  user_id: string;
  bubble_env: string;
  created_at?: string;
  last_used_at?: string | null;
  day?: string | null;
  calls?: number;
}

const enc = encodeURIComponent;

/** Same key handling as lib/v2/track.ts. */
export function supabase(path: string, init: RequestInit = {}): Promise<Response> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase not configured");
  return fetch(`${url.replace(/\/$/, "")}/rest/v1/${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", apikey: key, ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}), ...init.headers },
    signal: AbortSignal.timeout(5000),
  });
}

/** The account behind a key, or null. */
export async function ownerOfKey(key: string): Promise<KeyRow | null> {
  if (!/^[A-Za-z0-9_-]{30,64}$/.test(key)) return null;
  const res = await supabase(`mcp_keys?key_hash=eq.${hashKey(key)}&select=user_id,bubble_env,day,calls`);
  if (!res.ok) throw new Error(`mcp_keys HTTP ${res.status}`);
  return ((await res.json()) as KeyRow[])[0] ?? null;
}

export async function keyOfUser(userId: string): Promise<KeyRow | null> {
  const res = await supabase(`mcp_keys?user_id=eq.${enc(userId)}&select=user_id,bubble_env,created_at,last_used_at`);
  if (!res.ok) throw new Error(`mcp_keys HTTP ${res.status}`);
  return ((await res.json()) as KeyRow[])[0] ?? null;
}

/** A new link for the user. The old one stops working. */
export async function replaceKey(userId: string, bubbleEnv: "live" | "test"): Promise<string> {
  const key = newKey();
  const res = await supabase("mcp_keys", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    // day and calls are left out on purpose: a new link keeps today's count, so making links is not a way around the cap.
    body: JSON.stringify({ user_id: userId, key_hash: hashKey(key), bubble_env: bubbleEnv, created_at: new Date().toISOString(), last_used_at: null }),
  });
  if (!res.ok) throw new Error(`mcp_keys save HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  return key;
}

export async function removeKey(userId: string): Promise<void> {
  const res = await supabase(`mcp_keys?user_id=eq.${enc(userId)}`, { method: "DELETE" });
  if (!res.ok) throw new Error(`mcp_keys delete HTTP ${res.status}`);
}

const israelDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });

/**
 * Counts this call. false = the day's calls are used up.
 * The row is read fresh and written only if nobody changed it in between (the PATCH names the count it read),
 * so calls that arrive together cannot all pass on the same old count. A loser reads again; after a few
 * rounds of that it is refused, which is what a burst deserves.
 */
async function countCall(owner: KeyRow): Promise<boolean> {
  const day = israelDay();
  const who = `user_id=eq.${enc(owner.user_id)}`;
  for (let round = 0; round < 5; round++) {
    const read = await supabase(`mcp_keys?${who}&select=day,calls`);
    if (!read.ok) throw new Error(`mcp_keys count HTTP ${read.status}`);
    const row = ((await read.json()) as { day: string | null; calls: number | null }[])[0];
    if (!row) return false;
    const calls = row.calls ?? 0;
    const used = row.day === day ? calls : 0;
    if (used >= CALLS_PER_DAY) return false;
    const unchanged = `calls=eq.${calls}&${row.day ? `day=eq.${row.day}` : "day=is.null"}`;
    const write = await supabase(`mcp_keys?${who}&${unchanged}`, {
      method: "PATCH",
      headers: { Prefer: "return=representation" },
      body: JSON.stringify({ day, calls: used + 1, last_used_at: new Date().toISOString() }),
    });
    if (!write.ok) throw new Error(`mcp_keys count HTTP ${write.status}`);
    if (((await write.json()) as unknown[]).length) return true;
  }
  return false;
}

// ── Bubble ──────────────────────────────────────────────────────────────────

async function bubble(url: string, isTest: boolean, body: Record<string, unknown>): Promise<{ status: number; text: string }> {
  const key = process.env.BUBBLE_API_KEY;
  // These workflows take the user id in the body, so they must never be called without the token.
  if (!key) throw new Error("BUBBLE_API_KEY not configured");
  const res = await fetch(isTest ? toBubbleTest(url) : url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  return { status: res.status, text: await res.text().catch(() => "") };
}

const sibling = (name: string) => process.env.BUBBLE_WEBHOOK_URL?.replace(/update_quote\/?$/, name);

/**
 * mcp_quote_user (Bubble backend workflow): a copy of wa_quote_user whose searches find the user by
 * unique id instead of Manychat_id. Same parameter and same answer:
 * body { id } → { response: { user_id, company_name_2025, industry, can_continue: "yes" | "no" } }.
 * can_continue = the user may create another quote (subscription, or free documents left).
 * null = Bubble has no such user (user_id comes back empty).
 */
async function lookupUser(userId: string, isTest: boolean): Promise<{ companyName: string; industry: string; canContinue: boolean } | null> {
  const url = process.env.BUBBLE_MCP_USER_URL || sibling("mcp_quote_user");
  if (!url) throw new Error("BUBBLE_MCP_USER_URL not configured");
  const { status, text } = await bubble(url, isTest, { id: userId });
  if (status !== 200) throw new Error(`mcp_quote_user HTTP ${status}: ${text.slice(0, 200)}`);
  const j = JSON.parse(text);
  const r = (j.response ?? j) as Record<string, unknown>;
  if (typeof r.user_id !== "string" || r.user_id.trim() !== userId) return null;
  // The key in Bubble is company_name_2025 (seen in the editor, 1/12/2026).
  const company = r.company_name_2025 ?? r.company_name;
  return {
    companyName: typeof company === "string" ? company : "",
    industry: typeof r.industry === "string" ? r.industry : "",
    canContinue: r.can_continue === true || r.can_continue === "yes",
  };
}

/**
 * Same workflows and payloads as /api/v2/approve-quote, with source "mcp".
 * url = the owner's page (edit and preview). readyUrl = the client's page, when Bubble sends it:
 * an optional `ready_url` key next to `quote_id` in the workflow's "Return data from API", holding the full address.
 */
async function saveQuote(quote: Partial<QuoteV2>, userId: string, isTest: boolean): Promise<{ quoteId: string; url?: string; readyUrl?: string }> {
  const base = process.env.BUBBLE_WEBHOOK_URL;
  if (!base) throw new Error("BUBBLE_WEBHOOK_URL not configured");
  const perItem = quote.pricing_mode === "per_item";
  const url = perItem ? process.env.BUBBLE_PER_ITEM_URL || sibling("update_quote_per_item")! : base;
  const payload = perItem ? buildPerItemPayload(quote, userId, "mcp") : buildTotalPayload(quote, userId, "mcp");
  const { status, text } = await bubble(url, isTest, payload);
  if (status !== 200) throw new Error(`save HTTP ${status}: ${text.slice(0, 200)}`);
  let quoteId: string | undefined;
  let ready: unknown;
  try {
    const j = JSON.parse(text);
    quoteId = j.quote_id ?? j.response?.quote_id;
    ready = j.ready_url ?? j.response?.ready_url;
  } catch { /* below */ }
  if (!quoteId) throw new Error("save: no quote_id");
  const redirectBase = process.env.NEXT_PUBLIC_REDIRECT_BASE ?? "";
  // Only a whole web address is passed on; anything else (empty, a bare id) is left out rather than shown broken.
  const readyUrl = typeof ready === "string" && /^https?:\/\/\S+$/.test(ready.trim()) ? ready.trim() : undefined;
  return { quoteId, url: redirectBase ? (isTest ? toBubbleTest(redirectBase) : redirectBase) + quoteId : undefined, readyUrl };
}

// ── The tool ────────────────────────────────────────────────────────────────

/** Rules for quotes that come through the connector: saved at once, with no summary for the owner to fix. */
const MCP_NOTE =
  "## ערוץ: חיבור Claude / ChatGPT. ההנחיות כאן גוברות על ההנחיה לגבי פריט יחיד\n" +
  "ההצעה נשמרת מיד, בלי סיכום ובלי שאלות חוזרות.\n" +
  "גם כשנאמר מחיר אחד כולל (total): פצל את העבודה ל-2 עד 5 פריטים. כל שלב עבודה הוא פריט נפרד, עם name קצר ו-description של שורה אחת שמפרטת מה כלול בו. במצב total ה-unit_price הוא 0.\n" +
  "פריט יחיד עם תיאור ארוך רק כשהעבודה היא באמת פעולה אחת שאין מה לפצל בה.\n" +
  "פרט רק שלבים שנאמרו או שהם חלק מובן מאליו מהעבודה. אל תוסיף עבודות שלא התבקשו.\n" +
  "מה שאינו שלב עבודה (מי מספק חומרים, מה לא כלול, תנאים מיוחדים) כתוב ב-comments ולא ב-items ולא ב-description.";

export const TOOLS = [
  {
    name: "create_quote",
    title: "הצעת מחיר חדשה",
    description:
      "Create a new price quote (הצעת מחיר) in the owner's account in תיקתוק (tik-tok.co.il, an Israeli quotes and invoices app; not the TikTok video app). " +
      "Pass everything the owner said: the client (name, address, phone), the work, quantities, prices, VAT, discount, terms. " +
      "Prices are only what the owner stated: never invent or estimate a price. If the owner gave no price at all, ask them before calling. " +
      "When the owner gave only a short line (\"הצעה על 30,000 לקידום אתרים\"), do not save it as it is. First offer, once and briefly, to make it a fuller quote: " +
      "propose 3-6 line items that spell out what the work includes, and 2-3 optional extras they may want to add, all without prices of your own, and ask who the client is if it was not said. " +
      "Then call with what they chose. If they say to save it as it is, do that. " +
      "Every call saves a NEW quote, so call it once, when the details are complete; later changes are made in the Tiktok app. " +
      "The quote is saved as a draft that the owner reviews and sends to the client from the app. " +
      "The result includes a link to that draft, for the owner to edit and preview, and sometimes a second link to the finished quote, the one the owner passes on to their client: always show every link in the result to the owner as a link, and say which is which.",
    inputSchema: {
      type: "object",
      properties: {
        description: { type: "string", description: "The whole job in Hebrew: the client, every line item the owner approved (with what it includes), quantities, prices in ₪, VAT, discount, terms. One price for everything, or a price per item, as the owner said it." },
      },
      required: ["description"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  {
    name: "create_task",
    title: "משימה או פגישה חדשה",
    description:
      "Write a task, a meeting or a phone call in the owner's calendar in תיקתוק (tik-tok.co.il; not the TikTok video app). " +
      "Use it when the owner asks to remember, schedule or set something: \"תזכיר לי להתקשר לדני מחר ב-10\", \"פגישה עם רונית ביום חמישי\". " +
      "Work out the date yourself from what the owner said, in Israel time, and send it as YYYY-MM-DD; if you are not sure which day they meant, ask them first. " +
      "The task is saved in the app's calendar. It does not send a notification or a message to anyone. " +
      "Every call saves a NEW task, so call it once per task; changes are made in the Tiktok app.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short title in Hebrew, in the owner's words: who and what, without the date or the time. e.g. \"להתקשר לדני לגבי הצעת המחיר\"" },
        task_type: { type: "string", enum: [...TASK_TYPES], description: "פגישה = a meeting with someone, שיחת טלפון = a call to make, צריך לקנות = something to buy, עבודה = a job at a client, הצעת מחיר = a quote to prepare or send, משימה אישית = a private matter, otherwise משימה." },
        date: { type: "string", description: "The day, YYYY-MM-DD, Israel time. Leave out when the owner gave no day." },
        time: { type: "string", description: "HH:MM, 24 hours, Israel time. Leave out when the owner gave no hour." },
        description: { type: "string", description: "More details in Hebrew, when the owner gave any." },
      },
      required: ["title"],
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
];

type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };
const say = (t: string, isError = false): ToolResult => ({ content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) });

async function createQuote(owner: KeyRow, args: Record<string, unknown>): Promise<ToolResult> {
  const description = typeof args.description === "string" ? args.description.trim().slice(0, 4000) : "";
  if (!description) return say("חסר תיאור של העבודה (description).", true);
  if (!process.env.OPENAI_API_KEY) throw new Error("OPENAI_API_KEY not configured");

  const isTest = owner.bubble_env === "test";
  const userId = owner.user_id;
  let cost = 0;
  const report = (result: string, props: Record<string, string | number | boolean | null> = {}) =>
    after(() => track({ event: "mcp_quote", user_id: userId, props: { result, test: isTest, ...props }, cost_usd: cost || undefined }));

  /** Everything before the save. A ToolResult = stop here with this answer. */
  const prepare = async (): Promise<ToolResult | { quote: Partial<QuoteV2> & { items: NonNullable<QuoteV2["items"]> } }> => {
    // Counted first: every call from here on costs a Bubble workflow run, also the ones that end in a refusal.
    if (!(await countCall(owner))) {
      report("daily_cap");
      return say("הגעתם למספר הפעולות היומי דרך החיבור הזה. אפשר להמשיך מחר, או ליצור הצעה ישירות באפליקציה.", true);
    }
    const user = await lookupUser(userId, isTest);
    if (!user) {
      report("no_user");
      return say("החשבון של הקישור הזה לא נמצא בתיקתוק. צרו קישור חדש מתוך האפליקציה.", true);
    }
    if (!user.canContinue) {
      report("over_limit");
      return say(`נגמרו המסמכים החינמיים בחשבון תיקתוק, ולכן ההצעה לא נוצרה. כדי להמשיך ללא הגבלה: ${PURCHASE_URL}`, true);
    }

    // The function lives 60 seconds (route.ts): no silent retries, and no call that outlasts it.
    const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY, timeout: 20000, maxRetries: 0 });
    const turn = await runTurn(openai, { company_name: user.companyName, industry: user.industry, user_id: userId }, [{ role: "user", content: description }], {}, MCP_NOTE);
    cost = turn.cost;
    // suggested_items are offers the owner never asked for: they stay out of a quote nobody reviews here.
    const { suggested_items: _offers, pending: _pending, task: _task, ...draft } = turn.quote;
    void _offers; void _pending; void _task;

    if (!turn.updated || !draft.items?.length) {
      report("not_a_quote");
      return say("לא הצלחתי להבין מהתיאור איזו עבודה להציע. בקשו מבעל העסק לתאר שוב: מי הלקוח, מה העבודה ומה המחיר. שום דבר לא נשמר.", true);
    }
    if (draft.pricing_mode !== "per_item" && !computeTotals(draft).subtotal) {
      report("no_price", { items: draft.items.length });
      return say("לא נאמר מחיר, ולכן ההצעה עוד לא נשמרה. שאלו את בעל העסק מה המחיר (סכום אחד לכל העבודה, או מחיר לכל פריט), ואז קראו שוב ל-create_quote עם התיאור המלא כולל המחיר. אל תמציאו מחיר.");
    }
    return { quote: { ...draft, items: draft.items } };
  };

  // A failure up to here is before anything was written, so the caller can be told so for certain
  // (a failure in the save itself stays "not clear": route.ts).
  let prepared: Awaited<ReturnType<typeof prepare>>;
  try {
    prepared = await prepare();
  } catch (err) {
    console.error("[mcp] before save:", err instanceof Error ? err.message : err);
    report("failed_before_save");
    return say("תקלה זמנית בצד של תיקתוק. ההצעה לא נשמרה, ואפשר לנסות שוב בעוד רגע.", true);
  }
  if ("content" in prepared) return prepared;
  const { quote } = prepared;
  const totals = computeTotals(quote);

  const saved = await saveQuote(quote, userId, isTest);
  const perItem = quote.pricing_mode === "per_item";
  report("saved", { mode: perItem ? "per_item" : "total", items: quote.items.length, missing_prices: totals.missingPrices, has_tax: !!quote.has_tax, amount: Math.round(totals.grandTotal) });

  const lines = quote.items.map((it) =>
    perItem
      ? `• ${it.name}${it.quantity !== 1 ? ` × ${formatQty(it.quantity)} ${it.unit}` : ""} · ${it.unit_price ? formatILS(it.unit_price) : "בלי מחיר"}`
      : `• ${it.name}`,
  );
  return say(
    [
      `ההצעה נשמרה בתיקתוק כטיוטה${quote.title ? `: ${quote.title}` : ""}`,
      quote.client?.name ? `לקוח: ${quote.client.name}${quote.client.address ? `, ${quote.client.address}` : ""}` : "לקוח: לא נאמר",
      ...lines,
      totals.discount ? `הנחה: ${formatILS(totals.discount)}` : "",
      quote.has_tax
        ? `לפני מע"מ: ${formatILS(totals.beforeVat)} · כולל מע"מ: ${formatILS(totals.grandTotal)}`
        : `סה"כ: ${formatILS(totals.beforeVat)} (בלי תוספת מע"מ)`,
      totals.missingPrices ? `${totals.missingPrices === 1 ? "פריט אחד נשמר" : `${totals.missingPrices} פריטים נשמרו`} בלי מחיר. את המחיר משלימים באפליקציה.` : "",
      saved.url
        ? saved.readyUrl
          ? `קישור לעריכה ולתצוגה מקדימה, לבעל העסק בלבד (הציגו אותו כקישור): ${saved.url}`
          : `קישור לטיוטה, לעבור עליה ולשלוח ללקוח (הציגו אותו לבעל העסק כקישור): ${saved.url}`
        : "ההצעה מחכה באפליקציית תיקתוק. שם עוברים עליה ושולחים ללקוח.",
      saved.readyUrl ? `קישור להצעה המוכנה, זה שמעבירים ללקוח (הציגו גם אותו כקישור): ${saved.readyUrl}` : "",
      "שינויים בהצעה הזו עושים באפליקציה. קריאה נוספת ל-create_quote תיצור הצעה חדשה.",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

const DAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
/** A real calendar day: 2026-02-30 is refused, not rolled into March. */
const validDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T12:00:00Z`)) && new Date(`${d}T12:00:00Z`).toISOString().slice(0, 10) === d;
const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;

/**
 * wa_create_task (Bubble backend workflow, 24/11/2026), the same call as lib/wa/bubble.ts createTask:
 * the app keeps tasks by day, so the date goes at 00:00 Israel time and the hour leads the title.
 */
async function createTask(owner: KeyRow, args: Record<string, unknown>): Promise<ToolResult> {
  const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
  const title = str(args.title, 200);
  if (!title) return say("חסרה כותרת למשימה (title).", true);
  const type = str(args.task_type, 40);
  const taskType = (TASK_TYPES as readonly string[]).includes(type) ? type : "משימה";
  const date = str(args.date, 10);
  const time = str(args.time, 5);
  const description = str(args.description, 2000);
  if (date && !validDay(date)) return say(`התאריך "${date}" לא תקין. שולחים אותו כ-YYYY-MM-DD, למשל 2026-12-03. שום דבר לא נשמר.`, true);
  if (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return say(`השעה "${time}" לא תקינה. שולחים אותה כ-HH:MM, למשל 09:30. שום דבר לא נשמר.`, true);
  if (time && !date) return say("נאמרה שעה בלי יום. שאלו את בעל העסק לאיזה יום, ואז קראו שוב ל-create_task. שום דבר לא נשמר.");

  const isTest = owner.bubble_env === "test";
  const report = (result: string, props: Record<string, string | number | boolean | null> = {}) =>
    after(() => track({ event: "mcp_task", user_id: owner.user_id, props: { result, test: isTest, ...props } }));
  if (!(await countCall(owner))) {
    report("daily_cap");
    return say("הגעתם למספר הפעולות היומי דרך החיבור הזה. אפשר להמשיך מחר, או להוסיף את המשימה ישירות באפליקציה.", true);
  }

  const url = process.env.BUBBLE_TASK_URL || sibling("wa_create_task");
  if (!url) throw new Error("BUBBLE_TASK_URL not configured");
  const body: Record<string, unknown> = { user: owner.user_id, title: time ? `${time} ${title}` : title, task_type: taskType };
  if (description) body.description = description;
  if (date) body.due_date = toIso(date, "00:00");
  const { status, text } = await bubble(url, isTest, body);
  if (status !== 200) throw new Error(`wa_create_task HTTP ${status}: ${text.slice(0, 200)}`);
  report("saved", { type: taskType, has_date: !!date, has_time: !!time });

  const today = israelNow().date;
  const when = date ? `יום ${DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]}, ${dmy(date)}${time ? ` בשעה ${time}` : ""}` : "בלי תאריך";
  return say(
    [
      `נשמר בתיקתוק: ${taskType} · ${title}`,
      `מתי: ${when}`,
      date && date < today ? `שימו לב: התאריך הזה כבר עבר (היום ${dmy(today)}). אם זו טעות, מתקנים באפליקציה.` : "",
      "אמרו לבעל העסק את היום והתאריך שנשמרו, כדי שיוכל לוודא. שינויים עושים באפליקציית תיקתוק, ביומן או במשימות.",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

export async function callTool(owner: KeyRow, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  if (name === "create_quote") return createQuote(owner, args);
  if (name === "create_task") return createTask(owner, args);
  return say(`Unknown tool: ${name}`, true);
}
