"use client";

import { useCallback, useEffect, useState } from "react";
import d from "../WaCloudDemo.module.css";
import s from "./Portal.module.css";
import WaConnectPanel from "../WaConnectPanel";
import WaReceptionistPanel from "../WaReceptionistPanel";
import WaMissedCallPanel from "../WaMissedCallPanel";

/**
 * "מזכירת AI" inside Tiktok (Bubble iframe → /receptionist?token=<JWT>).
 * Tabs: connecting the business's WhatsApp, the receptionist's settings, "לא עניתם?", and the conversations.
 * Until a number is connected only the first tab is open. All calls carry the Bubble token (Authorization: Bearer)
 * and are scoped on the server to this user's number (/api/wa-cloud/portal, /api/wa-cloud/signup).
 */

interface State {
  caller: { companyName: string; industry: string; phone: string; entitled: boolean };
  connection: { phone_number_id: string; display_phone: string; verified_name: string; coexistence: boolean } | null;
  business: { enabled: boolean } | null;
}
interface Conv {
  customer: string;
  status: "collecting" | "draft_ready" | "owner";
  facts: Record<string, string>;
  draft: { title?: string; quote_url?: string; quote_id?: string } | null;
  paused_until: string | null;
  updated_at?: string;
}
interface Msg { direction: "in" | "out" | "status"; kind?: string; body?: string; at?: string }

type Tab = "connect" | "receptionist" | "missed" | "conversations";

const STATUS: Record<Conv["status"], { text: string; cls: string }> = {
  collecting: { text: "אוסף פרטים", cls: d.chipPending },
  draft_ready: { text: "טיוטה מוכנה", cls: d.chipApproved },
  owner: { text: "אצלכם", cls: d.chipRejected },
};

const local = (p: string) => (p.startsWith("972") ? "0" + p.slice(3) : "+" + p);
const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) : "");

export default function Portal({ token }: { token: string }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("connect");

  const call = useCallback(async (body: Record<string, unknown>) => {
    const res = await fetch("/api/wa-cloud/portal", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(String(data.error ?? res.status));
    return data;
  }, [token]);

  const load = useCallback(async (moveOn = false) => {
    try {
      const st = (await call({ action: "state" })) as unknown as State;
      setState(st);
      if (moveOn && st.connection) setTab("receptionist");
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setError(m === "unauthorized" ? "פג תוקף הכניסה. סגרו את החלון ופתחו אותו שוב מתוך תיקתוק." : "משהו השתבש בטעינה. נסו לרענן.");
    }
  }, [call]);

  useEffect(() => {
    const first = setTimeout(() => load(true), 0);
    return () => clearTimeout(first);
  }, [load]);

  if (error) return <div className={s.page}><div className={s.wrap}><div className={s.notice}>{error}</div></div></div>;
  if (!state) return <div className={s.page}><div className={s.wrap}><p className={s.sub}>טוען…</p></div></div>;

  const connected = !!state.connection;
  const tabs: { key: Tab; label: string; needs: boolean }[] = [
    { key: "connect", label: "חיבור הוואטסאפ", needs: false },
    { key: "receptionist", label: "המזכירה", needs: true },
    { key: "missed", label: "לא עניתם?", needs: true },
    { key: "conversations", label: "שיחות", needs: true },
  ];

  return (
    <div className={s.page} dir="rtl">
      <div className={s.wrap}>
        <div className={s.head}>
          <div>
            <h1 className={s.title}>מזכירת AI</h1>
            <p className={s.sub}>
              {state.caller.companyName}
              {connected ? ` · ${state.connection!.verified_name || ""} ${state.connection!.display_phone}` : ""}
            </p>
          </div>
          {connected && (
            <span className={`${d.chip} ${state.business?.enabled ? d.chipApproved : d.chipPending}`}>
              {state.business?.enabled ? "המזכירה עונה" : "המזכירה כבויה"}
            </span>
          )}
        </div>

        {!state.caller.entitled && (
          <div className={s.notice}>
            מזכירת AI עוד לא פעילה בחשבון שלכם. אפשר להסתכל על ההגדרות, אבל כדי לחבר את הוואטסאפ ולהפעיל את המזכירה צריך
            להצטרף לחבילה.
          </div>
        )}

        <nav className={s.tabs}>
          {tabs.map((t) => (
            <button key={t.key} className={`${s.tab} ${tab === t.key ? s.tabOn : ""}`} disabled={t.needs && !connected} onClick={() => setTab(t.key)}>
              {t.label}
            </button>
          ))}
        </nav>

        {tab === "connect" && (
          <>
            {!connected && (
              <div className={s.notice}>
                <b>שלב ראשון: מחברים את הוואטסאפ של העסק.</b> לוחצים &quot;חיבור עם פייסבוק&quot;, נכנסים עם הפייסבוק שלכם ובוחרים את
                מספר הוואטסאפ של העסק. אם אתם משתמשים באפליקציית WhatsApp Business, היא ממשיכה לעבוד בטלפון כרגיל.
              </div>
            )}
            <WaConnectPanel token={token} ready onChange={() => load(true)} />
          </>
        )}
        {tab === "receptionist" && connected && <WaReceptionistPanel call={call} to="" ready mode="portal" />}
        {tab === "missed" && connected && <WaMissedCallPanel call={call} to="" ready mode="portal" />}
        {tab === "conversations" && connected && <Conversations call={call} />}
      </div>
    </div>
  );
}

function Conversations({ call }: { call: (b: Record<string, unknown>) => Promise<Record<string, unknown>> }) {
  const [convs, setConvs] = useState<Conv[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);

  useEffect(() => {
    let live = true;
    const tick = () => call({ action: "conversations" }).then((r) => live && setConvs((r.conversations as Conv[]) ?? [])).catch(() => {});
    tick();
    const t = setInterval(tick, 10000);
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
        <div className={d.cardHead}>
          <h2 className={d.cardTitle}><span className={d.ltr}>{local(open)}</span></h2>
          <button className={`${d.btn} ${d.btnSecondary}`} onClick={() => { setOpen(null); setMsgs([]); }}>חזרה לרשימה</button>
        </div>
        <div className={s.bubbles}>
          {msgs.filter((m) => m.direction !== "status").map((m, i) => (
            <div key={i} className={m.direction === "in" ? s.bIn : s.bOut}>
              {m.body || `[${m.kind ?? "הודעה"}]`}
              <div className={s.meta}>{m.direction === "out" ? (m.kind === "owner" ? "אתם · " : "המזכירה · ") : ""}{when(m.at)}</div>
            </div>
          ))}
        </div>
        {facts.length > 0 && (
          <>
            <div className={d.divider} />
            <h3 className={d.cardTitle} style={{ fontSize: 16 }}>מה המזכירה אספה</h3>
            <dl className={d.facts}>
              {facts.map(([q, a]) => <div key={q} className={d.fact}><dt>{q}</dt><dd dir="auto">{a}</dd></div>)}
            </dl>
          </>
        )}
        {c?.draft?.quote_url && (
          <p className={d.hint} style={{ marginTop: 12 }}>
            ✓ נשמרה טיוטת הצעת מחיר בתיקתוק: <a href={c.draft.quote_url} target="_blank" rel="noreferrer">לפתוח את ההצעה ←</a>
          </p>
        )}
        <p className={d.hint} style={{ marginTop: 12 }}>כדי לענות בעצמכם, כתבו ללקוח מהוואטסאפ של העסק. המזכירה תשתוק בשיחה הזאת שעתיים.</p>
      </section>
    );
  }

  return (
    <section className={d.card}>
      <div className={d.cardHead}>
        <h2 className={d.cardTitle}>שיחות אחרונות</h2>
      </div>
      {convs.length === 0 ? (
        <p className={d.hint}>עוד אין שיחות. כשלקוח יכתוב לוואטסאפ של העסק, השיחה תופיע כאן.</p>
      ) : (
        <div className={s.list}>
          {convs.map((c) => (
            <button key={c.customer} className={s.convRow} onClick={() => setOpen(c.customer)}>
              <div>
                <b className={d.ltr}>{local(c.customer)}</b>
                <div className={s.meta}>{c.draft?.title || Object.values(c.facts ?? {})[0] || ""}{c.updated_at ? ` · ${when(c.updated_at)}` : ""}</div>
              </div>
              <span className={`${d.chip} ${STATUS[c.status]?.cls ?? d.chipPending}`}>{STATUS[c.status]?.text ?? c.status}</span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
