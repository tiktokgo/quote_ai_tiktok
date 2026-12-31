import { safeEqual } from "@/lib/auth";
import { paymentFrom, readGrowBody, tellBubble } from "@/lib/wa-cloud/grow-payment";

/**
 * "קישור לעדכון מערכות מידע (שרת)" of the Grow page "מזכירת AI בתיקתוק":
 *   https://<host>/api/grow/receptionist?key=<GROW_RECEPTIONIST_KEY>
 * Grow cannot sign or send a header, so the secret is in the address. No personal details in the logs.
 */
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function POST(req: Request) {
  const secret = process.env.GROW_RECEPTIONIST_KEY;
  if (!secret) return new Response("not_configured", { status: 503 });
  if (!safeEqual(new URL(req.url).searchParams.get("key") ?? "", secret)) return new Response("forbidden", { status: 403 });
  if (Number(req.headers.get("content-length") ?? 0) > 64 * 1024) return new Response("too_large", { status: 413 });

  let payment;
  try {
    payment = paymentFrom(await readGrowBody(req));
  } catch {
    return new Response("bad_body", { status: 400 });
  }
  if (!payment) {
    console.log("[grow/receptionist] not a completed payment, ignored");
    return new Response("ok");
  }
  try {
    const found = await tellBubble(payment);
    console.log(`[grow/receptionist] payment ${payment.reference}: ${found ? "receptionist on" : "no user with this email"}`);
    return new Response("ok");
  } catch (e) {
    console.error(`[grow/receptionist] payment ${payment.reference} NOT recorded:`, e instanceof Error ? e.message : e);
    return new Response("failed", { status: 502 });
  }
}
