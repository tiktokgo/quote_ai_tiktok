import jwt from "jsonwebtoken";
import { normalizePhone } from "@/lib/wa-cloud/graph";
import { rest } from "@/lib/wa-cloud/store";
import { SAY_MAX } from "@/lib/wa-cloud/missed-call/settings";

/**
 * The in-app portal ("מזכירת AI" in Tiktok): Bubble asks POST /api/token for a token with scope "receptionist"
 * (user_id, company_name, industry, phone, ai_receptionist) and opens /receptionist?token=<JWT> in an iframe.
 *   ai_receptionist: "active" | "trial"     (anything else / missing = not entitled)
 * Without it a business can look, but not connect a number or turn the bot / missed-call message on.
 * Only this scope is accepted: a chat token (/v2, up to 30 days) cannot open the portal.
 */

export interface PortalCaller {
  userId: string;
  companyName: string;
  industry: string;
  /** The owner's mobile from the token (digits, 972…), if any. */
  phone: string;
  entitled: boolean;
  /** The owner's ManyChat contact on Tiktok's WhatsApp (digits), if Bubble sent it. */
  manychatId: string;
}

const ENTITLED = new Set(["active", "trial"]);

export function callerFromToken(token: string): PortalCaller | { error: string } {
  const secret = process.env.JWT_SECRET;
  if (!secret) return { error: "JWT_SECRET not configured" };
  if (!token) return { error: "Missing token" };
  let p: Record<string, unknown>;
  try {
    p = jwt.verify(token, secret, { algorithms: ["HS256"] }) as Record<string, unknown>;
  } catch (err) {
    return { error: `Token error: ${err instanceof Error ? err.message : String(err)}` };
  }
  if (p.scope !== "receptionist") return { error: "Not a receptionist token" };
  const userId = typeof p.user_id === "string" ? p.user_id : "";
  if (!/^[\w-]{5,64}$/.test(userId)) return { error: "Token has no user_id" };
  const companyName = typeof p.company_name === "string" ? p.company_name.trim().slice(0, 120) : "";
  if (!companyName) return { error: "Token missing company_name" };
  const status = typeof p.ai_receptionist === "string" ? p.ai_receptionist.trim().toLowerCase() : "";
  return {
    userId,
    companyName,
    industry: typeof p.industry === "string" ? p.industry.trim() : "",
    phone: (typeof p.phone === "string" && p.phone && normalizePhone(p.phone)) || "",
    entitled: ENTITLED.has(status),
    manychatId: typeof p.manychat_id === "string" && /^\d{1,20}$/.test(p.manychat_id) ? p.manychat_id : "",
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

/** Did it already work once: the receptionist answered a customer, or a missed call got its WhatsApp. Decides whether the setup steps are shown. */
export async function setupStatus(phoneNumberId: string): Promise<{ answered: boolean; call: boolean }> {
  const pn = encodeURIComponent(phoneNumberId);
  const any = async (path: string) => {
    const res = await rest(`${path}&limit=1`);
    if (!res.ok) throw new Error(`setup status HTTP ${res.status}`);
    return ((await res.json()) as unknown[]).length > 0;
  };
  const [answered, call] = await Promise.all([
    any(`wa_cloud_conversations?phone_number_id=eq.${pn}&last_handled_id=not.is.null&select=customer`),
    any(`wa_cloud_missed_calls?phone_number_id=eq.${pn}&outcome=like.sent*&select=id`),
  ]);
  return { answered, call };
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
