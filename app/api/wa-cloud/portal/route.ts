import { runAction } from "@/lib/wa-cloud/actions";
import { configFor, connectionsOf, publicConnection } from "@/lib/wa-cloud/connections";
import { normalizePhone } from "@/lib/wa-cloud/graph";
import { callerFromRequest, recentConversations, setupStatus } from "@/lib/wa-cloud/portal";
import { getBusiness, resumeConversation } from "@/lib/wa-cloud/receptionist/db";
import { loadCatalog } from "@/lib/wa-cloud/receptionist/pricing";
import { recentMessages } from "@/lib/wa-cloud/store";
import { overviewOf } from "@/lib/wa-cloud/overview";
import { rememberOwnerContact } from "@/lib/wa-cloud/owner-alert";
import { recentCalls } from "@/lib/wa-cloud/missed-call/handle";
import { entitlementOf } from "@/lib/wa-cloud/entitlement";

/**
 * Back end of the in-app portal (/receptionist, in a Bubble iframe). Authorization: Bearer <Bubble JWT>.
 * Everything is scoped to the caller's own connected number (wa_cloud_connections.bubble_user_id).
 * POST { action: "state" } → who, entitled, the connection (no token), the business row.
 *      { action: "overview" } → this week's numbers and what waits for the owner (lib/wa-cloud/overview.ts)
 *      { action: "catalog" } → how many priced items the business has, with a few examples (setup step 2)
 *      { action: "setup_status" } → whether the receptionist already answered someone (setup step 5)
 *      { action: "conversations" } | { action: "messages", customer } | { action: "calls" } (missed calls)
 *      { action: <one of SHARED> … } → the same handlers as the demo page (lib/wa-cloud/actions.ts), mode "portal".
 * Connecting / disconnecting the number goes through /api/wa-cloud/signup with the same token.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const json = (data: unknown, status = 200) => Response.json(data, { status });

const SHARED = new Set([
  "receptionist", "save_business", "missed_call", "save_missed_call", "tts_preview", "upload_audio",
  "create_missed_template", "simulate_missed_call", "list_templates",
]);
/** Actions that turn something on / cost money: entitled businesses only. */
const NEEDS_ENTITLEMENT = new Set(["save_business", "save_missed_call", "tts_preview", "upload_audio", "create_missed_template", "simulate_missed_call"]);

export async function POST(req: Request) {
  const caller = callerFromRequest(req);
  if ("error" in caller) return json({ error: "unauthorized", detail: caller.error }, 401);

  let b: Record<string, unknown>;
  try {
    b = (await req.json()) as Record<string, unknown>;
  } catch {
    return json({ error: "bad_json" }, 400);
  }

  try {
    // Live from the Bubble User (trial / active); the token's claim only when Bubble cannot be read.
    const live = await entitlementOf(caller.userId, { fresh: b.action === "state" });
    const entitled = live ? live.entitled : caller.entitled;
    const conn = (await connectionsOf(caller.userId))[0] ?? null;
    if (b.action === "state") {
      const business = conn ? await getBusiness(conn.phone_number_id) : null;
      // Where the receptionist's alerts to the owner go (lib/wa-cloud/owner-alert.ts). A failure must not block the portal.
      if (conn && business && caller.manychatId) await rememberOwnerContact(conn.phone_number_id, caller.manychatId, business.owner_manychat_id).catch(() => {});
      return json({
        ok: true,
        caller: { companyName: caller.companyName, industry: caller.industry, phone: caller.phone, entitled },
        plan: live ? { plan: live.plan, until: live.until } : null,
        connection: conn ? publicConnection(conn) : null,
        business,
        // null = unknown: the portal then shows no setup steps.
        setup: conn ? await setupStatus(conn.phone_number_id).catch(() => null) : { answered: false, call: false },
        // Whether the receptionist can reach the owner on Tiktok's WhatsApp (handoff / draft alerts).
        alerts: !!(caller.manychatId || business?.owner_manychat_id),
      });
    }
    if (!conn) return json({ error: "not_connected" }, 400);
    const cfg = await configFor(conn.phone_number_id);
    if (!cfg) return json({ error: "not_connected" }, 400);

    if (b.action === "overview") {
      return json({ ok: true, ...(await overviewOf(conn.phone_number_id)) });
    }
    if (b.action === "setup_status") {
      return json({ ok: true, ...(await setupStatus(conn.phone_number_id)) });
    }
    if (b.action === "catalog") {
      const { items } = await loadCatalog(caller.userId);
      return json({ ok: true, count: items.length, sample: items.slice(0, 3).map((i) => ({ name: i.name, price: i.price })) });
    }
    if (b.action === "calls") {
      return json({ ok: true, calls: await recentCalls(conn.phone_number_id, 30) });
    }
    if (b.action === "conversations") {
      return json({ ok: true, conversations: await recentConversations(conn.phone_number_id) });
    }
    if (b.action === "messages") {
      const customer = normalizePhone(typeof b.customer === "string" ? b.customer : "");
      if (!customer) return json({ error: "bad_phone" }, 400);
      return json({ ok: true, messages: await recentMessages(conn.phone_number_id, customer, 60) });
    }
    if (b.action === "resume") {
      const customer = normalizePhone(typeof b.customer === "string" ? b.customer : "");
      if (!customer) return json({ error: "bad_phone" }, 400);
      return json({ ok: await resumeConversation(conn.phone_number_id, customer) });
    }
    if (typeof b.action !== "string" || !SHARED.has(b.action)) return json({ error: "bad_action" }, 400);
    if (NEEDS_ENTITLEMENT.has(b.action) && !entitled) return json({ error: "not_entitled" }, 403);
    return runAction(b, { cfg, mode: "portal", userId: caller.userId });
  } catch (e) {
    console.error("[wa-cloud/portal]", e instanceof Error ? e.message : e);
    return json({ error: "server" }, 500);
  }
}
