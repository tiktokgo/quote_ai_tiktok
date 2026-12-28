"use client";

import { useEffect, useState } from "react";
import d from "../WaCloudDemo.module.css";
import s from "./Portal.module.css";
import { Icon, Switch, errText, type Call } from "./shared";

/** Settings → "המזכירה": who the business is, its rules, and the on / off switch (which saves at once). */

interface Business { company_name: string; profession: string; rules: string; extra_questions: string; enabled: boolean; assistant_name: string }
interface Profession { key: string; label: string }

export default function ReceptionistSettings({ call, onSaved }: { call: Call; onSaved: () => void }) {
  const [form, setForm] = useState<Business | null>(null);
  const [professions, setProfessions] = useState<Profession[]>([]);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    call({ action: "receptionist" }).then((r) => {
      setProfessions((r.professions as Profession[]) ?? []);
      const b = r.business as (Business & { assistant_name?: string }) | null;
      setForm(b ? { ...b, assistant_name: b.assistant_name ?? "" } : { company_name: "", profession: "general", rules: "", extra_questions: "", enabled: false, assistant_name: "" });
    }).catch(() => setNote({ ok: false, text: "לא הצלחנו לטעון את ההגדרות" }));
  }, [call]);

  if (!form) return note ? <div className={`${d.toast} ${d.toastErr}`}>⚠ {note.text}</div> : <p className={s.sub}>טוען…</p>;
  const set = <K extends keyof Business>(k: K, v: Business[K]) => setForm((f) => (f ? { ...f, [k]: v } : f));

  async function save(next: Business, okText: string) {
    setBusy(true);
    setNote(null);
    try {
      await call({ action: "save_business", ...next });
      setForm(next);
      setNote({ ok: true, text: okText });
      onSaved();
    } catch (e) {
      setNote({ ok: false, text: errText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={d.card}>
      <div className={s.sectionHead}>
        <div>
          <h2 className={s.sectionTitle}><span className={`${s.tile} ${s.tonePurple}`}><Icon name="bot" /></span>המזכירה</h2>
          <p className={s.sectionSub}>
            עונה ללקוחות שכותבים לוואטסאפ של העסק, שואלת את מה שצריך לפי המקצוע, ומכינה בתיקתוק טיוטת הצעת מחיר לפי המחירים
            שלך. כשאתה עונה בעצמך, היא שותקת בשיחה הזאת שעתיים.
          </p>
        </div>
        <div className={s.switchRow}>
          <span className={s.switchText}>{form.enabled ? "פועלת" : "כבויה"}</span>
          <Switch on={form.enabled} label="המזכירה עונה ללקוחות" disabled={busy || !form.company_name.trim()}
            onChange={(v) => save({ ...form, enabled: v }, v ? "המזכירה פועלת ועונה ללקוחות" : "המזכירה כבויה ולא עונה")} />
        </div>
      </div>

      <div className={s.block}>
        <div className={d.row}>
          <label className={d.field}>
            <span className={d.label}>שם העסק</span>
            <input className={d.input} value={form.company_name} onChange={(e) => set("company_name", e.target.value)} />
          </label>
          <label className={d.field}>
            <span className={d.label}>מקצוע</span>
            <select className={d.input} value={form.profession} onChange={(e) => set("profession", e.target.value)}>
              {professions.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
          </label>
        </div>
      </div>

      <div className={s.block}>
        <label className={d.field}>
          <span className={d.label}>איך המזכירה מציגה את עצמה (לא חובה)</span>
          <input className={d.input} value={form.assistant_name} onChange={(e) => set("assistant_name", e.target.value)} placeholder="אבי" maxLength={30} />
        </label>
        <p className={s.blockHint}>עם שם: &quot;שלום, אני {form.assistant_name.trim() || "אבי"}, העוזר הדיגיטלי של {form.company_name || "העסק"}&quot;. בלי שם: &quot;העוזר הדיגיטלי של {form.company_name || "העסק"}&quot;.</p>
      </div>

      <div className={s.block}>
        <label className={d.field}>
          <span className={d.label}>מה חשוב שהמזכירה תדע</span>
          <textarea dir="auto" className={d.textarea} value={form.rules} onChange={(e) => set("rules", e.target.value)}
            placeholder="עובדים רק בגוש דן והשרון. מינימום עבודה 1,500₪. לא עובדים בשבת. לא מבטיחים תאריך לפני שרואים את העבודה." />
        </label>
        <p className={s.blockHint}>אזורי עבודה, מינימום, ימים ושעות, ומה לא להבטיח ללקוח.</p>
      </div>

      <div className={s.block}>
        <label className={d.field}>
          <span className={d.label}>שאלות שחשוב לך שהמזכירה תשאל</span>
          <textarea dir="auto" className={d.textarea} value={form.extra_questions} onChange={(e) => set("extra_questions", e.target.value)}
            placeholder={"יש חניה ליד הבית?\nבאיזו קומה, ויש מעלית?"} />
        </label>
        <p className={s.blockHint}>המזכירה כבר שואלת את השאלות הרגילות של המקצוע. כאן מוסיפים שאלות משלך, שאלה בכל שורה.</p>
      </div>

      <div className={s.saveBar}>
        <button className={d.btn} disabled={busy || !form.company_name.trim()} onClick={() => save(form, "ההגדרות נשמרו")}>שמירה</button>
        {note && <div className={`${d.toast} ${note.ok ? d.toastOk : d.toastErr}`}>{note.ok ? "✓" : "⚠"} {note.text}</div>}
      </div>
    </section>
  );
}
