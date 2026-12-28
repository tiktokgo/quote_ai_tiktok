"use client";

import { useEffect, useRef, useState } from "react";
import d from "../WaCloudDemo.module.css";
import s from "./Portal.module.css";
import { MAX_SECONDS, toDataUrl, toWav } from "../audio";
import { Icon, Switch, chip, errText, local, type Call } from "./shared";

/**
 * Settings → "לא עניתם?": the WhatsApp the caller gets, what they hear, when to send, and turning the forwarding on
 * in the owner's phone. The Twilio number itself is Tiktok's: the owner only sees the codes that point to it.
 * mobile_only stays on (a landline has no WhatsApp), so it is not shown.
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
interface Template { name: string; status: string }

const DAYS = ["א׳", "ב׳", "ג׳", "ד׳", "ה׳", "ו׳", "ש׳"];
const COOLDOWN: [number, string][] = [[0, "בכל שיחה"], [1, "יום"], [3, "3 ימים"], [7, "שבוע"], [14, "שבועיים"], [30, "חודש"]];

const OUTCOME = (o: string) =>
  o.startsWith("sent:") ? "נשלחה. בדוק את הוואטסאפ בנייד שלך"
  : o === "skip:no_template" ? "לא נשלחה: הנוסח עוד לא אושר ב-Meta"
  : o === "skip:no_token" ? "לא נשלחה: הוואטסאפ לא מחובר"
  : o.startsWith("failed:") ? "השליחה נכשלה. נסה שוב בעוד דקה"
  : "לא נשלחה";

export default function MissedCallSettings({ call, companyName, onSaved }: { call: Call; companyName: string; onSaved?: () => void }) {
  const [form, setForm] = useState<Settings | null>(null);
  const [excludeText, setExcludeText] = useState("");
  const [templates, setTemplates] = useState<Template[]>([]);
  const [voices, setVoices] = useState<{ key: string; label: string }[]>([]);
  const [editText, setEditText] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const r = await call({ action: "missed_call" });
        const st = r.settings as Settings;
        const list = (r.voices as { key: string; label: string }[]) ?? [];
        if (st.voice !== "upload" && list.length && !list.some((x) => x.key === st.voice)) st.voice = list[0].key;
        setVoices(list);
        setForm(st);
        setExcludeText(st.exclude.map(local).join("\n"));
        const t = await call({ action: "list_templates" }).catch(() => ({ templates: [] }));
        setTemplates((t.templates as Template[]) ?? []);
      } catch {
        setNote({ ok: false, text: "לא הצלחנו לטעון את ההגדרות" });
      }
    })();
  }, [call]);

  if (!form) return note ? <div className={`${d.toast} ${d.toastErr}`}>⚠ {note.text}</div> : <p className={s.sub}>טוען…</p>;
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));
  const toggleDay = (i: number) => set("days", form.days.includes(i) ? form.days.filter((x) => x !== i) : [...form.days, i].sort());

  const tpl = templates.find((t) => t.name === form.template_name);
  const tplState: { text: string; tone: "ok" | "wait" | "bad" } =
    !form.template_name ? { text: "עוד לא נשלח לאישור", tone: "wait" }
    : tpl?.status === "APPROVED" ? { text: "אושר ב-Meta", tone: "ok" }
    : tpl?.status === "REJECTED" ? { text: "Meta דחתה את הנוסח", tone: "bad" }
    : { text: "בבדיקה ב-Meta", tone: "wait" };
  const previewText = form.template_text.replace(/\{\{1\}\}/g, companyName || "העסק");
  const fwd = form.twilio_number ? (form.twilio_number.startsWith("972") ? "0" + form.twilio_number.slice(3) : `+${form.twilio_number}`) : "";
  const cooldowns = COOLDOWN.some(([n]) => n === form.cooldown_days) ? COOLDOWN : [...COOLDOWN, [form.cooldown_days, `${form.cooldown_days} ימים`] as [number, string]];
  const voiceLabel = form.voice === "upload" ? "ההקלטה שלך" : voices.find((x) => x.key === form.voice)?.label ?? "";
  const playing = form.audio_url && (form.voice === "upload" || form.audio_text === form.say);

  async function act(fn: () => Promise<string>) {
    setBusy(true);
    setNote(null);
    try {
      setNote({ ok: true, text: await fn() });
    } catch (e) {
      setNote({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  const save = (next: Settings, okText = "ההגדרות נשמרו") => act(async () => {
    const r = await call({ action: "save_missed_call", settings: { ...next, exclude: excludeText } });
    const st = r.settings as Settings;
    setForm(st);
    setExcludeText(st.exclude.map(local).join("\n"));
    onSaved?.();
    if (r.warning === "tts_failed") throw new Error("ההגדרות נשמרו, אבל יצירת ההקלטה נכשלה. בינתיים הלקוח שומע קול רובוטי");
    if (r.warning === "tts_limit") throw new Error("ההגדרות נשמרו, אבל הגעת למכסת הקול של היום, אז ההקלטה הקודמת נשארה. אפשר שוב מחר");
    if (r.warning === "no_recording") return "ההגדרות נשמרו. עוד אין הקלטה: הקלט או העלה קובץ";
    return okText;
  });

  const submitText = () => act(async () => {
    // Meta does not let an approved template change: every new wording is a new template.
    const name = `missed_call_${Date.now().toString(36)}`;
    await call({ action: "create_missed_template", name, text: form.template_text });
    const next = { ...form, template_name: name };
    await call({ action: "save_missed_call", settings: { ...next, exclude: excludeText } });
    setForm(next);
    setEditText(false);
    const t = await call({ action: "list_templates" });
    setTemplates((t.templates as Template[]) ?? []);
    return "הנוסח נשלח לאישור Meta. בדרך כלל זה לוקח כמה דקות, ועד אז נשלח הנוסח הקודם";
  });

  const uploadBlob = (blob: Blob) => act(async () => {
    const wav = await toWav(blob);
    const r = await call({ action: "upload_audio", data: await toDataUrl(wav) });
    const st = r.settings as Settings;
    setForm((f) => (f ? { ...f, voice: st.voice, audio_url: st.audio_url, audio_text: st.audio_text } : f));
    return "ההקלטה נשמרה. מעכשיו הלקוחות שומעים אותה";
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

  const dial = (code: string) => `tel:${code.replace(/#/g, "%23")}`;

  return (
    <section className={d.card}>
      <div className={s.sectionHead}>
        <div>
          <h2 className={s.sectionTitle}><span className={`${s.tile} ${s.toneBlue}`}><Icon name="missed" /></span>לא עניתם? וואטסאפ אוטומטי</h2>
          <p className={s.sectionSub}>שליחת הודעת וואטסאפ אוטומטית מהמספר שלך ללקוח, ברגע שהשיחה לא נענתה. כשהלקוח עונה, המזכירה ממשיכה משם.</p>
        </div>
        <div className={s.switchRow}>
          <span className={s.switchText}>{form.enabled ? "פועל" : "כבוי"}</span>
          <Switch on={form.enabled} label="לשלוח וואטסאפ אחרי שיחה שלא נענתה" disabled={busy}
            onChange={(v) => save({ ...form, enabled: v }, v ? "פועל: לקוח שלא ענית לו יקבל וואטסאפ" : "כבוי: לא נשלחות הודעות")} />
        </div>
      </div>

      <div className={s.block}>
        <div className={s.blockHead}>
          <span className={s.blockLabel}>ההודעה שהלקוח מקבל</span>
          <span className={chip(tplState.tone)}>{tplState.text}</span>
        </div>
        <div className={s.preview}>
          <div className={s.waBubble}>{previewText}</div>
          {!editText && <button className={s.link} onClick={() => setEditText(true)}>לשנות את הנוסח</button>}
        </div>
        {editText && (
          <div className={s.block} style={{ marginTop: 10 }}>
            <textarea dir="auto" className={d.textarea} value={form.template_text} onChange={(e) => set("template_text", e.target.value)} />
            <p className={s.blockHint}>{"{{1}}"} מוחלף בשם העסק. כל שינוי עובר אישור של Meta, בדרך כלל בתוך כמה דקות.</p>
            <div className={s.convActions} style={{ marginTop: 8 }}>
              <button className={`${d.btn} ${s.btnSm}`} disabled={busy} onClick={submitText}>שליחה לאישור</button>
              <button className={`${d.btn} ${d.btnSecondary} ${s.btnSm}`} onClick={() => setEditText(false)}>ביטול</button>
            </div>
          </div>
        )}
      </div>

      <div className={s.block}>
        <div className={s.blockLabel} style={{ marginBottom: 8 }}>מה הלקוח שומע בשיחה, לפני שהיא מתנתקת</div>
        <input dir="auto" className={d.input} value={form.say} onChange={(e) => set("say", e.target.value)} maxLength={200} placeholder="שלום, הגעתם לעסק. שלחנו לך עכשיו הודעה בוואטסאפ, נמשיך שם." />
        <div className={s.hours} style={{ marginTop: 10 }}>
          <span>בקול:</span>
          <select className={s.inlineSelect} value={form.voice} onChange={(e) => set("voice", e.target.value)}>
            {voices.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
            <option value="upload">ההקלטה שלי, בקול שלי</option>
          </select>
          {form.voice === "upload" ? (
            <>
              <button className={`${d.btn} ${d.btnSecondary} ${s.btnSm}`} disabled={busy && !recording} onClick={toggleRecord}>{recording ? "⏹ לעצור ולשמור" : "🎙 להקליט"}</button>
              <label className={`${d.btn} ${d.btnSecondary} ${s.btnSm}`} style={{ cursor: "pointer" }}>
                להעלות קובץ
                <input type="file" accept="audio/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) uploadBlob(f); }} />
              </label>
            </>
          ) : (
            <button className={`${d.btn} ${d.btnSecondary} ${s.btnSm}`} disabled={busy || !form.say.trim()}
              onClick={() => act(async () => {
                const r = await call({ action: "tts_preview", text: form.say, voice: form.voice });
                await new Audio(String(r.audio)).play();
                return `מושמע בקול ${voiceLabel}. אם זה טוב, לוחצים "שמירה"`;
              })}>▶ להשמיע</button>
          )}
        </div>
        {playing && <audio controls src={form.audio_url} style={{ marginTop: 10, height: 32, maxWidth: "100%" }} />}
      </div>

      <div className={s.block}>
        <div className={s.blockLabel} style={{ marginBottom: 8 }}>מתי לשלוח</div>
        <div className={s.seg}>
          <button className={`${s.segBtn} ${form.when === "always" ? s.segOn : ""}`} onClick={() => set("when", "always")}>תמיד</button>
          <button className={`${s.segBtn} ${form.when === "off_hours" ? s.segOn : ""}`} onClick={() => set("when", "off_hours")}>רק מחוץ לשעות העבודה</button>
        </div>
        {form.when === "off_hours" && (
          <div style={{ marginTop: 12, display: "grid", gap: 10 }}>
            <div className={s.days}>
              <span style={{ fontSize: 14, marginInlineEnd: 4 }}>ימי עבודה:</span>
              {DAYS.map((dl, i) => (
                <button key={dl} className={`${s.day} ${form.days.includes(i) ? s.dayOn : ""}`} aria-pressed={form.days.includes(i)} onClick={() => toggleDay(i)}>{dl}</button>
              ))}
            </div>
            <div className={s.hours}>
              <span>בין</span>
              <input type="time" className={s.time} value={form.from} onChange={(e) => set("from", e.target.value)} />
              <span>ל-</span>
              <input type="time" className={s.time} value={form.to} onChange={(e) => set("to", e.target.value)} />
            </div>
            <p className={s.blockHint} style={{ margin: 0 }}>בשעות העבודה לא נשלחת הודעה, כי אתה חוזר ללקוח בעצמך.</p>
          </div>
        )}
      </div>

      <div className={s.block}>
        <div className={s.sentence}>
          <span>לקוח שכבר קיבל הודעה יקבל אותה שוב רק אחרי</span>
          <select className={s.inlineSelect} value={form.cooldown_days} onChange={(e) => set("cooldown_days", Number(e.target.value))}>
            {cooldowns.map(([n, l]) => <option key={n} value={n}>{n === 0 ? "בכל שיחה (תמיד)" : l}</option>)}
          </select>
        </div>
        <p className={s.blockHint}>כדי שלקוח שמתקשר שלוש פעמים לא יקבל שלוש הודעות.</p>
      </div>

      <div className={s.block}>
        <details className={s.details}>
          <summary>מספרים שלא יקבלו הודעה{form.exclude.length ? ` (${form.exclude.length})` : ""}</summary>
          <textarea dir="ltr" className={d.textarea} style={{ marginTop: 8 }} value={excludeText} onChange={(e) => setExcludeText(e.target.value)} placeholder="0501234567" />
          <p className={s.blockHint}>משפחה, ספקים, עובדים. מספר בכל שורה.</p>
        </details>
      </div>

      <div className={s.block}>
        <label className={d.field}>
          <span className={d.label}>הנייד שממנו תעביר שיחות</span>
          <input className={`${d.input} ${d.ltr}`} style={{ maxWidth: 260 }} value={form.owner_phone.startsWith("972") ? local(form.owner_phone) : form.owner_phone} onChange={(e) => set("owner_phone", e.target.value.trim())} placeholder="0501234567" />
        </label>
        <p className={s.blockHint}>מולא מתיקתוק. ככה אנחנו יודעים שהשיחה שהועברה היא שלך. אם מעבירים שיחות מנייד אחר, משנים כאן. לשם גם נשלחת הודעת הבדיקה.</p>
      </div>

      <div className={s.saveBar}>
        <button className={d.btn} disabled={busy} onClick={() => save(form)}>שמירה</button>
        <button className={`${d.btn} ${d.btnSecondary}`} disabled={busy || !form.owner_phone}
          onClick={() => act(async () => OUTCOME(String((await call({ action: "simulate_missed_call" })).outcome)))}>
          שלחו לי וואטסאפ לבדיקה
        </button>
        {note && <div className={`${d.toast} ${note.ok ? d.toastOk : d.toastErr}`}>{note.ok ? "✓" : "⚠"} {note.text}</div>}
      </div>

      <div className={s.block} style={{ marginTop: 24, paddingTop: 18, borderTop: "1px solid #eef2f9" }}>
        <h3 className={s.sectionTitle} style={{ fontSize: 16 }}>הפעלה בנייד (פעם אחת)</h3>
        {!fwd ? (
          <p className={s.sectionSub}>הקו שלך בהכנה אצלנו. כשיהיה מוכן, יופיע כאן כפתור הפעלה. בינתיים אפשר לבדוק את ההודעה בכפתור &quot;שלחו לי וואטסאפ לבדיקה&quot;.</p>
        ) : (
          <>
            <p className={s.sectionSub}>
              כדי שהנייד יעביר אלינו שיחות שלא ענית להן, פותחים את העמוד הזה בנייד {form.owner_phone ? <span className={d.ltr}>{local(form.owner_phone)}</span> : ""} ולוחצים &quot;להפעיל&quot;. החייגן נפתח עם הקוד, ולוחצים חיוג.
              באייפון החייגן לא נפתח עם קוד כזה, אז מקלידים אותו ידנית.
            </p>
            <div className={s.codes}>
              <div className={s.codeRow}>
                <div><div className={s.waitTitle}>כשלא עונים</div><div className={s.code}>**61*{fwd}#</div></div>
                <a className={`${d.btn} ${s.btnSm}`} href={dial(`**61*${fwd}#`)}>להפעיל</a>
              </div>
              <div className={s.codeRow}>
                <div><div className={s.waitTitle}>כשהקו תפוס</div><div className={s.code}>**67*{fwd}#</div></div>
                <a className={`${d.btn} ${d.btnSecondary} ${s.btnSm}`} href={dial(`**67*${fwd}#`)}>להפעיל</a>
              </div>
              <div className={s.codeRow}>
                <div><div className={s.waitTitle}>כשהנייד כבוי או בלי קליטה</div><div className={s.code}>**62*{fwd}#</div></div>
                <a className={`${d.btn} ${d.btnSecondary} ${s.btnSm}`} href={dial(`**62*${fwd}#`)}>להפעיל</a>
              </div>
              <div className={s.codeRow}>
                <div><div className={s.waitTitle}>לבטל את ההעברה</div><div className={s.code}>##61#</div></div>
                <a className={`${d.btn} ${d.btnSecondary} ${s.btnSm}`} href={dial("##61#")}>לבטל</a>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
