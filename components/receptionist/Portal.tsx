"use client";

import { useCallback, useEffect, useState } from "react";
import d from "../WaCloudDemo.module.css";
import s from "./Portal.module.css";
import WaConnectPanel from "../WaConnectPanel";
import Overview from "./Overview";
import Conversations from "./Conversations";
import ReceptionistSettings from "./ReceptionistSettings";
import MissedCallSettings from "./MissedCallSettings";
import { chip } from "./shared";

/**
 * "מזכירת AI" inside Tiktok (Bubble iframe → /receptionist?token=<JWT>).
 * Before a number is connected: only the connection step. After: סקירה (what waits for the owner), שיחות, הגדרות
 * (המזכירה · לא עניתם? · חיבור הוואטסאפ). All calls carry the Bubble token (Authorization: Bearer) and are scoped on
 * the server to this user's number (/api/wa-cloud/portal, /api/wa-cloud/signup).
 */

interface State {
  caller: { companyName: string; industry: string; phone: string; entitled: boolean };
  connection: { phone_number_id: string; display_phone: string; verified_name: string; coexistence: boolean } | null;
  business: { enabled: boolean; company_name?: string; missed_call?: { enabled?: boolean } } | null;
}

type Tab = "overview" | "conversations" | "settings";
type Section = "receptionist" | "missed" | "connect";

export default function Portal({ token }: { token: string }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("overview");
  const [section, setSection] = useState<Section>("receptionist");
  const [open, setOpen] = useState<string | null>(null);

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

  const load = useCallback(async (afterConnect = false) => {
    try {
      const st = (await call({ action: "state" })) as unknown as State;
      setState(st);
      if (afterConnect && st.connection) { setTab("settings"); setSection("receptionist"); }
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setError(m === "unauthorized" ? "פג תוקף הכניסה. סגרו את החלון ופתחו אותו שוב מתוך תיקתוק." : "משהו השתבש בטעינה. נסו לרענן.");
    }
  }, [call]);

  useEffect(() => {
    const first = setTimeout(() => load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  if (error) return <div className={s.page}><div className={s.wrap}><div className={s.notice}>{error}</div></div></div>;
  if (!state) return <div className={s.page}><div className={s.wrap}><p className={s.sub}>טוען…</p></div></div>;

  const conn = state.connection;
  const botOn = !!state.business?.enabled;
  const missedOn = !!state.business?.missed_call?.enabled;
  const name = state.business?.company_name || state.caller.companyName;

  return (
    <div className={s.page} dir="rtl">
      <div className={s.wrap}>
        <div className={s.head}>
          <div>
            <h1 className={s.title}>מזכירת AI</h1>
            <p className={s.sub}>{name}{conn ? <> · <span className={d.ltr}>{conn.display_phone}</span></> : ""}</p>
          </div>
          {conn && (
            <div className={s.chips}>
              <span className={chip(botOn ? "ok" : "wait")}>{botOn ? "המזכירה פועלת" : "המזכירה כבויה"}</span>
              <span className={chip(missedOn ? "ok" : "wait")}>{missedOn ? "לא עניתם? פועל" : "לא עניתם? כבוי"}</span>
            </div>
          )}
        </div>

        {!state.caller.entitled && (
          <div className={s.notice}>
            מזכירת AI עוד לא פעילה בחשבון שלכם. אפשר להסתכל, אבל כדי לחבר את הוואטסאפ ולהפעיל את המזכירה צריך להצטרף לחבילה.
          </div>
        )}

        {!conn ? (
          <>
            <div className={s.notice}>
              <b>שלב ראשון: מחברים את הוואטסאפ של העסק.</b> לוחצים &quot;חיבור עם פייסבוק&quot;, נכנסים עם הפייסבוק שלכם ובוחרים את
              מספר הוואטסאפ של העסק. אם אתם משתמשים באפליקציית WhatsApp Business, היא ממשיכה לעבוד בטלפון כרגיל.
            </div>
            <WaConnectPanel token={token} ready onChange={() => load(true)} />
          </>
        ) : (
          <>
            <nav className={s.tabs}>
              {([["overview", "סקירה"], ["conversations", "שיחות"], ["settings", "הגדרות"]] as [Tab, string][]).map(([k, l]) => (
                <button key={k} className={`${s.tab} ${tab === k ? s.tabOn : ""}`} onClick={() => { setTab(k); if (k !== "conversations") setOpen(null); }}>{l}</button>
              ))}
            </nav>

            {tab === "overview" && <Overview call={call} onOpen={(c) => { setOpen(c); setTab("conversations"); }} />}
            {tab === "conversations" && <Conversations call={call} open={open} setOpen={setOpen} />}
            {tab === "settings" && (
              <>
                <div className={s.subnav}>
                  {([["receptionist", "המזכירה"], ["missed", "לא עניתם?"], ["connect", "חיבור הוואטסאפ"]] as [Section, string][]).map(([k, l]) => (
                    <button key={k} className={`${s.pill} ${section === k ? s.pillOn : ""}`} onClick={() => setSection(k)}>{l}</button>
                  ))}
                </div>
                {section === "receptionist" && <ReceptionistSettings call={call} onSaved={() => load()} />}
                {section === "missed" && <MissedCallSettings call={call} companyName={name} onSaved={() => load()} />}
                {section === "connect" && <WaConnectPanel token={token} ready onChange={() => load()} />}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
