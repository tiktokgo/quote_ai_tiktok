import { normalizePhone } from "@/lib/wa-cloud/graph";
import { isVoice, type VoiceKey } from "./audio";

/**
 * "לא עניתם? וואטסאפ אוטומטי": the owner's mobile forwards unanswered calls to a Tiktok virtual number
 * (Twilio). We get the caller's number and send them a WhatsApp from the business's own number.
 * Settings live in wa_cloud_businesses.missed_call (jsonb), one object per business.
 */

export interface MissedCallSettings {
  enabled: boolean;
  /** Name of the approved template in the business's WhatsApp account. Its body uses {{1}} = company name. */
  template_name: string;
  /** The template's body as submitted (with {{1}}), so the bot sees what the customer got. */
  template_text: string;
  language: string;
  /** "always", or only outside the working hours below. */
  when: "always" | "off_hours";
  /** Working days 0=Sunday … 6=Saturday, and hours "HH:MM" (Israel time). */
  days: number[];
  from: string;
  to: string;
  /** Not again to the same number within this many days (0 = every missed call). */
  cooldown_days: number;
  /** Numbers that never get the message (family, suppliers). Digits, E.164 without +. */
  exclude: string[];
  /** Israeli mobiles only (landlines have no WhatsApp). */
  mobile_only: boolean;
  /** What the caller hears before the call ends. Empty = a short silence, then hang up. */
  say: string;
  /** Who says it: an OpenAI voice, or "upload" = the owner's own recording. */
  voice: VoiceKey | "upload";
  /** The recording played on calls (Supabase Storage, bucket wa-audio). Set by the server only. */
  audio_url: string;
  /** The line audio_url was made from; when `say` changes, the recording is made again. */
  audio_text: string;
  /** The last ▶️ take (stored), and the voice + line it was made from — reused by the next save. */
  preview_url: string;
  preview_key: string;
  /** Voice takes made today (Israel date), against TTS_DAILY_LIMIT. Set by the server only. */
  tts_day: string;
  tts_count: number;
  /** The Twilio number the owner forwards to (digits). */
  twilio_number: string;
  /** The owner's own mobile (digits): never messaged, and matched against Twilio's ForwardedFrom. */
  owner_phone: string;
}

/** The line the caller hears: ~15 seconds of speech at most. */
export const SAY_MAX = 200;
/** Voice takes (▶️ or a save with a new line/voice) per business per day: each one costs ElevenLabs credits. */
export const TTS_DAILY_LIMIT = 20;

export const DEFAULT_TEMPLATE_TEXT =
  "היי, ראינו שהתקשרת ל{{1}} ולא הספקנו לענות. אפשר לכתוב כאן במה נוכל לעזור, ונחזור אליך בהקדם.";

export const DEFAULT_SETTINGS: MissedCallSettings = {
  enabled: false,
  template_name: "",
  template_text: DEFAULT_TEMPLATE_TEXT,
  language: "he",
  when: "always",
  days: [0, 1, 2, 3, 4],
  from: "08:00",
  to: "18:00",
  cooldown_days: 7,
  exclude: [],
  mobile_only: true,
  say: "שלום, לא הספקנו לענות. שלחנו לך הודעה בוואטסאפ. תודה.",
  voice: "marin",
  audio_url: "",
  audio_text: "",
  preview_url: "",
  preview_key: "",
  tts_day: "",
  tts_count: 0,
  twilio_number: "",
  owner_phone: "",
};

/** Only files of our own bucket may be played. */
const AUDIO_URL = /^https:\/\/[^/]+\/storage\/v1\/object\/public\/wa-audio\/[\w/.-]+$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Turn whatever came from the panel (or the DB) into valid settings; throws with a short code on bad input. */
export function sanitizeSettings(raw: unknown): MissedCallSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const str = (k: string, max: number) => (typeof r[k] === "string" ? (r[k] as string).trim().slice(0, max) : "");
  const phone = (k: string) => {
    const v = str(k, 30);
    if (!v) return "";
    const n = normalizePhone(v);
    if (!n) throw new Error(`bad_${k}`);
    return n;
  };

  const template_name = str("template_name", 512);
  if (template_name && !/^[a-z0-9_]+$/.test(template_name)) throw new Error("bad_template_name");
  const language = str("language", 5) || "he";
  if (!/^[a-z]{2}(_[A-Z]{2})?$/.test(language)) throw new Error("bad_language");
  const from = str("from", 5) || DEFAULT_SETTINGS.from;
  const to = str("to", 5) || DEFAULT_SETTINGS.to;
  if (!HHMM.test(from) || !HHMM.test(to)) throw new Error("bad_hours");
  const days = Array.isArray(r.days) ? [...new Set(r.days.filter((d): d is number => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : DEFAULT_SETTINGS.days;
  const cooldown = Number(r.cooldown_days);
  const exclude = (Array.isArray(r.exclude) ? r.exclude : typeof r.exclude === "string" ? r.exclude.split(/[\n,]/) : [])
    .map((x) => (typeof x === "string" ? normalizePhone(x) : null))
    .filter((x): x is string => !!x)
    .slice(0, 200);

  return {
    enabled: r.enabled === true,
    template_name,
    template_text: str("template_text", 1024) || DEFAULT_TEMPLATE_TEXT,
    language,
    when: r.when === "off_hours" ? "off_hours" : "always",
    days,
    from,
    to,
    cooldown_days: Number.isFinite(cooldown) ? Math.min(Math.max(Math.round(cooldown), 0), 30 /* the call log is kept 30 days (store.ts) */) : DEFAULT_SETTINGS.cooldown_days,
    exclude: [...new Set(exclude)],
    mobile_only: r.mobile_only !== false,
    say: typeof r.say === "string" ? str("say", SAY_MAX) : DEFAULT_SETTINGS.say,
    voice: r.voice === "upload" || isVoice(r.voice) ? r.voice : DEFAULT_SETTINGS.voice,
    audio_url: AUDIO_URL.test(str("audio_url", 500)) ? str("audio_url", 500) : "",
    audio_text: str("audio_text", 300),
    preview_url: AUDIO_URL.test(str("preview_url", 500)) ? str("preview_url", 500) : "",
    preview_key: str("preview_key", 400),
    tts_day: /^\d{4}-\d{2}-\d{2}$/.test(str("tts_day", 10)) ? str("tts_day", 10) : "",
    tts_count: Number.isInteger(r.tts_count) && (r.tts_count as number) >= 0 ? (r.tts_count as number) : 0,
    twilio_number: phone("twilio_number"),
    owner_phone: phone("owner_phone"),
  };
}

/** A template body we can submit: only {{1}}, not at the very start or end (Meta refuses those). */
export function validTemplateText(text: string): boolean {
  if (!text || text.length > 1024) return false;
  const vars = text.match(/\{\{[^}]*\}\}/g) ?? [];
  if (vars.some((v) => v !== "{{1}}")) return false;
  const t = text.trim();
  return !t.startsWith("{{") && !t.endsWith("}}");
}

/** Day of week (0=Sunday) and minutes since midnight, in Israel time. */
export function israelClock(now: Date): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { day, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

/** Today's date in Israel, YYYY-MM-DD. */
export function israelDate(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Takes made today, and whether one more is allowed. */
export function ttsUsage(s: Pick<MissedCallSettings, "tts_day" | "tts_count">, now: Date): { today: string; used: number; allowed: boolean } {
  const today = israelDate(now);
  const used = s.tts_day === today ? s.tts_count : 0;
  return { today, used, allowed: used < TTS_DAILY_LIMIT };
}

const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export function withinHours(s: Pick<MissedCallSettings, "days" | "from" | "to">, now: Date): boolean {
  const { day, minutes } = israelClock(now);
  if (!s.days.includes(day)) return false;
  const a = toMinutes(s.from);
  const b = toMinutes(s.to);
  // "22:00"–"06:00" crosses midnight
  return a <= b ? minutes >= a && minutes < b : minutes >= a || minutes < b;
}

export const isIsraeliMobile = (digits: string) => /^9725\d{8}$/.test(digits);

export type Decision = { send: true; via: "template" | "text" } | { send: false; reason: string };

/**
 * Whether to message this caller. `sentRecently`: a message already went to this caller within the
 * cooldown. `windowOpen`: the caller wrote to the business in the last 24 hours, so free text is allowed
 * (no template, no cost).
 */
export function decide(
  s: MissedCallSettings,
  caller: string | null,
  ctx: { now: Date; sentRecently: boolean; windowOpen: boolean },
): Decision {
  if (!s.enabled) return { send: false, reason: "disabled" };
  if (!caller) return { send: false, reason: "hidden_number" };
  if (caller === s.owner_phone) return { send: false, reason: "owner" };
  if (s.exclude.includes(caller)) return { send: false, reason: "excluded" };
  if (s.mobile_only && !isIsraeliMobile(caller)) return { send: false, reason: "not_mobile" };
  if (s.when === "off_hours" && withinHours(s, ctx.now)) return { send: false, reason: "working_hours" };
  if (ctx.sentRecently) return { send: false, reason: "cooldown" };
  if (ctx.windowOpen) return { send: true, via: "text" };
  if (!s.template_name) return { send: false, reason: "no_template" };
  return { send: true, via: "template" };
}

/** The recording to play, when it matches the current line (or is the owner's own); null = speak `say` with Twilio's voice. */
export function playableAudio(s: MissedCallSettings): string | null {
  if (!s.audio_url) return null;
  return s.voice === "upload" || s.audio_text === s.say ? s.audio_url : null;
}

/** The message as the customer sees it ({{1}} filled), for the conversation log the bot reads. */
export function renderTemplate(text: string, company: string): string {
  return text.replace(/\{\{1\}\}/g, company);
}
