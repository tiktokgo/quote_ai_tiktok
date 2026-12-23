import { createHmac } from "crypto";
import { safeEqual } from "@/lib/auth";
import { after } from "next/server";
import { saveMessage } from "@/lib/wa-cloud/store";
import { handleIncoming, type Incoming } from "@/lib/wa-cloud/receptionist/run";

/**
 * Webhook of the "תיקתוק" Meta app (WhatsApp Cloud API). Set in Meta → WhatsApp → Configuration:
 *   Callback URL  https://<host>/api/wa-cloud/webhook
 *   Verify token  = WA_CLOUD_VERIFY_TOKEN
 * GET  = Meta's one-time check of the address.
 * POST = incoming messages and delivery statuses, signed with the app secret (X-Hub-Signature-256).
 * Every message is recorded; incoming customer messages are then answered by the receptionist
 * (lib/wa-cloud/receptionist) after the 200 has gone back to Meta.
 */

export const dynamic = "force-dynamic";
// The receptionist runs after the response (debounce + one OpenAI call + one send).
export const maxDuration = 60;

export async function GET(req: Request) {
  const verify = process.env.WA_CLOUD_VERIFY_TOKEN;
  if (!verify) return new Response("not_configured", { status: 503 });
  const p = new URL(req.url).searchParams;
  const token = p.get("hub.verify_token") ?? "";
  const challenge = p.get("hub.challenge") ?? "";
  if (p.get("hub.mode") === "subscribe" && safeEqual(token, verify) && /^[\w-]{1,200}$/.test(challenge)) {
    return new Response(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return new Response("forbidden", { status: 403 });
}

interface WebhookBody {
  object?: string;
  entry?: {
    changes?: {
      field?: string;
      value?: {
        metadata?: { phone_number_id?: string };
        messages?: { from?: string; id?: string; type?: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } } }[];
        statuses?: { id?: string; status?: string; recipient_id?: string }[];
      };
    }[];
  }[];
}

function validSignature(raw: string, header: string | null, secret: string): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = "sha256=" + createHmac("sha256", secret).update(raw, "utf8").digest("hex");
  return safeEqual(header, expected);
}

export async function POST(req: Request) {
  const secret = process.env.META_APP_SECRET;
  if (!secret) return new Response("not_configured", { status: 503 });

  const raw = await req.text();
  if (raw.length > 512 * 1024) return new Response("too_large", { status: 413 });
  if (!validSignature(raw, req.headers.get("x-hub-signature-256"), secret)) {
    return new Response("bad_signature", { status: 401 });
  }

  let body: WebhookBody;
  try {
    body = JSON.parse(raw) as WebhookBody;
  } catch {
    return new Response("bad_json", { status: 400 });
  }
  if (body.object !== "whatsapp_business_account") return new Response("ok", { status: 200 });

  const writes: Promise<void>[] = [];
  const incoming: Incoming[] = [];
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      if (change.field !== "messages" || !change.value) continue;
      const phoneNumberId = change.value.metadata?.phone_number_id ?? "";
      if (!phoneNumberId) continue;

      for (const m of change.value.messages ?? []) {
        if (!m.from) continue;
        const text = m.text?.body ?? m.button?.text ?? m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title;
        writes.push(saveMessage({ phone_number_id: phoneNumberId, customer: m.from, direction: "in", kind: m.type, body: text, wa_message_id: m.id }));
        if (m.id) incoming.push({ phoneNumberId, customer: m.from, messageId: m.id, kind: m.type ?? "" });
      }
      for (const s of change.value.statuses ?? []) {
        if (!s.recipient_id) continue;
        writes.push(saveMessage({ phone_number_id: phoneNumberId, customer: s.recipient_id, direction: "status", status: s.status, wa_message_id: s.id }));
      }
    }
  }
  await Promise.all(writes);
  for (const msg of incoming) {
    after(() => handleIncoming(msg).then(
      (r) => console.log(`[wa-cloud/receptionist] ${msg.messageId}: ${r}`),
      (e) => console.error(`[wa-cloud/receptionist] ${msg.messageId} failed:`, e instanceof Error ? e.message : e),
    ));
  }
  // Meta retries anything that is not 200, so the answer is 200 even when a write failed (it is logged).
  return new Response("ok", { status: 200 });
}
