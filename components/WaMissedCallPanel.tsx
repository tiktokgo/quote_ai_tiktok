"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import s from "./WaCloudDemo.module.css";

/**
 * /wa-cloud test page: "לא עניתם? וואטסאפ אוטומטי". The owner's mobile forwards unanswered calls to a
 * Twilio number; the caller gets a WhatsApp from the business's number. Settings, the Meta template,
 * forwarding codes, a simulation without Twilio, and the latest calls.
 */

interface Settings {
  enabled: boolean;
  template_name: string;
  template_text: string;
  language: string;
  when: "always" | "off_hours";
  days: number[];
  from: string;
  to: string;
  cooldown_days: number;
  exclude: string[];
  mobile_only: boolean;
  say: string;
  voice: string;
  audio_url: string;
  audio_text: string;
  twilio_number: string;
  owner_phone: string;
}
interface CallRow { call_sid: string; caller: string | null; forwarded_from: string | null; outcome: string; at: string }
interface Template { name: string; status: string }

type Call = (body: Record<string, unknown>) => Promise<Record<string, unknown>>;

const local = (n: string) => (n.startsWith("972") ? `0${n.slice(3)}` : `+${n}`);
const DAYS = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];

const OUTCOMES: Record<string, string> = {
  "sent:template": "✓ נשלחה הודעה (תבנית)",
  "sent:text": "✓ נשלחה הודעה (הלקוח כתב לאחרונה, בלי תבנית)",
  "skip:disabled": "לא נשלח: כבוי",
  "skip:hidden_number": "לא נשלח: מספר חסוי",
  "skip:owner": "לא נשלח: המספר של בעל העסק",
  "skip:excluded": "לא נשלח: מספר חריג",
  "skip:not_mobile": "לא נשלח: לא נייד",
  "skip:working_hours": "לא נשלח: בשעות העבודה",
  "skip:cooldown": "לא נשלח: כבר נשלח לאחרונה למספר הזה",
  "skip:no_template": "לא נשלח: אין תבנית מאושרת",
  "skip:no_token": "לא נשלח: המספר לא מחובר",
  "skip:duplicate": "כפול (Twilio שלח שוב)",
  received: "התקבלה שיחה (לא נמצא עסק)",
};
const outcomeText = (o: string) => OUTCOMES[o] ?? (o.startsWith("failed:") ? `⚠ שגיאה: ${o.slice(7)}` : o);

const ERRORS: Record<string, string> = {
  save_business_first: "קודם לשמור את הגדרות המזכירה (שם העסק) למעלה",
  bad_template_text: "הנוסח יכול להכיל רק {{1}} (שם העסק), ולא בתחילת הנוסח או בסופו",
  bad_template_name: "שם התבנית: אותיות אנגליות קטנות, ספרות וקו תחתון",
  bad_twilio_number: "מספר Twilio לא תקין",
  bad_owner_phone: "מספר הנייד של בעל העסק לא תקין",
  bad_hours: "שעות בפורמט 08:00",
  twilio_number_taken: "מספר ה-Twilio כבר משויך לעסק אחר",
  bad_audio_size: "ההקלטה ארוכה מדי (עד 30 שניות)",
  bad_audio_type: "סוג קובץ לא נתמך",
  tts_limit: "הגעתם למכסה של 20 השמעות קול להיום. אפשר שוב מחר",
  no_owner_phone: "קודם למלא את הנייד של בעל העסק ולשמור",
  not_entitled: "הפיצ'ר לא פעיל בחשבון שלכם",
};

const MAX_SECONDS = 30;

/** Any recording the browser can decode (iPhone m4a, Chrome webm, mp3…) → mono 8 kHz 16-bit WAV, which Twilio plays. */
async function toWav(blob: Blob): Promise<Blob> {
  const ctx = new AudioContext();
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  await ctx.close();
  const rate = 8000;
  const seconds = Math.min(decoded.duration, MAX_SECONDS);
  const off = new OfflineAudioContext(1, Math.ceil(seconds * rate), rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const pcm = (await off.startRendering()).getChannelData(0);
  const buf = new ArrayBuffer(44 + pcm.length * 2);
  const v = new DataView(buf);
  const str = (o: number, t: string) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF"); v.setUint32(4, 36 + pcm.length * 2, true); str(8, "WAVE"); str(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, pcm.length * 2, true);
  pcm.forEach((x, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 0x7fff, true));
  return new Blob([buf], { type: "audio/wav" });
}

const toDataUrl = (b: Blob) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result)); r.onerror = () => rej(r.error); r.readAsDataURL(b); });

export default function WaMissedCallPanel({ call, to, ready, mode = "demo" }: { call: Call; to: string; ready: boolean; mode?: "demo" | "portal" }) {
  const portal = mode === "portal";
  const [form, setForm] = useState<Settings | null>(null);
  const [excludeText, setExcludeText] = useState("");
  const [calls, setCalls] = useState<CallRow[]>([]);
  const [templates, setTemplates] = useState<Template[]>([]);
  const [twilioReady, setTwilioReady] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [voices, setVoices] = useState<{ key: string; label: string }[]>([]);
  const [recording, setRecording] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);

  const refresh = useCallback(async (withForm: boolean) => {
    if (!ready) return;
    try {
      const d = await call({ action: "missed_call" });
      setCalls((d.calls as CallRow[]) ?? []);
      setTwilioReady(d.twilio_ready === true);
      setVoices((d.voices as { key: string; label: string }[]) ?? []);
      if (withForm) {
        const st = d.settings as Settings;
        // A voice that is no longer offered (e.g. OpenAI, once the Hebrew ElevenLabs voices are there) → the first one offered.
        const list = (d.voices as { key: string }[]) ?? [];
        if (st.voice !== "upload" && list.length && !list.some((x) => x.key === st.voice)) st.voice = list[0].key;
        setForm(st);
        setExcludeText(st.exclude.map(local).join("\n"));
        const t = await call({ action: "list_templates" });
        setTemplates((t.templates as Template[]) ?? []);
      }
    } catch { /* the connection card already shows the problem */ }
  }, [call, ready]);

  useEffect(() => {
    if (!ready) return;
    const first = setTimeout(() => refresh(true), 0);
    const t = setInterval(() => refresh(false), 5000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [ready, refresh]);

  async function act(fn: () => Promise<string>) {
    setBusy(true);
    setNote(null);
    try {
      setNote({ ok: true, text: await fn() });
      await refresh(false);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setNote({ ok: false, text: ERRORS[m] ?? m });
    } finally {
      setBusy(false);
    }
  }

  if (!form) return null;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const toggleDay = (d: number) => set("days", form.days.includes(d) ? form.days.filter((x) => x !== d) : [...form.days, d].sort());
  const tpl = templates.find((t) => t.name === form.template_name);
  const tplChip = !form.template_name ? null : !tpl ? s.chipPending : tpl.status === "APPROVED" ? s.chipApproved : tpl.status === "REJECTED" ? s.chipRejected : s.chipPending;
  // Local format: on Pelephone "**61*+972…#" registers but callers hear "wrong number"; "**61*04…#" works.
  const fwd = form.twilio_number ? (form.twilio_number.startsWith("972") ? "0" + form.twilio_number.slice(3) : `+${form.twilio_number}`) : portal ? "<המספר שנקצה לכם>" : "<מספר Twilio>";
  const save = () => call({ action: "save_missed_call", settings: { ...form, exclude: excludeText } });
  const playing = form.audio_url && (form.voice === "upload" || form.audio_text === form.say);
  const voiceLabel = form.voice === "upload" ? "ההקלטה שלך" : voices.find((x) => x.key === form.voice)?.label ?? form.voice;

  const uploadBlob = (blob: Blob) => act(async () => {
    const wav = await toWav(blob);
    const d = await call({ action: "upload_audio", data: await toDataUrl(wav) });
    const st = d.settings as Settings;
    setForm((f) => (f ? { ...f, voice: st.voice, audio_url: st.audio_url, audio_text: st.audio_text } : f));
    return "ההקלטה נשמרה. מעכשיו היא מה שהמתקשרים שומעים";
  });

  async function toggleRecord() {
    if (recording) { recorder.current?.stop(); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const r = new MediaRecorder(stream);
      const parts: Blob[] = [];
      r.ondataavailable = (e) => parts.push(e.data);
      r.onstop = () => { stream.getTracks().forEach((t) => t.stop()); setRecording(false); uploadBlob(new Blob(parts, { type: r.mimeType })); };
      recorder.current = r;
      r.start();
      setRecording(true);
      setTimeout(() => { if (r.state === "recording") r.stop(); }, MAX_SECONDS * 1000);
    } catch {
      setNote({ ok: false, text: "אין גישה למיקרופון. אפשר להעלות קובץ הקלטה במקום" });
    }
  }

  return (
    <section className={s.card}>
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}>לא עניתם? וואטסאפ אוטומטי <span className={s.en}>Missed call</span></h2>
        <span className={`${s.chip} ${form.enabled ? s.chipApproved : s.chipPending}`}>{form.enabled ? "פעיל" : "כבוי"}</span>
      </div>
      <p className={s.hint}>
        הנייד של בעל העסק מפנה שיחות שלא נענו למספר של תיקתוק. הלקוח שומע משפט קצר, והשיחה מתנתקת. אחר כך הוא מקבל וואטסאפ
        מהמספר של העסק. כשהוא עונה, המזכירה ממשיכה משם.
        {!portal && !twilioReady && " Twilio עוד לא מחובר (חסר TWILIO_AUTH_TOKEN), אבל אפשר כבר לבדוק את צד הוואטסאפ בכפתור הבדיקה."}
        {portal && !form.twilio_number && " מספר ההפניה שלכם עוד לא הוקצה. בינתיים אפשר להגדיר הכל ולבדוק את הוואטסאפ בכפתור הבדיקה."}
      </p>

      <label className={s.field} style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <input type="checkbox" checked={form.enabled} onChange={(e) => set("enabled", e.target.checked)} />
        <span className={s.label} style={{ margin: 0 }}>לשלוח וואטסאפ אחרי שיחה שלא נענתה</span>
      </label>

      <label className={s.field} style={{ marginTop: 12 }}>
        <span className={s.label}>נוסח ההודעה. {"{{1}}"} יוחלף בשם העסק</span>
        <textarea dir="auto" className={s.textarea} value={form.template_text} onChange={(e) => set("template_text", e.target.value)} />
      </label>
      {portal ? (
        <div className={s.row} style={{ marginTop: 8 }}>
          <span className={`${s.chip} ${tplChip}`}>{!form.template_name ? "אין נוסח מאושר" : !tpl ? "בבדיקה ב-Meta" : tpl.status === "APPROVED" ? "הנוסח אושר ב-Meta" : tpl.status === "REJECTED" ? "Meta דחתה את הנוסח" : "בבדיקה ב-Meta"}</span>
        </div>
      ) : (
      <div className={s.row} style={{ marginTop: 12 }}>
        <label className={s.field}>
          <span className={s.label}>שם התבנית ב-Meta</span>
          <input className={`${s.input} ${s.ltr}`} value={form.template_name} onChange={(e) => set("template_name", e.target.value.trim())} placeholder="missed_call_1" />
        </label>
        <div className={s.field} style={{ justifyContent: "flex-end" }}>
          {form.template_name && <span className={`${s.chip} ${tplChip}`}>{tpl ? tpl.status : "עוד לא נשלחה ל-Meta"}</span>}
        </div>
      </div>
      )}
      <div className={s.actions}>
        <button className={`${s.btn} ${s.btnSecondary}`} disabled={busy || (!portal && !form.template_name)}
          onClick={() => act(async () => {
            // portal: every new wording gets a new name (Meta does not let an approved template change).
            const name = portal ? `missed_call_${Date.now().toString(36)}` : form.template_name;
            const r = await call({ action: "create_missed_template", name, text: form.template_text });
            if (portal) set("template_name", name);
            await call({ action: "save_missed_call", settings: { ...form, template_name: name, exclude: excludeText } });
            const t = await call({ action: "list_templates" });
            setTemplates((t.templates as Template[]) ?? []);
            return portal ? "הנוסח נשלח לאישור Meta. בדרך כלל זה לוקח כמה דקות" : `נשלחה לאישור Meta (${String(r.status)}). שם חדש לכל שינוי בנוסח.`;
          })}>
          {portal ? "שליחת נוסח חדש לאישור" : "שליחת הנוסח לאישור Meta"}
        </button>
      </div>

      <div className={s.row} style={{ marginTop: 12 }}>
        <label className={s.field}>
          <span className={s.label}>מתי לשלוח</span>
          <select className={s.input} value={form.when} onChange={(e) => set("when", e.target.value as Settings["when"])}>
            <option value="always">תמיד</option>
            <option value="off_hours">רק מחוץ לשעות העבודה</option>
          </select>
        </label>
        <label className={s.field}>
          <span className={s.label}>לא לשלוח שוב לאותו מספר (ימים, 0 = תמיד)</span>
          <input type="number" min={0} max={365} className={s.input} value={form.cooldown_days} onChange={(e) => set("cooldown_days", Number(e.target.value))} />
        </label>
      </div>
      {form.when === "off_hours" && (
        <div className={s.row} style={{ marginTop: 12, alignItems: "flex-end" }}>
          <div className={s.field}>
            <span className={s.label}>ימי עבודה</span>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              {DAYS.map((d, i) => (
                <label key={d} style={{ display: "flex", gap: 3, alignItems: "center" }}>
                  <input type="checkbox" checked={form.days.includes(i)} onChange={() => toggleDay(i)} />{d}
                </label>
              ))}
            </div>
          </div>
          <label className={s.field}>
            <span className={s.label}>משעה</span>
            <input className={`${s.input} ${s.ltr}`} value={form.from} onChange={(e) => set("from", e.target.value)} placeholder="08:00" />
          </label>
          <label className={s.field}>
            <span className={s.label}>עד שעה</span>
            <input className={`${s.input} ${s.ltr}`} value={form.to} onChange={(e) => set("to", e.target.value)} placeholder="18:00" />
          </label>
        </div>
      )}
      <label className={s.field} style={{ marginTop: 12 }}>
        <span className={s.label}>מספרים שלא יקבלו הודעה (משפחה, ספקים), אחד בכל שורה</span>
        <textarea dir="ltr" className={s.textarea} value={excludeText} onChange={(e) => setExcludeText(e.target.value)} placeholder="0501234567" />
      </label>
      <label className={s.field} style={{ marginTop: 12, flexDirection: "row", alignItems: "center", gap: 8 }}>
        <input type="checkbox" checked={form.mobile_only} onChange={(e) => set("mobile_only", e.target.checked)} />
        <span className={s.label} style={{ margin: 0 }}>רק לניידים (05x). לקווי בית אין וואטסאפ</span>
      </label>
      <label className={s.field} style={{ marginTop: 12 }}>
        <span className={s.label}>מה המתקשר שומע לפני שהשיחה מתנתקת (ריק = שקט)</span>
        <input dir="auto" className={s.input} value={form.say} onChange={(e) => set("say", e.target.value)} maxLength={200} />
      </label>
      <div className={s.row} style={{ marginTop: 12, alignItems: "flex-end" }}>
        <label className={s.field}>
          <span className={s.label}>הקול</span>
          <select className={s.input} value={form.voice} onChange={(e) => set("voice", e.target.value)}>
            {voices.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            <option value="upload">ההקלטה שלי (בקול שלך)</option>
          </select>
        </label>
        <div className={s.field}>
          {form.voice === "upload" ? (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button className={`${s.btn} ${s.btnSecondary}`} disabled={busy && !recording} onClick={toggleRecord}>
                {recording ? "⏹ לעצור ולשמור" : "🎙 להקליט"}
              </button>
              <label className={`${s.btn} ${s.btnSecondary}`} style={{ cursor: "pointer" }}>
                להעלות קובץ
                <input type="file" accept="audio/*" hidden onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) uploadBlob(file); }} />
              </label>
            </div>
          ) : (
            <button className={`${s.btn} ${s.btnSecondary}`} disabled={busy || !form.say.trim()}
              onClick={() => act(async () => {
                const d = await call({ action: "tts_preview", text: form.say, voice: form.voice });
                await new Audio(String(d.audio)).play();
                return `מושמע בקול ${voiceLabel}. אם זה טוב, לוחצים "שמירה" (נשארו ${Number(d.left)} השמעות להיום)`;
              })}>
              ▶️ להשמיע
            </button>
          )}
        </div>
      </div>
      <p className={s.hint} style={{ marginTop: 8 }}>
        {playing ? <>בשיחות מושמע עכשיו: {voiceLabel}. </> : form.say.trim() ? <>אחרי &quot;שמירה&quot; נוצרת הקלטה בקול שבחרת. עד אז מושמע הקול הרובוטי של Twilio. </> : <>ריק: המתקשר שומע שקט קצר. </>}
        {form.audio_url && playing && <audio controls src={form.audio_url} style={{ verticalAlign: "middle", height: 32, maxWidth: "100%" }} />}
      </p>
      <div className={s.row} style={{ marginTop: 12 }}>
        <label className={s.field}>
          <span className={s.label}>הנייד של בעל העסק</span>
          <input className={`${s.input} ${s.ltr}`} value={form.owner_phone.startsWith("972") ? "0" + form.owner_phone.slice(3) : form.owner_phone} onChange={(e) => set("owner_phone", e.target.value.trim())} placeholder="0501234567" />
        </label>
        {portal ? (
          <div className={s.field}>
            <span className={s.label}>המספר שאליו מפנים (מתיקתוק)</span>
            <div className={`${s.input} ${s.ltr}`} style={{ background: "#f5f5f5" }}>{form.twilio_number ? fwd : "עוד לא הוקצה"}</div>
          </div>
        ) : (
        <label className={s.field}>
          <span className={s.label}>מספר Twilio שאליו מפנים</span>
          <input className={`${s.input} ${s.ltr}`} value={form.twilio_number} onChange={(e) => set("twilio_number", e.target.value.trim())} placeholder="+972..." />
        </label>
        )}
      </div>
      <div className={s.actions}>
        <button className={s.btn} disabled={busy}
          onClick={() => act(async () => {
            const d = await save();
            const st = d.settings as Settings;
            setForm(st);
            setExcludeText(st.exclude.map(local).join("\n"));
            if (d.warning === "tts_failed") throw new Error("ההגדרות נשמרו, אבל יצירת ההקלטה נכשלה. בינתיים מושמע הקול של Twilio");
            if (d.warning === "tts_limit") throw new Error("ההגדרות נשמרו, אבל הגעתם למכסה של 20 יצירות קול להיום, אז ההקלטה הקודמת נשארה. אפשר שוב מחר");
            if (d.warning === "no_recording") return "ההגדרות נשמרו. עוד אין הקלטה: הקליטו או העלו קובץ";
            return form.say.trim() && form.voice !== "upload" ? "ההגדרות נשמרו, וההקלטה מוכנה" : "ההגדרות נשמרו";
          })}>
          שמירה
        </button>
        <button className={`${s.btn} ${s.btnSecondary}`} disabled={busy || (portal ? !form.owner_phone : !to)}
          onClick={() => act(async () => {
            const d = await call({ action: "simulate_missed_call", to });
            return portal ? `בדיקה לנייד שלך: ${outcomeText(String(d.outcome))}` : `בדיקה בלי Twilio, כאילו ${to} התקשר: ${outcomeText(String(d.outcome))}`;
          })}>
          {portal ? "שלחו לי וואטסאפ לבדיקה" : "בדיקה: כאילו המספר שלי התקשר"}
        </button>
      </div>
      {note && <div className={`${s.toast} ${note.ok ? s.toastOk : s.toastErr}`} style={{ marginTop: 12 }}>{note.ok ? "✓" : "⚠"} {note.text}</div>}

      <div className={s.divider} />
      <h3 className={s.cardTitle} style={{ fontSize: 16 }}>הגדרת הפניה בנייד (פעם אחת)</h3>
      <p className={s.hint}>
        מחייגים מהנייד של בעל העסק. אלה קודי GSM כלליים. עוד לא בדקנו אותם מול פלאפון, סלקום ופרטנר. באייפון אפשר גם דרך
        הגדרות ← טלפון ← העברת שיחות (אבל שם מעבירים את כל השיחות).
      </p>
      <dl className={s.facts}>
        <div className={s.fact}><dt>כשלא עונים</dt><dd className={s.ltr}>**61*{fwd}#</dd></div>
        <div className={s.fact}><dt>כשתפוס</dt><dd className={s.ltr}>**67*{fwd}#</dd></div>
        <div className={s.fact}><dt>כשהנייד כבוי או בלי קליטה</dt><dd className={s.ltr}>**62*{fwd}#</dd></div>
        <div className={s.fact}><dt>ביטול</dt><dd className={s.ltr}>##61# · ##67# · ##62#</dd></div>
      </dl>

      <div className={s.divider} />
      <h3 className={s.cardTitle} style={{ fontSize: 16 }}>שיחות אחרונות</h3>
      {calls.length === 0 ? (
        <p className={s.hint}>עוד אין שיחות.</p>
      ) : (
        <dl className={s.facts}>
          {calls.map((c) => (
            <div key={c.call_sid} className={s.fact}>
              <dt className={s.ltr}>{c.caller ? local(c.caller) : "חסוי"}{c.call_sid.startsWith("SIM") ? " · בדיקה" : ""}</dt>
              <dd>
                {outcomeText(c.outcome)} · {new Date(c.at).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" })}
                {!c.call_sid.startsWith("SIM") && ` · הפניה זוהתה: ${c.forwarded_from ? "כן" : "לא"}`}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
