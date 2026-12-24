import OpenAI from "openai";

/**
 * What a caller hears on a missed call, as a real recording instead of Twilio's robotic <Say>:
 * the owner's line is turned into an MP3 once (ElevenLabs, or OpenAI text-to-speech) — or the owner uploads / records
 * their own — and stored in Supabase Storage (public bucket "wa-audio",
 * tiktok-hq/docs/snippets/wa_cloud_receptionist.sql). Each call then just plays the file.
 */

export const BUCKET = "wa-audio";
export const MAX_UPLOAD_BYTES = 1_000_000;

/** OpenAI voices offered in the panel (gpt-4o-mini-tts). "upload" = the owner's own recording. */
export const OPENAI_VOICES = [
  { key: "marin", label: "מרין (אישה)" },
  { key: "cedar", label: "סידר (גבר)" },
  { key: "coral", label: "קורל (אישה)" },
  { key: "ash", label: "אש (גבר)" },
  { key: "sage", label: "סייג' (אישה)" },
  { key: "verse", label: "ורס (גבר)" },
] as const;
type OpenAIVoice = (typeof OPENAI_VOICES)[number]["key"];
/** An OpenAI voice name, or "el:<voice_id>" for an ElevenLabs voice of Tiktok's ElevenLabs account. */
export type VoiceKey = OpenAIVoice | `el:${string}`;
const isOpenAIVoice = (v: unknown): v is OpenAIVoice => OPENAI_VOICES.some((x) => x.key === v);
export const isVoice = (v: unknown): v is VoiceKey => isOpenAIVoice(v) || (typeof v === "string" && /^el:[A-Za-z0-9]{10,40}$/.test(v));

export interface VoiceOption { key: string; label: string }

let elevenCache: { at: number; voices: VoiceOption[] } | null = null;

/**
 * The HEBREW voices in Tiktok's ElevenLabs account, for the panel's list. A Hebrew voice from ElevenLabs'
 * Voice Library shows up here once it is added to My Voices; the English default voices are left out.
 * Empty when ELEVENLABS_API_KEY is missing or the call fails. Cached for 5 minutes.
 */
export async function elevenVoices(): Promise<VoiceOption[]> {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) return [];
  if (elevenCache && Date.now() - elevenCache.at < 5 * 60_000) return elevenCache.voices;
  try {
    const res = await fetch("https://api.elevenlabs.io/v2/voices?page_size=100", { headers: { "xi-api-key": key }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = (await res.json()) as {
      voices?: { voice_id: string; name: string; labels?: Record<string, string>; verified_languages?: { language?: string }[] }[];
    };
    const hebrew = (v: NonNullable<typeof j.voices>[number]) =>
      v.labels?.language === "he" || (v.verified_languages ?? []).some((l) => l.language === "he") || /hebrew|israeli/i.test(v.name);
    const voices = (j.voices ?? [])
      .filter((v) => /^[A-Za-z0-9]{10,40}$/.test(v.voice_id) && hebrew(v))
      .map((v) => {
        const g = v.labels?.gender === "female" ? "אישה" : v.labels?.gender === "male" ? "גבר" : "";
        return { key: `el:${v.voice_id}`, label: `${v.name.split(" - ")[0].slice(0, 30)}${g ? ` (${g})` : ""}` };
      });
    elevenCache = { at: Date.now(), voices };
    return voices;
  } catch (e) {
    console.error("elevenlabs voices:", e instanceof Error ? e.message : e);
    return [];
  }
}

/** The voices for the panel: the Hebrew ElevenLabs ones; OpenAI's only while there are none (no key, or the call failed). */
export async function allVoices(): Promise<VoiceOption[]> {
  const eleven = await elevenVoices();
  return eleven.length ? eleven : OPENAI_VOICES.map((v) => ({ key: v.key, label: v.label }));
}

const INSTRUCTIONS =
  "דבר/י בעברית ישראלית טבעית, במבטא ישראלי, בטון חם, אדיב ורגוע, כמו מזכירה של עסק קטן. קצב רגיל, לא מהיר.";

/** The line as an MP3 in the chosen voice. */
export async function speak(text: string, voice: VoiceKey, openai?: OpenAI): Promise<Buffer> {
  if (voice.startsWith("el:")) return speakEleven(text, voice.slice(3));
  const client = openai ?? new OpenAI({ timeout: 25000, maxRetries: 1 });
  const res = await client.audio.speech.create({ model: "gpt-4o-mini-tts", voice: voice as OpenAIVoice, input: text, instructions: INSTRUCTIONS, response_format: "mp3" });
  return Buffer.from(await res.arrayBuffer());
}

/** ElevenLabs text-to-speech. Model from ELEVENLABS_MODEL (default eleven_v3, which speaks Hebrew). */
async function speakEleven(text: string, voiceId: string): Promise<Buffer> {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error("elevenlabs_not_configured");
  const model = process.env.ELEVENLABS_MODEL || "eleven_v3";
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3_44100_64`, {
    method: "POST",
    headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: "audio/mpeg" },
    body: JSON.stringify({ text, model_id: model }),
    signal: AbortSignal.timeout(25000),
  });
  if (!res.ok) {
    // ElevenLabs' error message only, never the key
    const detail = (await res.text()).slice(0, 200);
    throw new Error(`elevenlabs HTTP ${res.status}: ${detail}`);
  }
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
