import OpenAI from "openai";

/**
 * What a caller hears on a missed call, as a real recording instead of Twilio's robotic <Say>:
 * the owner's line is turned into an MP3 once (OpenAI text-to-speech) — or the owner uploads / records
 * their own — and stored in Supabase Storage (public bucket "wa-audio",
 * tiktok-hq/docs/snippets/wa_cloud_receptionist.sql). Each call then just plays the file.
 */

export const BUCKET = "wa-audio";
export const MAX_UPLOAD_BYTES = 1_000_000;

/** OpenAI voices offered in the panel (gpt-4o-mini-tts). "upload" = the owner's own recording. */
export const VOICES = [
  { key: "marin", label: "מרין (אישה)" },
  { key: "cedar", label: "סידר (גבר)" },
  { key: "coral", label: "קורל (אישה)" },
  { key: "ash", label: "אש (גבר)" },
  { key: "sage", label: "סייג' (אישה)" },
  { key: "verse", label: "ורס (גבר)" },
] as const;
export type VoiceKey = (typeof VOICES)[number]["key"];
export const isVoice = (v: unknown): v is VoiceKey => VOICES.some((x) => x.key === v);

const INSTRUCTIONS =
  "דבר/י בעברית ישראלית טבעית, במבטא ישראלי, בטון חם, אדיב ורגוע, כמו מזכירה של עסק קטן. קצב רגיל, לא מהיר.";

/** The line as an MP3 in the chosen voice. */
export async function speak(text: string, voice: VoiceKey, openai = new OpenAI({ timeout: 25000, maxRetries: 1 })): Promise<Buffer> {
  const res = await openai.audio.speech.create({ model: "gpt-4o-mini-tts", voice, input: text, instructions: INSTRUCTIONS, response_format: "mp3" });
  return Buffer.from(await res.arrayBuffer());
}

function storageBase(): { url: string; key: string } {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Supabase not configured");
  return { url: url.replace(/\/$/, ""), key };
}

/** Public URL prefix of the bucket — the only place a played file may come from. */
export function publicPrefix(): string {
  return `${storageBase().url}/storage/v1/object/public/${BUCKET}/`;
}

/** Upload one file under a new name (Twilio caches by URL, so every version gets its own) and return its public URL. */
export async function storeAudio(phoneNumberId: string, bytes: Buffer, kind: "mp3" | "wav"): Promise<string> {
  const { url, key } = storageBase();
  const path = `${phoneNumberId.replace(/\W/g, "")}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${kind}`;
  const res = await fetch(`${url}/storage/v1/object/${BUCKET}/${path}`, {
    method: "POST",
    headers: {
      apikey: key,
      ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}),
      "Content-Type": kind === "mp3" ? "audio/mpeg" : "audio/wav",
      "x-upsert": "true",
    },
    body: new Uint8Array(bytes),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`storage upload HTTP ${res.status}`);
  return `${url}/storage/v1/object/public/${BUCKET}/${path}`;
}

/** An uploaded file is a WAV (the panel converts any recording to WAV) or an MP3 — checked by its first bytes. */
export function audioKind(bytes: Buffer): "mp3" | "wav" | null {
  if (bytes.length > 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE") return "wav";
  if (bytes.length > 3 && (bytes.toString("ascii", 0, 3) === "ID3" || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))) return "mp3";
  return null;
}
