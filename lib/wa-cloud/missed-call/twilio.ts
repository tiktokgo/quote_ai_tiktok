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
 * What the caller hears, then the call ends: the business's recording when there is one (natural voice),
 * else the line in Twilio's own Hebrew voice (robotic; TWILIO_SAY_VOICE changes it), else a short silence.
 */
export function twimlSayAndHangup(say: string, audioUrl: string | null = null): string {
  const voice = process.env.TWILIO_SAY_VOICE || "Google.he-IL-Standard-A";
  const body = audioUrl
    ? `<Play>${escapeXml(audioUrl)}</Play>`
    : say.trim()
      ? `<Say language="he-IL" voice="${escapeXml(voice)}">${escapeXml(say.trim())}</Say>`
      : `<Pause length="1"/>`;
  return `<?xml version="1.0" encoding="UTF-8"?><Response>${body}<Hangup/></Response>`;
}

export const twimlHangup = () => `<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`;
