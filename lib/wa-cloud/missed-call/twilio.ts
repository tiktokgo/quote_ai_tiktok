import { createHmac } from "node:crypto";
import { safeEqual } from "@/lib/auth";

/**
 * Twilio voice webhook helpers. Twilio signs each request: base64(HMAC-SHA1(auth token, URL + every POST
 * parameter as key+value, keys sorted)) in X-Twilio-Signature.
 * https://www.twilio.com/docs/usage/webhooks/webhooks-security
 */

export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params).sort().reduce((acc, k) => acc + k + params[k], url);
  return createHmac("sha1", authToken).update(data, "utf8").digest("base64");
}

export function validTwilioSignature(authToken: string, url: string, params: Record<string, string>, signature: string): boolean {
  return !!signature && safeEqual(twilioSignature(authToken, url, params), signature);
}

const escapeXml = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);

/**
 * What the caller hears: the business's short line in Hebrew, then the call ends.
 * The voice can be changed with TWILIO_SAY_VOICE (not verified yet that Twilio's Hebrew voice sounds right).
 */
export function twimlSayAndHangup(say: string): string {
  const voice = process.env.TWILIO_SAY_VOICE || "Google.he-IL-Standard-A";
  const body = say.trim()
    ? `<Say language="he-IL" voice="${escapeXml(voice)}">${escapeXml(say.trim())}</Say>`
    : `<Pause length="1"/>`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${body}<Hangup/></Response>`;
}

export const twimlHangup = () => `<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`;
