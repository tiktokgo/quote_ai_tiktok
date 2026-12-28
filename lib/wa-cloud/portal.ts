import jwt from "jsonwebtoken";
import { verifyToken } from "@/lib/verifyToken";
import { normalizePhone } from "@/lib/wa-cloud/graph";
import { rest } from "@/lib/wa-cloud/store";
import { SAY_MAX } from "@/lib/wa-cloud/missed-call/settings";

/**
 * The in-app portal ("מזכירת AI" in Tiktok): Bubble opens /receptionist?token=<JWT> in an iframe, with the same
 * signed token it already makes for the quote chat (/v2): company_name, industry, user_id, phone…
 * One extra claim says whether the business has the feature:
 *   ai_receptionist: "active" | "trial"     (anything else / missing = not entitled)
 * Without it a business can look, but not connect a number or turn the bot / missed-call message on.
 */

export interface PortalCaller {
  userId: string;
  companyName: string;
  industry: string;
  /** The owner's mobile from the token (digits, 972…), if any. */
  phone: string;
  entitled: boolean;
}

const ENTITLED = new Set(["active", "trial"]);

export function callerFromToken(token: string): PortalCaller | { error: string } {
  const v = verifyToken(token);
  if (!v.valid) return { error: v.reason };
  const p = v.payload;
  // verifyToken keeps only the chat claims; the signature is already checked, so the extra claim is read from the same token.
  const claims = jwt.decode(token) as { ai_receptionist?: unknown } | null;
  if (!p.user_id || !/^[\w-]{5,64}$/.test(p.user_id)) return { error: "Token has no user_id" };
  return {
    userId: p.user_id,
    companyName: String(p.company_name).trim().slice(0, 120),
    industry: String(p.industry ?? "").trim(),
    phone: (p.phone && normalizePhone(String(p.phone))) || "",
    entitled: typeof claims?.ai_receptionist === "string" && ENTITLED.has(claims.ai_receptionist.trim().toLowerCase()),
  };
}

export function callerFromRequest(req: Request): PortalCaller | { error: string } {
  const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!bearer) return { error: "Missing token" };
  return callerFromToken(bearer);
}

/** (Final letters: "שיפוץ" / "שיפוצים" — both forms.) Tiktok's free-text industry → the receptionist's profession key (lib/wa-cloud/receptionist/professions.ts). */
const INDUSTRY_WORDS: [string, RegExp][] = [
  ["electrician", /חשמל/],
  ["plumber", /אינסטל|שרברב|צנרת/],
  ["ac", /מיזוג|מזג[נן]/],
  ["doors", /דלת|דלתות/],
  ["aluminum", /אלומיניום|חלונות|תריס/],
  ["pergola", /פרגול/],
  ["painter", /צבע|צביעה|טיח/],
  ["renovation", /שיפו[צץ]|ריצוף|בני[יה]|קבל[נן]/],
  ["catering", /קייטרינג|אוכל|אירוע|שף/],
];

export function professionFromIndustry(industry: string): string {
  return INDUSTRY_WORDS.find(([, re]) => re.test(industry))?.[0] ?? "general";
}

/** What the caller hears, with the business's name (the owner can change it). */
export function defaultGreeting(companyName: string): string {
  const name = companyName.trim();
  const line = name ? `שלום, הגעתם ל${name}. שלחנו לך עכשיו הודעה בוואטסאפ, נמשיך שם.` : "שלום, לא הספקנו לענות. שלחנו לך עכשיו הודעה בוואטסאפ, נמשיך שם.";
  return line.slice(0, SAY_MAX);
}

export interface ConversationRow {
  customer: string;
  status: string;
  facts: Record<string, string>;
  draft: { title?: string; quote_url?: string; quote_id?: string } | null;
  paused_until: string | null;
  updated_at?: string;
}

/** The latest conversations of one number, newest first. */
export async function recentConversations(phoneNumberId: string, limit = 30): Promise<ConversationRow[]> {
  const res = await rest(
    `wa_cloud_conversations?phone_number_id=eq.${encodeURIComponent(phoneNumberId)}&select=customer,status,facts,draft,paused_until,updated_at&order=updated_at.desc&limit=${limit}`,
  );
  if (!res.ok) throw new Error(`wa_cloud_conversations read HTTP ${res.status}`);
  return (await res.json()) as ConversationRow[];
}
