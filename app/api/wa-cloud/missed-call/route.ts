import { after } from "next/server";
import { normalizePhone } from "@/lib/wa-cloud/graph";
import { claimCall, findBusinessForCall, handleMissedCall, mayRun, settingsOf, type MissedCall } from "@/lib/wa-cloud/missed-call/handle";
import { twimlHangup, twimlSayAndHangup, validTwilioSignature } from "@/lib/wa-cloud/missed-call/twilio";
import { playableAudio } from "@/lib/wa-cloud/missed-call/settings";

/**
 * Twilio voice webhook for "לא עניתם? וואטסאפ אוטומטי". Set in Twilio → Phone Numbers → the number →
 * "A call comes in" → Webhook (HTTP POST):  https://<host>/api/wa-cloud/missed-call
 * The business's mobile forwards unanswered calls here. We answer with a short line and hang up, and
 * after the response send the caller a WhatsApp from the business's number.
 *
 * Env: TWILIO_AUTH_TOKEN (signature check). TWILIO_VOICE_URL only if the public URL differs from what
 * the server sees (the signature covers the exact URL set in Twilio).
 */

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const xml = (body: string, status = 200) => new Response(body, { status, headers: { "Content-Type": "text/xml; charset=utf-8" } });

export async function POST(req: Request) {
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!token) return new Response("not_configured", { status: 503 });

  const form = await req.formData();
  const params: Record<string, string> = {};
  form.forEach((v, k) => { if (typeof v === "string") params[k] = v; });

  const url = process.env.TWILIO_VOICE_URL || req.url;
  if (!validTwilioSignature(token, url, params, req.headers.get("x-twilio-signature") ?? "")) {
    return new Response("forbidden", { status: 403 });
  }

  const call: MissedCall = {
    callSid: params.CallSid ?? "",
    from: params.From ?? "",
    to: params.To ?? "",
    forwardedFrom: params.ForwardedFrom ?? "",
  };
  if (!/^CA[0-9a-f]{32}$/i.test(call.callSid)) return xml(twimlHangup());

  let found: Awaited<ReturnType<typeof findBusinessForCall>> = null;
  try {
    found = await findBusinessForCall(call);
  } catch (e) {
    console.error("missed-call lookup:", e instanceof Error ? e.message : e);
  }

  // What the first test must answer: does the caller's number arrive, and does ForwardedFrom arrive?
  // (Whether each one is there, never the numbers themselves.)
  console.log(`missed-call ${call.callSid}: caller=${/\d{8,}/.test(call.from) ? "yes" : "hidden"} forwarded_from=${call.forwardedFrom ? "yes" : "no"} business=${found ? found.matchedBy : "none"}`);

  if (!found) {
    after(() => claimCall(call, null, normalizePhone(call.from)).catch((e) => console.error("missed-call log:", e instanceof Error ? e.message : e)));
    return xml(twimlHangup());
  }

  const { business } = found;
  after(() =>
    handleMissedCall(call, business)
      .then((outcome) => console.log(`missed-call ${call.callSid}: ${outcome}`))
      .catch((e) => console.error("missed-call:", e instanceof Error ? e.message : e)),
  );
  const s = settingsOf(business);
  // The greeting says a WhatsApp is on its way: after the trial ends nothing is sent, so hang up without it.
  return xml(s.enabled && (await mayRun(business)) ? twimlSayAndHangup(s.say, playableAudio(s)) : twimlHangup());
}
