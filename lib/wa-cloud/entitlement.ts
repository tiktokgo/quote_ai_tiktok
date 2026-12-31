import { toBubbleTest } from "@/lib/v2/quote";

/**
 * Whether a Tiktok user may use the AI receptionist right now, read live from their Bubble User
 * (Data API, admin key), so the bot stops the moment a trial ends, without the owner opening the portal.
 *
 *   ai_receptionist_status (text): "active" → entitled · "trial" → entitled while ai_receptionist_until is ahead
 *                                   anything else / empty → not entitled
 *   ai_receptionist_until  (date): end of the trial (Bubble sets it when the owner starts the 14 days)
 *
 * Cached per user for a few minutes (Bubble charges per call; a reply a few minutes after the trial ended is fine).
 * When Bubble cannot be read the answer is null: callers keep what they had (the bot keeps answering,
 * the portal falls back to the token's claim). Never stop a paying business because Bubble was slow.
 */

export interface Entitlement {
  entitled: boolean;
  /** ended = the trial is over · cancelled = had it, any other status now · none = never started */
  plan: "active" | "trial" | "ended" | "cancelled" | "none";
  /** ISO end of the trial, when there is one. */
  until: string | null;
}

const TTL_MS = 10 * 60 * 1000;
const cache = new Map<string, { at: number; value: Entitlement }>();

const isTest = () => /test/i.test(process.env.WA_BUBBLE_ENV ?? "");

/** Pure rule, tested on its own. */
export function entitlementFrom(status: unknown, until: unknown, now = Date.now()): Entitlement {
  const s = typeof status === "string" ? status.trim().toLowerCase() : "";
  const t = typeof until === "string" || typeof until === "number" ? new Date(until).getTime() : NaN;
  const untilIso = Number.isFinite(t) ? new Date(t).toISOString() : null;
  if (s === "active") return { entitled: true, plan: "active", until: untilIso };
  if (s === "trial") {
    const open = Number.isFinite(t) && t > now;
    return { entitled: open, plan: open ? "trial" : "ended", until: untilIso };
  }
  return { entitled: false, plan: s && s !== "none" ? "cancelled" : "none", until: untilIso };
}

function userUrl(userId: string): string | null {
  // BUBBLE_WEBHOOK_URL = https://<host>/api/1.1/wf/update_quote (same base as lib/mcp-read.ts)
  const m = process.env.BUBBLE_WEBHOOK_URL?.match(/^(https?:\/\/[^/]+)(?:\/version-test)?\/api\/1\.1\/wf\//);
  if (!m) return null;
  const url = `${m[1]}/api/1.1/obj/user/${encodeURIComponent(userId)}`;
  return isTest() ? toBubbleTest(url) : url;
}

export async function entitlementOf(userId: string, opts: { fresh?: boolean } = {}): Promise<Entitlement | null> {
  if (!/^[\w-]{5,64}$/.test(userId)) return null;
  const hit = cache.get(userId);
  if (!opts.fresh && hit && Date.now() - hit.at < TTL_MS) return hit.value;

  const key = process.env.BUBBLE_API_KEY;
  const url = userUrl(userId);
  if (!key || !url) return null;
  try {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(8000) });
    let value: Entitlement;
    if (res.status === 404) value = { entitled: false, plan: "none", until: null };
    else if (res.ok) {
      const u = ((await res.json()) as { response?: Record<string, unknown> })?.response ?? {};
      value = entitlementFrom(u.ai_receptionist_status, u.ai_receptionist_until);
    } else {
      console.error(`[wa-cloud/entitlement] user HTTP ${res.status}`);
      return hit?.value ?? null;
    }
    cache.set(userId, { at: Date.now(), value });
    return value;
  } catch (e) {
    console.error("[wa-cloud/entitlement]", e instanceof Error ? e.message : e);
    return hit?.value ?? null;
  }
}
