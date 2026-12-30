import { safeEqual } from "@/lib/auth";
import { callerFromRequest, type PortalCaller } from "@/lib/wa-cloud/portal";
import { graphVersion } from "@/lib/wa-cloud/graph";
import { connectionsOf, getConnection, publicConnection } from "@/lib/wa-cloud/connections";
import { connectBusiness, disconnectBusiness, SignupError } from "@/lib/wa-cloud/signup";
import { normalizePhone } from "@/lib/wa-cloud/graph";
import { getBusiness } from "@/lib/wa-cloud/receptionist/db";
import { entitlementOf } from "@/lib/wa-cloud/entitlement";
import { saveSettings, settingsOf } from "@/lib/wa-cloud/missed-call/handle";

/**
 * Embedded Signup: a business connects its own WhatsApp number to Tiktok.
 * GET  → what the browser needs for FB.login (app id, configuration id, Graph version). Public values.
 * POST { action: "connect", code, waba_id, phone_number_id?, coexistence } | { action: "disconnect", phone_number_id }
 *      | { action: "list" } | demo only: { action: "assign_twilio", phone_number_id, twilio_number }
 * Who is asking:
 *  - a Tiktok user: Authorization: Bearer <JWT> (the in-app portal) — sees and changes only their own numbers,
 *    and may connect only with the ai_receptionist claim (lib/wa-cloud/portal.ts);
 *  - the demo page: x-demo-key — may pass bubble_user_id and sees every number (Amit's tests).
 * Env (Preview first): META_APP_ID, WA_SIGNUP_CONFIG_ID (Meta → Facebook Login for Business → Configurations),
 * META_APP_SECRET (already set; also the token encryption key unless WA_CLOUD_TOKEN_KEY is set).
 */

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const json = (data: unknown, status = 200) => Response.json(data, { status });

export async function GET() {
  const appId = process.env.META_APP_ID;
  const configId = process.env.WA_SIGNUP_CONFIG_ID;
  if (!appId || !configId) return json({ error: "not_configured", missing: [!appId && "META_APP_ID", !configId && "WA_SIGNUP_CONFIG_ID"].filter(Boolean) }, 503);
  return json({ appId, configId, version: graphVersion() });
}

type Caller = ({ kind: "user" } & PortalCaller) | { kind: "demo" };

function who(req: Request): Caller | null {
  if (req.headers.get("authorization")) {
    const u = callerFromRequest(req);
    return "error" in u ? null : { kind: "user", ...u };
  }
  const demoKey = process.env.WA_CLOUD_DEMO_KEY;
  if (demoKey && safeEqual(req.headers.get("x-demo-key") ?? "", demoKey)) return { kind: "demo" };
  return null;
}

export async function POST(req: Request) {
  if (!process.env.META_APP_ID || !process.env.META_APP_SECRET) return json({ error: "not_configured" }, 503);
  const caller = who(req);
  if (!caller) return json({ error: "unauthorized" }, 401);

  let b: Record<string, unknown>;
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "bad_json" }, 400);
  }
  const str = (k: string) => (typeof b[k] === "string" ? (b[k] as string).trim() : "");
  const owner = caller.kind === "user" ? caller.userId : str("bubble_user_id") || null;
  if (owner && !/^[\w-]{5,64}$/.test(owner)) return json({ error: "bad_bubble_user_id" }, 400);

  try {
    switch (b.action) {
      case "connect": {
        if (caller.kind === "user" && !((await entitlementOf(caller.userId, { fresh: true }))?.entitled ?? caller.entitled)) return json({ error: "not_entitled" }, 403);
        const r = await connectBusiness({
          code: str("code"),
          wabaId: str("waba_id"),
          phoneNumberId: str("phone_number_id") || undefined,
          coexistence: b.coexistence === true,
          bubbleUserId: owner,
          ...(caller.kind === "user" ? { companyName: caller.companyName, industry: caller.industry, ownerPhone: caller.phone } : {}),
        });
        console.log(`[wa-cloud/signup] connected ${r.phoneNumberId}: ${JSON.stringify(r.steps)}`);
        return json({ ok: true, ...r });
      }
      case "disconnect": {
        const pnid = str("phone_number_id");
        const c = await getConnection(pnid);
        if (!c || (caller.kind === "user" && c.bubble_user_id !== caller.userId)) return json({ error: "not_connected" }, 404);
        const r = await disconnectBusiness(pnid);
        console.log(`[wa-cloud/signup] disconnected ${pnid}: unsubscribe=${r.unsubscribed}`);
        return json({ ok: true, ...r });
      }
      case "assign_twilio": {
        // Tiktok gives each business its own Twilio number (bought in the Twilio console); only Amit, from the demo page.
        if (caller.kind !== "demo") return json({ error: "unauthorized" }, 401);
        const pnid = str("phone_number_id");
        const raw = str("twilio_number");
        const num = raw ? normalizePhone(raw) : "";
        if (num === null) return json({ error: "bad_twilio_number" }, 400);
        const biz = await getBusiness(pnid);
        if (!biz) return json({ error: "not_connected" }, 404);
        try {
          await saveSettings(pnid, { ...settingsOf(biz), twilio_number: num });
        } catch (e) {
          if (e instanceof Error && e.message === "twilio_number_taken") return json({ error: "twilio_number_taken" }, 400);
          throw e;
        }
        return json({ ok: true, twilio_number: num });
      }
      case "list": {
        const rows = await connectionsOf(caller.kind === "user" ? caller.userId : null);
        return json({ ok: true, connections: rows.map(publicConnection) });
      }
      default:
        return json({ error: "bad_action" }, 400);
    }
  } catch (e) {
    if (e instanceof SignupError) return json({ error: e.message }, 400);
    console.error("[wa-cloud/signup]", e instanceof Error ? e.message : e);
    return json({ error: "server_error" }, 500);
  }
}
