import { createHash, randomBytes } from "node:crypto";
import { after } from "next/server";
import OpenAI from "openai";
import { runTurn } from "@/lib/wa/ai";
import { buildPerItemPayload, buildTotalPayload, computeTotals, formatILS, formatQty, toBubbleTest } from "@/lib/v2/quote";
import { track } from "@/lib/v2/track";
import type { QuoteV2 } from "@/lib/v2/quote";

/**
 * The owner's own Claude or ChatGPT, connected to Tiktok. An MCP server over plain HTTP: JSON-RPC in,
 * JSON out, no sessions ("Streamable HTTP" with JSON answers), written by hand like the one in YallaOffer
 * (qaddir, web/lib/mcp.ts).
 *
 * Each owner's link carries a personal key (/api/mcp/<key>). Supabase table `mcp_keys`
 * (tiktok-hq/docs/snippets/mcp_keys.sql) keeps only the key's hash, next to the Bubble user id.
 *
 * One tool, create_quote: the description goes through the same AI turn as the WhatsApp bot (lib/wa/ai.ts)
 * and is saved with the same Bubble workflows as /api/v2/approve-quote. Nothing here reads quotes back.
 */

export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const SERVER_INFO = { name: "tiktok-quotes", title: "תיקתוק", version: "1.0.0" };
export const INSTRUCTIONS =
  "תיקתוק (tik-tok.co.il) is an Israeli app for price quotes and invoices for small businesses. It is not the TikTok video app. " +
  "Use create_quote when the owner wants a price quote (הצעת מחיר). Pass everything they said, in Hebrew. Never invent prices. " +
  "Each call saves a new quote in the owner's account, so call it once, when the details are complete.";

const PURCHASE_URL = "https://app.tik-tok.co.il/purchase";
/** A leaked link or a looping agent stops here: every call is paid AI. */
const CALLS_PER_DAY = 40;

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
    body: JSON.stringify({ user_id: userId, key_hash: hashKey(key), bubble_env: bubbleEnv, created_at: new Date().toISOString(), last_used_at: null, day: null, calls: 0 }),
  });
  if (!res.ok) throw new Error(`mcp_keys save HTTP ${res.status}: ${(await res.text().catch(() => "")).slice(0, 200)}`);
  return key;
}

export async function removeKey(userId: string): Promise<void> {
  const res = await supabase(`mcp_keys?user_id=eq.${enc(userId)}`, { method: "DELETE" });
  if (!res.ok) throw new Error(`mcp_keys delete HTTP ${res.status}`);
}

const israelDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Jerusalem" });

/** Counts this call. false = the day's calls are used up. */
async function countCall(owner: KeyRow): Promise<boolean> {
  const day = israelDay();
  const used = owner.day === day ? owner.calls ?? 0 : 0;
  if (used >= CALLS_PER_DAY) return false;
  const res = await supabase(`mcp_keys?user_id=eq.${enc(owner.user_id)}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ day, calls: used + 1, last_used_at: new Date().toISOString() }),
  });
  if (!res.ok) throw new Error(`mcp_keys count HTTP ${res.status}`);
  return true;
}

// ── Bubble ──────────────────────────────────────────────────────────────────

async function bubble(url: string, isTest: boolean, body: Record<string, unknown>): Promise<{ status: number; text: string }> {
  const key = process.env.BUBBLE_API_KEY;
  const res = await fetch(isTest ? toBubbleTest(url) : url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(key ? { Authorization: `Bearer ${key}` } : {}) },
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

/** Same workflows and payloads as /api/v2/approve-quote, with source "mcp". */
async function saveQuote(quote: Partial<QuoteV2>, userId: string, isTest: boolean): Promise<{ quoteId: string; url?: string }> {
  const base = process.env.BUBBLE_WEBHOOK_URL;
  if (!base) throw new Error("BUBBLE_WEBHOOK_URL not configured");
  const perItem = quote.pricing_mode === "per_item";
  const url = perItem ? process.env.BUBBLE_PER_ITEM_URL || sibling("update_quote_per_item")! : base;
  const payload = perItem ? buildPerItemPayload(quote, userId, "mcp") : buildTotalPayload(quote, userId, "mcp");
  const { status, text } = await bubble(url, isTest, payload);
  if (status !== 200) throw new Error(`save HTTP ${status}: ${text.slice(0, 200)}`);
  let quoteId: string | undefined;
  try {
    const j = JSON.parse(text);
    quoteId = j.quote_id ?? j.response?.quote_id;
  } catch { /* below */ }
  if (!quoteId) throw new Error("save: no quote_id");
  const redirectBase = process.env.NEXT_PUBLIC_REDIRECT_BASE ?? "";
  return { quoteId, url: redirectBase ? (isTest ? toBubbleTest(redirectBase) : redirectBase) + quoteId : undefined };
}

// ── The tool ────────────────────────────────────────────────────────────────

export const TOOLS = [
  {
    name: "create_quote",
    title: "הצעת מחיר חדשה",
    description:
      "Create a new price quote (הצעת מחיר) in the owner's account in תיקתוק (tik-tok.co.il, an Israeli quotes and invoices app; not the TikTok video app). " +
      "Pass everything the owner said: the client (name, address, phone), the work, quantities, prices, VAT, discount, terms. " +
      "Prices are only what the owner stated: never invent or estimate a price. If the owner gave no price at all, ask them before calling. " +
      "Every call saves a NEW quote, so call it once, when the details are complete; later changes are made in the Tiktok app. " +
      "The quote is saved as a draft that the owner reviews and sends to the client from the app.",
    inputSchema: {
      type: "object",
      properties: {
        description: { type: "string", description: "The job in the owner's words, in Hebrew: the client, the work, quantities and prices in ₪." },
      },
      required: ["description"],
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

  const user = await lookupUser(userId, isTest);
  if (!user) {
    report("no_user");
    return say("החשבון של הקישור הזה לא נמצא בתיקתוק. צרו קישור חדש מתוך האפליקציה.", true);
  }
  if (!user.canContinue) {
    report("over_limit");
    return say(`נגמרו המסמכים החינמיים בחשבון תיקתוק, ולכן ההצעה לא נוצרה. כדי להמשיך ללא הגבלה: ${PURCHASE_URL}`, true);
  }
  if (!(await countCall(owner))) {
    report("daily_cap");
    return say("הגעתם למספר ההצעות היומי דרך החיבור הזה. אפשר להמשיך מחר, או ליצור הצעה ישירות באפליקציה.", true);
  }

  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const turn = await runTurn(openai, { company_name: user.companyName, industry: user.industry, user_id: userId }, [{ role: "user", content: description }], {});
  cost = turn.cost;
  // suggested_items are offers the owner never asked for: they stay out of a quote nobody reviews here.
  const { suggested_items: _offers, pending: _pending, task: _task, ...quote } = turn.quote;
  void _offers; void _pending; void _task;

  if (!turn.updated || !quote.items?.length) {
    report("not_a_quote");
    return say("לא הצלחתי להבין מהתיאור איזו עבודה להציע. בקשו מבעל העסק לתאר שוב: מי הלקוח, מה העבודה ומה המחיר. שום דבר לא נשמר.", true);
  }
  const totals = computeTotals(quote);
  if (quote.pricing_mode !== "per_item" && !totals.subtotal) {
    report("no_price", { items: quote.items.length });
    return say("לא נאמר מחיר, ולכן ההצעה עוד לא נשמרה. שאלו את בעל העסק מה המחיר (סכום אחד לכל העבודה, או מחיר לכל פריט), ואז קראו שוב ל-create_quote עם התיאור המלא כולל המחיר. אל תמציאו מחיר.");
  }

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
      saved.url ? `לעבור על ההצעה ולשלוח ללקוח: ${saved.url}` : "ההצעה מחכה באפליקציית תיקתוק. שם עוברים עליה ושולחים ללקוח.",
      "שינויים בהצעה הזו עושים באפליקציה. קריאה נוספת ל-create_quote תיצור הצעה חדשה.",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

export async function callTool(owner: KeyRow, name: string, args: Record<string, unknown>): Promise<ToolResult> {
  if (name === "create_quote") return createQuote(owner, args);
  return say(`Unknown tool: ${name}`, true);
}
