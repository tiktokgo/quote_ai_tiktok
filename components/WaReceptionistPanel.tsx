"use client";

import { useCallback, useEffect, useState } from "react";
import s from "./WaCloudDemo.module.css";

/**
 * /wa-cloud test page: settings of the receptionist for the test number, and what it collected in the
 * current conversation (facts, status, draft quote). Customers write from WhatsApp; the bot answers by itself.
 */

interface Business { company_name: string; profession: string; rules: string; extra_questions: string; enabled: boolean; bubble_user_id: string | null; assistant_name: string }
interface Conversation {
  status: "collecting" | "draft_ready" | "owner";
  facts: Record<string, string>;
  draft: { title?: string; client?: { name?: string; address?: string; phone?: string }; items?: { name: string; description: string; quantity: number; unit: string; unit_price?: number }[]; quote_id?: string; quote_url?: string; price_note?: string } | null;
  paused_until: string | null;
}
interface Profession { key: string; label: string }

const STATUS: Record<Conversation["status"], { text: string; cls: string }> = {
  collecting: { text: "אוסף פרטים", cls: s.chipPending },
  draft_ready: { text: "טיוטה מוכנה", cls: s.chipApproved },
  owner: { text: "הועבר לבעל העסק", cls: s.chipRejected },
};

type Call = (body: Record<string, unknown>) => Promise<Record<string, unknown>>;

export default function WaReceptionistPanel({ call, to, ready, mode = "demo" }: { call: Call; to: string; ready: boolean; mode?: "demo" | "portal" }) {
  const portal = mode === "portal";
  const [professions, setProfessions] = useState<Profession[]>([]);
  const [form, setForm] = useState<Business>({ company_name: "", profession: "painter", rules: "", extra_questions: "", enabled: false, bubble_user_id: null, assistant_name: "" });
  const [loaded, setLoaded] = useState(false);
  const [conv, setConv] = useState<Conversation | null>(null);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkedAt, setCheckedAt] = useState(0);

  const refresh = useCallback(async (withForm: boolean) => {
    if (!ready) return;
    try {
      const d = await call({ action: "receptionist", to });
      setProfessions((d.professions as Profession[]) ?? []);
      setConv((d.conversation as Conversation | null) ?? null);
      setCheckedAt(Date.now());
      const b = d.business as Business | null;
      if (withForm && b) setForm({ ...b, assistant_name: b.assistant_name ?? "" });
      if (withForm) setLoaded(true);
    } catch { /* the connection card already shows the problem */ }
  }, [call, to, ready]);

  useEffect(() => {
    if (!ready) return;
    const first = setTimeout(() => refresh(true), 0);
    const t = setInterval(() => refresh(false), 3000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [ready, refresh]);

  async function act(fn: () => Promise<string>) {
    setBusy(true);
    setNote(null);
    try {
      setNote({ ok: true, text: await fn() });
      await refresh(false);
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const set = <K extends keyof Business>(k: K, v: Business[K]) => setForm((f) => ({ ...f, [k]: v }));
  const paused = !!conv?.paused_until && Date.parse(conv.paused_until) > checkedAt;
  const facts = Object.entries(conv?.facts ?? {});

  return (
    <section className={s.card}>
      <div className={s.cardHead}>
        <h2 className={s.cardTitle}>מזכירה AI <span className={s.en}>Receptionist</span></h2>
        <span className={`${s.chip} ${form.enabled ? s.chipApproved : s.chipPending}`}>{form.enabled ? "פעילה" : "כבויה"}</span>
      </div>
      {portal ? (
        <p className={s.hint}>
          כשהמזכירה פעילה, היא עונה ללקוחות שכותבים לוואטסאפ של העסק: שואלת את השאלות של המקצוע, ומכינה בתיקתוק טיוטת הצעת
          מחיר לפי המחירים שלכם. כשאתם עונים בעצמכם מהוואטסאפ, היא שותקת בשיחה הזאת שעתיים.
        </p>
      ) : (
      <p className={s.hint}>
        כשהמזכירה פעילה, כל הודעה של לקוח למספר הבדיקה נענית אוטומטית: הבוט שואל לפי המקצוע ומכין טיוטה בלי מחירים.
        כשבעל העסק שולח הודעה בעצמו (בכרטיס &quot;שליחת הודעה&quot;), הבוט שותק בשיחה הזו שעתיים.
      </p>
      )}

      <div className={s.row}>
        <label className={s.field}>
          <span className={s.label}>שם העסק</span>
          <input className={s.input} value={form.company_name} onChange={(e) => set("company_name", e.target.value)} placeholder="למשל: צבע ושיפוץ כהן" />
        </label>
        <label className={s.field}>
          <span className={s.label}>מקצוע</span>
          <select className={s.input} value={form.profession} onChange={(e) => set("profession", e.target.value)}>
            {professions.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
        </label>
      </div>
      <label className={s.field} style={{ marginTop: 12 }}>
        <span className={s.label}>שם העוזר (רשות): &quot;שלום, אני אבי, העוזר הדיגיטלי של...&quot;</span>
        <input className={s.input} value={form.assistant_name ?? ""} onChange={(e) => set("assistant_name", e.target.value)} placeholder="אבי" maxLength={30} />
      </label>
      <label className={s.field} style={{ marginTop: 12 }}>
        <span className={s.label}>כללים של העסק (אזורים, מינימום, שעות, מה לא להבטיח)</span>
        <textarea dir="auto" className={s.textarea} value={form.rules} onChange={(e) => set("rules", e.target.value)} placeholder="עובדים רק בגוש דן והשרון. מינימום עבודה 1,500₪. לא עובדים בשבת." />
      </label>
      <label className={s.field} style={{ marginTop: 12 }}>
        <span className={s.label}>שאלות נוספות (אחת בכל שורה)</span>
        <textarea dir="auto" className={s.textarea} value={form.extra_questions} onChange={(e) => set("extra_questions", e.target.value)} />
      </label>
      {!portal && (
      <label className={s.field} style={{ marginTop: 12 }}>
        <span className={s.label}>משתמש בתיקתוק (unique id ב-Bubble): לשם נשמרות ההצעות, ומשם נלקחים המחירים</span>
        <input className={`${s.input} ${s.ltr}`} value={form.bubble_user_id ?? ""} onChange={(e) => set("bubble_user_id", e.target.value.trim() || null)} placeholder="1700000000000x000000000000000000" />
      </label>
      )}
      <label className={s.field} style={{ marginTop: 12, flexDirection: "row", alignItems: "center", gap: 8 }}>
        <input type="checkbox" checked={form.enabled} onChange={(e) => set("enabled", e.target.checked)} />
        <span className={s.label} style={{ margin: 0 }}>המזכירה עונה ללקוחות</span>
      </label>
      <div className={s.actions}>
        <button className={s.btn} disabled={busy || !ready || !loaded || !form.company_name.trim()}
          onClick={() => act(async () => { await call({ action: "save_business", ...form }); return "ההגדרות נשמרו"; })}>
          שמירת הגדרות
        </button>
        {!portal && (
        <button className={`${s.btn} ${s.btnSecondary}`} disabled={busy || !ready}
          onClick={() => act(async () => { if (!confirm("למחוק את השיחה עם המספר הזה ולהתחיל מחדש?")) return "בוטל"; await call({ action: "reset_conversation", to }); return "השיחה אופסה"; })}>
          שיחה חדשה (איפוס)
        </button>
        )}
      </div>
      {note && <div className={`${s.toast} ${note.ok ? s.toastOk : s.toastErr}`} style={{ marginTop: 12 }}>{note.ok ? "✓" : "⚠"} {note.text}</div>}

      {!portal && (<>
      <div className={s.divider} />
      <div className={s.cardHead}>
        <h3 className={s.cardTitle} style={{ fontSize: 16 }}>מה הבוט אסף בשיחה</h3>
        {conv && <span className={`${s.chip} ${STATUS[conv.status].cls}`}>{STATUS[conv.status].text}{paused ? " · מושהה" : ""}</span>}
      </div>
      {!conv || (!facts.length && !conv.draft) ? (
        <p className={s.hint}>עוד אין שיחה. כתבו מהוואטסאפ למספר הבדיקה, למשל &quot;צריך לצבוע דירה&quot;.</p>
      ) : (
        <>
          {facts.length > 0 && (
            <dl className={s.facts}>
              {facts.map(([q, a]) => (
                <div key={q} className={s.fact}><dt>{q}</dt><dd dir="auto">{a}</dd></div>
              ))}
            </dl>
          )}
          {conv.draft && (
            <div className={s.draft}>
              <div className={s.draftTitle}>טיוטת הצעה: {conv.draft.title}</div>
              <div className={s.tplMeta}>{[conv.draft.client?.name, conv.draft.client?.address, conv.draft.client?.phone].filter(Boolean).join(" · ")}</div>
              <ol className={s.draftItems}>
                {(conv.draft.items ?? []).map((it, i) => (
                  <li key={i}><b>{it.name}</b> · {it.quantity} {it.unit}{it.unit_price ? ` · ₪${it.unit_price.toLocaleString("he-IL")} ליחידה` : " · בלי מחיר"}{it.description ? <div className={s.tplMeta}>{it.description}</div> : null}</li>
                ))}
              </ol>
              {conv.draft.quote_id ? (
                <div className={s.tplMeta}>
                  ✓ נשמרה בתיקתוק כטיוטה. {conv.draft.price_note}{" "}
                  {conv.draft.quote_url ? <a href={conv.draft.quote_url} target="_blank" rel="noreferrer">לפתוח את ההצעה ←</a> : null}
                </div>
              ) : (
                <div className={s.tplMeta}>{form.bubble_user_id ? "נשמרת בתיקתוק..." : "לא נשמרת בתיקתוק: חסר משתמש בהגדרות."}</div>
              )}
            </div>
          )}
        </>
      )}
      </>)}
    </section>
  );
}
