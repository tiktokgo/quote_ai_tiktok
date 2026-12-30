"use client";

import { useEffect, useState } from "react";
import d from "../WaCloudDemo.module.css";
import s from "./Portal.module.css";
import { Icon, chip, local, waLink, when, type Call } from "./shared";

/** "שיחות": the WhatsApp conversations (newest first), one conversation with its quote on top, and the missed calls. */

interface Conv {
  customer: string;
  status: "collecting" | "draft_ready" | "owner";
  facts: Record<string, string>;
  draft: { title?: string; quote_url?: string; quote_id?: string } | null;
  paused_until: string | null;
  updated_at?: string;
}
interface Msg { direction: "in" | "out" | "status"; kind?: string; body?: string; at?: string }
interface CallRow { call_sid: string; caller: string | null; outcome: string; at: string }

const STATUS: Record<Conv["status"], { text: string; tone: "ok" | "wait" | "bad" }> = {
  collecting: { text: "המזכירה אוספת פרטים", tone: "wait" },
  draft_ready: { text: "טיוטה מוכנה", tone: "ok" },
  owner: { text: "הועבר אליך", tone: "bad" },
};

const CALL_OUTCOME = (o: string): string => {
  if (o.startsWith("sent:")) return "נשלחה הודעת וואטסאפ";
  const skip: Record<string, string> = {
    "skip:disabled": "לא נשלח: כבוי",
    "skip:hidden_number": "מספר חסוי",
    "skip:owner": "המספר שלך",
    "skip:excluded": "ברשימה שלא שולחים אליה",
    "skip:not_mobile": "קו נייח",
    "skip:working_hours": "בשעות העבודה, לא נשלח",
    "skip:cooldown": "כבר קיבל הודעה לאחרונה",
    "skip:no_template": "לא נשלח: הנוסח עוד לא אושר",
  };
  return skip[o] ?? (o.startsWith("failed:") ? "השליחה נכשלה" : "התקבלה");
};

export default function Conversations({ call, open, setOpen }: { call: Call; open: string | null; setOpen: (c: string | null) => void }) {
  const [convs, setConvs] = useState<Conv[] | null>(null);
  const [calls, setCalls] = useState<CallRow[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [now, setNow] = useState(0);
  const [resuming, setResuming] = useState(false);

  useEffect(() => {
    let live = true;
    const tick = () => {
      setNow(Date.now());
      call({ action: "conversations" }).then((r) => live && setConvs((r.conversations as Conv[]) ?? [])).catch(() => live && setConvs((c) => c ?? []));
      call({ action: "calls" }).then((r) => live && setCalls(((r.calls as CallRow[]) ?? []).filter((c) => !c.call_sid.startsWith("SIM")))).catch(() => {});
    };
    tick();
    const t = setInterval(tick, 15000);
    return () => { live = false; clearInterval(t); };
  }, [call]);

  useEffect(() => {
    if (!open) return;
    let live = true;
    const tick = () => call({ action: "messages", customer: open }).then((r) => live && setMsgs((r.messages as Msg[]) ?? [])).catch(() => {});
    tick();
    const t = setInterval(tick, 5000);
    return () => { live = false; clearInterval(t); };
  }, [call, open]);

  if (!convs) return <p className={s.sub}>טוען שיחות…</p>;

  if (open) {
    const c = convs.find((x) => x.customer === open);
    const facts = Object.entries(c?.facts ?? {});
    return (
      <section className={d.card}>
        <div className={s.convTop}>
          <div style={{ display: "flex", gap: 10, alignItems: "center" }}>
            <button className={`${d.btn} ${d.btnSecondary} ${s.btnSm}`} onClick={() => { setOpen(null); setMsgs([]); }}>→ כל השיחות</button>
            <h2 className={d.cardTitle} style={{ margin: 0 }}><span className={d.ltr}>{local(open)}</span></h2>
            {c && <span className={`${chip(STATUS[c.status]?.tone ?? "wait")}`}>{STATUS[c.status]?.text ?? c.status}</span>}
          </div>
          <a className={`${d.btn} ${d.btnSecondary} ${s.btnSm}`} href={waLink(open)} target="_blank" rel="noreferrer">לענות בוואטסאפ</a>
        </div>

        {c?.draft?.quote_url && (
          <div className={s.quoteBox}>
            <div>
              <div className={s.waitTitle} style={{ display: "flex", gap: 6, alignItems: "center" }}><Icon name="file" size={18} />טיוטת הצעת מחיר בתיקתוק</div>
              <div className={s.waitText}>{c.draft.title || "הצעה מהשיחה הזאת"}</div>
            </div>
            <a className={`${d.btn} ${s.btnSm}`} href={c.draft.quote_url} target="_blank" rel="noreferrer">לפתוח את ההצעה</a>
          </div>
        )}

        {facts.length > 0 && (
          <div className={s.block}>
            <div className={s.blockLabel}>מה המזכירה אספה</div>
            <dl className={d.facts}>
              {facts.map(([q, a]) => <div key={q} className={d.fact}><dt>{q}</dt><dd dir="auto">{a}</dd></div>)}
            </dl>
          </div>
        )}

        <div className={s.block}>
          <div className={s.blockLabel}>ההודעות</div>
          <div className={s.bubbles}>
            {msgs.filter((m) => m.direction !== "status").map((m, i) => (
              <div key={i} className={m.direction === "in" ? s.bIn : s.bOut}>
                {m.body || `[${m.kind ?? "הודעה"}]`}
                <div className={s.meta}>{m.direction === "out" ? (m.kind === "owner" ? "אתה · " : "המזכירה · ") : ""}{when(m.at)}</div>
              </div>
            ))}
          </div>
        </div>
        {c?.paused_until && now > 0 && Date.parse(c.paused_until) > now ? (
          <div className={s.quoteBox} style={{ marginTop: 12, flexWrap: "wrap" }}>
            <div style={{ flex: "1 1 220px", minWidth: 0 }}>
              <div className={s.waitTitle}>המזכירה שותקת בשיחה הזאת עד {new Date(c.paused_until).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}</div>
              <div className={s.waitText} style={{ whiteSpace: "normal", maxWidth: "none" }}>סיימת עם הלקוח? אפשר להחזיר אותה עכשיו. היא תענה מההודעה הבאה שלו.</div>
            </div>
            <button className={`${d.btn} ${s.btnSm}`} disabled={resuming} onClick={async () => {
              setResuming(true);
              try {
                await call({ action: "resume", customer: open });
                setConvs((all) => (all ?? []).map((x) => x.customer === open ? { ...x, paused_until: null, status: x.status === "owner" ? (x.draft ? "draft_ready" : "collecting") : x.status } : x));
              } finally { setResuming(false); }
            }}>{resuming ? "מחזיר…" : "להחזיר את המזכירה"}</button>
          </div>
        ) : (
          <p className={d.hint} style={{ marginTop: 12 }}>כשאתה עונה ללקוח מהוואטסאפ, המזכירה שותקת בשיחה הזאת שעתיים.</p>
        )}
      </section>
    );
  }

  return (
    <>
      <section className={d.card}>
        <div className={d.cardHead}><h2 className={d.cardTitle}><span className={`${s.tile} ${s.toneGreen}`}><Icon name="chat" /></span>שיחות בוואטסאפ</h2></div>
        {convs.length === 0 ? (
          <div className={s.empty}>עוד אין שיחות. כשלקוח יכתוב לוואטסאפ של העסק, השיחה תופיע כאן.</div>
        ) : (
          <div className={s.list}>
            {convs.map((c) => (
              <button key={c.customer} className={s.convRow} onClick={() => setOpen(c.customer)}>
                <div className={s.convMain}>
                <div className={`${s.avatar} ${c.status === "owner" ? s.avatarWarm : c.draft?.quote_url ? s.avatarGreen : ""}`}><Icon name={c.draft?.quote_url ? "file" : "user"} size={19} /></div>
                <div style={{ minWidth: 0 }}>
                  <b className={d.ltr}>{local(c.customer)}</b>
                  <div className={s.waitText}>
                    {c.draft?.title || Object.values(c.facts ?? {}).slice(0, 2).join(", ") || "שיחה חדשה"}
                    {c.updated_at ? ` · ${when(c.updated_at)}` : ""}
                  </div>
                </div>
                </div>
                <div style={{ display: "flex", gap: 6, alignItems: "center", flex: "none" }}>
                  {c.draft?.quote_url && <span className={`${chip("ok")}`}>יש הצעה</span>}
                  <span className={`${chip(STATUS[c.status]?.tone ?? "wait")}`}>{STATUS[c.status]?.text ?? c.status}</span>
                </div>
              </button>
            ))}
          </div>
        )}
      </section>

      <section className={d.card}>
        <div className={d.cardHead}><h2 className={d.cardTitle}><span className={`${s.tile} ${s.toneBlue}`}><Icon name="missed" /></span>שיחות טלפון שלא נענו</h2></div>
        {calls.length === 0 ? (
          <div className={s.empty}>עוד אין. אחרי שתפעילו את ההפניה בנייד, כל שיחה שלא נענתה תופיע כאן.</div>
        ) : (
          <div className={s.list}>
            {calls.map((c) => (
              <div key={c.call_sid} className={s.convRow} style={{ cursor: "default" }}>
                <div className={s.convMain}>
                  <div className={`${s.avatar} ${c.outcome.startsWith("sent:") ? s.avatarGreen : ""}`}><Icon name="missed" size={18} /></div>
                  <div>
                    <b className={d.ltr}>{c.caller ? local(c.caller) : "מספר חסוי"}</b>
                    <div className={s.waitText}>{when(c.at)}</div>
                  </div>
                </div>
                <span className={`${chip(c.outcome.startsWith("sent:") ? "ok" : c.outcome.startsWith("failed:") ? "bad" : "wait")}`}>{CALL_OUTCOME(c.outcome)}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
