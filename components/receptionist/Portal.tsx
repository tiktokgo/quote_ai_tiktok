"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import d from "../WaCloudDemo.module.css";
import s from "./Portal.module.css";
import WaConnectPanel from "../WaConnectPanel";
import Overview from "./Overview";
import Conversations from "./Conversations";
import ReceptionistSettings from "./ReceptionistSettings";
import MissedCallSettings from "./MissedCallSettings";
import Intro from "./Intro";
import Setup, { readFlags, type SetupStatus } from "./Setup";
import { Icon, greeting } from "./shared";

/**
 * "מזכירת AI" inside Tiktok (Bubble iframe → /receptionist?token=<JWT>).
 * Before a number is connected: the opening screen (Intro) with step 1 under it, then the setup steps (Setup) until the
 * receptionist worked once or the owner closed them. After: סקירה (what waits for the owner), שיחות, הגדרות
 * (המזכירה · לא עניתם? · חיבור הוואטסאפ). All calls carry the Bubble token (Authorization: Bearer) and are scoped on
 * the server to this user's number (/api/wa-cloud/portal, /api/wa-cloud/signup).
 */

interface State {
  caller: { companyName: string; industry: string; phone: string; entitled: boolean };
  connection: { phone_number_id: string; display_phone: string; verified_name: string; coexistence: boolean } | null;
  business: (Record<string, unknown> & { enabled: boolean; company_name?: string; missed_call?: { enabled?: boolean; twilio_number?: string } }) | null;
  setup?: SetupStatus | null;
  alerts?: boolean;
  /** Live from the Bubble User; null when Bubble could not be read. */
  plan?: { plan: "active" | "trial" | "ended" | "cancelled" | "none"; until: string | null } | null;
}

/** Grow payment page of the add-on (49 ₪ + VAT, standing order). Grow → /api/grow/receptionist → Bubble sets
 *  ai_receptionist_status = active for the user with the email that was typed on the payment page. */
const PAY_LINK = "https://pay.grow.link/NDg5OTc~6bce4f4e7f5c7ccd776e594e904a4861-NDU0Njg4MQ";

function trialLine(until: string | null): string {
  const t = until ? Date.parse(until) : NaN;
  if (Number.isNaN(t)) return "ניסיון חינם פעיל.";
  const date = new Date(t).toLocaleDateString("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric" });
  const days = Math.max(0, Math.ceil((t - Date.now()) / 86400000));
  return `ניסיון חינם: המזכירה פעילה עד ${date}${days > 1 ? ` (עוד ${days} ימים)` : days === 1 ? " (יום אחרון)" : ""}.`;
}

type Tab = "overview" | "conversations" | "settings";
type Section = "receptionist" | "missed" | "connect";

export default function Portal({ token }: { token: string }) {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>("overview");
  const [section, setSection] = useState<Section>("receptionist");
  const [open, setOpen] = useState<string | null>(null);
  /** The setup steps stay up until the owner closes them, also after the test message arrived. */
  const [wizard, setWizard] = useState(false);
  const [showIntro, setShowIntro] = useState(false);
  const stepsRef = useRef<HTMLDivElement>(null);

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

  const load = useCallback(async () => {
    try {
      const st = (await call({ action: "state" })) as unknown as State;
      setState(st);
      const pn = st.connection?.phone_number_id;
      if (pn && st.caller.entitled && st.setup && !st.setup.answered && !st.setup.call && !readFlags(pn).closed) setWizard(true);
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
  // Switched on AND allowed: after the trial ends the server stays quiet, so the portal must not say "פועלת".
  const allowed = state.caller.entitled;
  const botOn = allowed && !!state.business?.enabled;
  const missedOn = allowed && !!state.business?.missed_call?.enabled;
  const name = state.business?.company_name || state.caller.companyName;

  const steps = [
    { done: true, text: "וואטסאפ מחובר", go: null },
    { done: botOn, text: "המזכירה פועלת", go: "receptionist" as Section },
    { done: missedOn, text: "לא עניתם? פועל", go: "missed" as Section },
  ];
  const goSettings = (sec: Section) => { setTab("settings"); setSection(sec); setOpen(null); };

  // Connected and already set up: "איך זה עובד" shows the opening screen again.
  if (showIntro) return <div className={s.page} dir="rtl"><Intro cta="חזרה" onStart={() => setShowIntro(false)} /></div>;

  const inSetup = !conn || (wizard && allowed);
  const start = () => stepsRef.current?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });

  return (
    <div className={s.page} dir="rtl">
      {!conn && <Intro cta="בואו נתחיל" arrow onStart={start} />}
      <div className={s.wrap} ref={stepsRef}>
        {!inSetup && <header className={s.hero}>
          <div className={s.heroMain}>
            <div className={s.heroIcon}><Icon name="bot" size={26} /></div>
            <div style={{ minWidth: 0 }}>
              <h1 className={s.heroTitle}>{greeting()}, {name}</h1>
              <p className={s.heroSub}>
                {botOn ? <>המזכירה עונה ללקוחות בוואטסאפ <span className={d.ltr}>{conn!.display_phone}</span></>
                  : <>המזכירה כבויה כרגע · <span className={d.ltr}>{conn!.display_phone}</span></>}
                {" · "}<button className={s.heroLink} onClick={() => setShowIntro(true)}>איך זה עובד</button>
              </p>
            </div>
          </div>
          {conn && (
            <div className={s.heroChips}>
              <span className={`${s.heroChip} ${botOn ? s.heroChipOn : ""}`}><i />{botOn ? "המזכירה פועלת" : "המזכירה כבויה"}</span>
              <span className={`${s.heroChip} ${missedOn ? s.heroChipOn : ""}`}><i />{missedOn ? "לא עניתם? פועל" : "לא עניתם? כבוי"}</span>
            </div>
          )}
        </header>}

        {state.plan?.plan === "trial" && (
          <div className={s.notice}>
            {trialLine(state.plan.until)}{" "}
            <a href={PAY_LINK} target="_blank" rel="noreferrer">להמשיך אחרי הניסיון</a>{" "}
            (בתשלום רושמים את המייל של החשבון בתיקתוק)
          </div>
        )}

        {state.plan?.plan === "ended" && (
          <div className={s.notice}>
            <b>הניסיון של 14 יום הסתיים,</b> והמזכירה כבר לא עונה ללקוחות. כדי להמשיך: 49 ₪ + מע&quot;מ לחודש.{" "}
            <a href={PAY_LINK} target="_blank" rel="noreferrer">להפעלה מחדש</a>{" "}
            (בתשלום רושמים את המייל של החשבון בתיקתוק)
          </div>
        )}

        {state.plan?.plan === "cancelled" && (
          <div className={s.notice}>
            <b>המנוי למזכירה לא פעיל,</b> והיא לא עונה ללקוחות. כדי לחזור: 49 ₪ + מע&quot;מ לחודש.{" "}
            <a href={PAY_LINK} target="_blank" rel="noreferrer">להפעלה מחדש</a>{" "}
            (בתשלום רושמים את המייל של החשבון בתיקתוק)
          </div>
        )}

        {!state.caller.entitled && state.plan?.plan !== "ended" && state.plan?.plan !== "cancelled" && (
          <div className={s.notice}>
            מזכירת AI עוד לא פעילה בחשבון שלכם. אפשר להסתכל, אבל כדי לחבר את הוואטסאפ ולהפעיל את המזכירה צריך להצטרף לחבילה.
          </div>
        )}

        {inSetup ? (
          // A new number is a new setup: the key drops what was marked for the previous one.
          <Setup key={conn?.phone_number_id ?? "none"} token={token} call={call} name={name} connection={conn} business={state.business}
            status={state.setup ?? { answered: false, call: false }} reload={load} onClose={() => { setWizard(false); setTab("overview"); load(); }} />
        ) : (
          <>
            <nav className={s.tabs}>
              {([["overview", "סקירה", "home"], ["conversations", "שיחות", "chat"], ["settings", "הגדרות", "settings"]] as [Tab, string, string][]).map(([k, l, ic]) => (
                <button key={k} className={`${s.tab} ${tab === k ? s.tabOn : ""}`} onClick={() => { setTab(k); if (k !== "conversations") setOpen(null); }}>
                  <Icon name={ic} size={18} />{l}
                </button>
              ))}
            </nav>

            {tab === "overview" && (
              <>
                {/* Setup is for an allowed business: after the trial ends "להפעיל עכשיו" would only fail. */}
                {allowed && steps.some((x) => !x.done) && (
                  <section className={s.setup}>
                    <Ring done={steps.filter((x) => x.done).length} total={steps.length} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className={s.setupTitle}>{steps.filter((x) => !x.done).length === 1 ? "עוד צעד אחד וסיימת" : "עוד שני צעדים וסיימת"}</div>
                      <div className={s.setupSteps}>
                        {steps.map((x) => (
                          <span key={x.text} className={x.done ? s.stepDone : s.stepNow}>{x.done && <Icon name="check" size={15} />}{x.text}</span>
                        ))}
                      </div>
                    </div>
                    {(() => { const next = steps.find((x) => !x.done && x.go); return next?.go ? (
                      <button className={`${d.btn} ${s.btnSm}`} onClick={() => goSettings(next.go!)}>להפעיל עכשיו</button>
                    ) : null; })()}
                  </section>
                )}
                {botOn && state.alerts === false && (
                  <div className={s.notice}>
                    <b>התראות אליך לא פעילות.</b> כשלקוח מבקש לדבר איתך או כשמוכנה טיוטת הצעה, המזכירה שולחת לך הודעה בוואטסאפ של תיקתוק.
                    לא מצאנו את הוואטסאפ שלך אצלנו, אז כרגע זה לא יקרה.{" "}
                    <a href="https://wa.me/972522729038?text=%D7%A8%D7%95%D7%A6%D7%94%20%D7%9C%D7%A7%D7%91%D7%9C%20%D7%94%D7%AA%D7%A8%D7%90%D7%95%D7%AA%20%D7%9E%D7%94%D7%9E%D7%96%D7%9B%D7%99%D7%A8%D7%94" target="_blank" rel="noreferrer">לכתוב לנו ונחבר</a>
                  </div>
                )}
                <Overview call={call} onOpen={(c) => { setOpen(c); setTab("conversations"); }} onAll={() => { setOpen(null); setTab("conversations"); }} />
              </>
            )}
            {tab === "conversations" && <Conversations call={call} open={open} setOpen={setOpen} />}
            {tab === "settings" && (
              <>
                <div className={s.subnav}>
                  {([["receptionist", "המזכירה", "bot"], ["missed", "לא עניתם?", "missed"], ["connect", "חיבור הוואטסאפ", "link"]] as [Section, string, string][]).map(([k, l, ic]) => (
                    <button key={k} className={`${s.pill} ${section === k ? s.pillOn : ""}`} onClick={() => setSection(k)}><Icon name={ic} size={16} />{l}</button>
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

/** The setup progress ring: "2/3". */
function Ring({ done, total }: { done: number; total: number }) {
  const c = 2 * Math.PI * 15;
  return (
    <div className={s.ring}>
      <svg viewBox="0 0 36 36" width="54" height="54" aria-hidden="true">
        <circle cx="18" cy="18" r="15" fill="none" stroke="#E2EAF8" strokeWidth="4" />
        <circle cx="18" cy="18" r="15" fill="none" stroke="#0066FE" strokeWidth="4" strokeLinecap="round"
          strokeDasharray={`${(c * done) / total} ${c}`} transform="rotate(-90 18 18)" />
      </svg>
      <span>{done}/{total}</span>
    </div>
  );
}
