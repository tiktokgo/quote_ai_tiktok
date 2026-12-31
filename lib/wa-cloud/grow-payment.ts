import { toBubbleTest } from "@/lib/v2/quote";

/**
 * A payment on the Grow page "מזכירת AI בתיקתוק" (the 49 ₪ add-on) switches the receptionist on in Tiktok.
 * Grow → /api/grow/receptionist (checks the secret in the address) → Bubble `receptionist_paid` (finds the user by
 * email, sets ai_receptionist_status = active). The regular subscription goes through Make and is not touched here.
 */

export interface GrowPayment {
  email: string;
  name: string;
  phone: string;
  sum: string;
  reference: string;
}

/** Grow posts a form (data[payerEmail]=…) or JSON ({ data: { payerEmail } }). Both become one flat reader. */
export async function readGrowBody(req: Request): Promise<(field: string) => string> {
  const type = req.headers.get("content-type") ?? "";
  if (/form/i.test(type)) {
    const form = await req.formData();
    return (f) => String(form.get(f === "status" ? "status" : `data[${f}]`) ?? "").trim();
  }
  const body = (await req.json()) as { status?: unknown; data?: Record<string, unknown> } | null;
  return (f) => String((f === "status" ? body?.status : body?.data?.[f]) ?? "").trim();
}

/** null = not a completed payment (Grow: status 1, statusCode 2 = "שולם"). */
export function paymentFrom(get: (field: string) => string): GrowPayment | null {
  if (get("status") !== "1" || get("statusCode") !== "2") return null;
  return {
    email: get("payerEmail").toLowerCase().slice(0, 200),
    name: get("fullName").slice(0, 200),
    phone: get("payerPhone").slice(0, 30),
    sum: get("sum").slice(0, 20),
    reference: (get("asmachta") || get("transactionId")).slice(0, 60),
  };
}

/** Bubble answers { found: yes/no }; when there is no such user, Bubble emails Tiktok so it is switched on by hand. */
export async function tellBubble(p: GrowPayment): Promise<boolean> {
  const base = process.env.BUBBLE_WEBHOOK_URL;
  const key = process.env.BUBBLE_API_KEY;
  if (!base || !key) throw new Error("Bubble not configured");
  const url = base.replace(/update_quote\/?$/, "receptionist_paid");
  const res = await fetch(/test/i.test(process.env.WA_BUBBLE_ENV ?? "") ? toBubbleTest(url) : url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify(p),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`receptionist_paid HTTP ${res.status}`);
  const j = (await res.json().catch(() => ({}))) as { response?: { found?: unknown } };
  return j.response?.found === true || j.response?.found === "yes";
}
