"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import WaConnectPanel from "../WaConnectPanel";
import o from "./Onboarding.module.css";
import { errText, type Call } from "./shared";

/**
 * The five setup steps of a new business: connect → prices → switch on → missed calls → try it.
 * What the server knows decides (connected, switched on, something was answered). What only the owner can say
 * ("the prices are right", "skip") is kept in this browser, so losing it only shows a step again.
 */

export interface SetupStatus { answered: boolean; call: boolean }
type BusinessRow = Record<string, unknown> & { enabled: boolean; missed_call?: { enabled?: boolean; twilio_number?: string } };
interface Flags { prices?: "ok" | "none" | "unchecked"; missed?: "on" | "skip"; tried?: boolean; closed?: boolean }
interface Catalog { count: number; sample: { name: string; price: number }[] }
type MissedSettings = Record<string, unknown> & { say: string; voice: string; audio_url: string; audio_text: string; twilio_number: string; enabled: boolean };

const storeKey = (pn: string) => `wa-setup:${pn}`;
export function readFlags(pn: string): Flags {
  try { return JSON.parse(localStorage.getItem(storeKey(pn)) ?? "{}") as Flags; } catch { return {}; }
}
function writeFlags(pn: string, f: Flags) {
  try { localStorage.setItem(storeKey(pn), JSON.stringify(f)); } catch { /* private mode: the steps show again next time */ }
}

interface Props {
  token: string;
  call: Call;
  name: string;
  connection: { phone_number_id: string; display_phone: string } | null;
  business: BusinessRow | null;
  status: SetupStatus;
  /** Re-reads the portal's state (after connecting, switching on…). */
  reload: () => Promise<void> | void;
  onClose: () => void;
}

export default function Setup({ token, call, name, connection, business, status: first, reload, onClose }: Props) {
  const pn = connection?.phone_number_id ?? "";
  const [flags, setFlags] = useState<Flags>(() => (pn ? readFlags(pn) : {}));
  const [status, setStatus] = useState(first);
  const mark = (f: Flags) => { const next = { ...flags, ...f }; setFlags(next); writeFlags(pn, next); };

  const enabled = !!business?.enabled;
  const line = !!business?.missed_call?.enabled && !!business.missed_call.twilio_number && flags.missed === "on";
  const worked = status.answered || status.call;
  const done = [!!connection, !!flags.prices || enabled, enabled, !!flags.missed, worked || !!flags.tried];
  const at = done.indexOf(false); // -1 = all done
  const end = at === -1;

  // Step 5 waits for the owner's own test message or call.
  const waiting = at === 4;
  useEffect(() => {
    if (!waiting) return;
    const t = setInterval(() => {
      if (document.hidden) return;
      call({ action: "setup_status" }).then((r) => setStatus({ answered: !!r.answered, call: !!r.call })).catch(() => {});
    }, 5000);
    return () => clearInterval(t);
  }, [waiting, call]);

  const steps: { title: string; ok: ReactNode; body: () => ReactNode }[] = [
    { title: "מחברים את הוואטסאפ של העסק", ok: <span dir="ltr">{connection?.display_phone}</span>, body: () => (
      <>
        <p>נכנסים עם הפייסבוק שלך ובוחרים את מספר העסק. אפליקציית WhatsApp Business ממשיכה לעבוד בטלפון כרגיל.</p>
        <WaConnectPanel token={token} ready compact onChange={() => reload()} />
      </>
    ) },
    { title: "בודקים שיש מחירים", ok: flags.prices === "none" ? "בלי מחירים בינתיים" : flags.prices === "ok" ? "נבדק" : "", body: () => <Prices call={call} onNext={(p) => mark({ prices: p })} /> },
    { title: "מפעילים את המזכירה", ok: "פועלת", body: () => <SwitchOn call={call} business={business} reload={reload} /> },
    { title: "מפעילים מענה לשיחות שלא נענו", ok: flags.missed === "on" ? "פועל" : "דילגת, אפשר להפעיל בהגדרות", body: () => <Missed call={call} reload={reload} onNext={(m) => mark({ missed: m })} /> },
    { title: "עושים ניסיון", ok: worked ? "עבד" : "דילגת", body: () => (
      <>
        {line
          ? <p>מתקשרים למספר העסק מטלפון אחר, <b>ולא עונים</b>. אמורים לשמוע את ההודעה הקולית ולקבל וואטסאפ. אחר כך עונים לוואטסאפ כמו לקוח, למשל:</p>
          : <p>שולחים וואטסאפ למספר העסק <span dir="ltr">{connection?.display_phone}</span> מטלפון אחר, כמו לקוח. למשל:</p>}
        <div className={o.box}><span className={o.say}>היי, אפשר לקבל הצעת מחיר?</span></div>
        <div className={o.wait} role="status"><i />{line ? "מחכים לשיחה. כשהיא תגיע, נראה אותה כאן." : "מחכים להודעה. אחרי שהמזכירה תענה, נראה את זה כאן."}</div>
        <div className={o.acts}><button className={`${o.btn} ${o.alt}`} onClick={() => mark({ tried: true })}>לדלג</button></div>
      </>
    ) },
  ];

  return (
    <>
      <header className={o.head}>
        <h1>{end ? "המזכירה עובדת" : at === 4 ? "נשאר רק לנסות" : "מפעילים את המזכירה"}</h1>
        <p>{end ? (line ? `עונה לשיחות ולוואטסאפ של ${name}` : `עונה ללקוחות של ${name} בוואטסאפ`) : `צעד ${at + 1} מתוך 5`}</p>
        <div className={o.bar}><i style={{ width: `${(end ? 5 : at) * 20}%` }} /></div>
      </header>
      {end && (
        <div className={o.card}>
          <h2>מה קורה מעכשיו</h2>
          <ul>
            <li>{line ? "לקוח מתקשר ולא נענה, או כותב בוואטסאפ, והמזכירה ממשיכה איתו." : "לקוח כותב בוואטסאפ, והמזכירה עונה וממשיכה איתו."}</li>
            <li>טיוטת הצעה ומשימה לחזור ללקוח נוצרות לבד.</li>
            <li>כשיש טיוטה, או כשלקוח מבקש לדבר איתך, מגיעה אליך הודעה בוואטסאפ.</li>
            <li>את הכול רואים במסך &quot;סקירה&quot;.</li>
          </ul>
          <div className={o.acts}><button className={o.btn} onClick={() => { mark({ closed: true }); onClose(); }}>למסך הסקירה</button></div>
        </div>
      )}
      <ol className={o.steps}>
        {steps.map((x, i) => (
          <li key={x.title} className={done[i] && i !== at ? o.done : i === at ? o.now : ""} aria-current={i === at ? "step" : undefined}>
            <span className={o.dot}>{done[i] ? "✓" : i + 1}</span>
            <div>
              <h2>{x.title}{done[i] && <small>{x.ok}</small>}</h2>
              {i === at && <div className={o.body}>{x.body()}</div>}
            </div>
          </li>
        ))}
      </ol>
      {connection && !end && <button className={o.quit} onClick={() => { mark({ closed: true }); onClose(); }}>להמשיך לבד, ישר להגדרות</button>}
    </>
  );
}

function Prices({ call, onNext }: { call: Call; onNext: (p: "ok" | "none" | "unchecked") => void }) {
  const [cat, setCat] = useState<Catalog | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    call({ action: "catalog" }).then((r) => { setCat(r as unknown as Catalog); setFailed(false); }).catch(() => setFailed(true));
  }, [call]);
  useEffect(load, [load]);

  if (failed) return (
    <>
      <p>לא הצלחנו לבדוק את המחירים כרגע. אפשר לנסות שוב, או להמשיך.</p>
      <div className={o.acts}><button className={o.btn} onClick={() => { setFailed(false); load(); }}>לנסות שוב</button><button className={`${o.btn} ${o.alt}`} onClick={() => onNext("unchecked")}>להמשיך</button></div>
    </>
  );
  if (!cat) return <p>בודקים את המחירים שלך בתיקתוק…</p>;
  if (!cat.count) return (
    <>
      <p>לא מצאנו עדיין מחירים בתיקתוק.</p>
      <div className={`${o.box} ${o.warn}`}>המזכירה תעבוד גם בלי מחירים, אבל בטיוטות יופיע 0 ₪ והמחיר יושלם על ידך לפני השליחה.</div>
      <div className={o.box}>כדי להוסיף מחירים: יוצרים בתיקתוק תבנית או הצעת מחיר עם הפריטים והמחירים שלך, וחוזרים לכאן.</div>
      <div className={o.acts}><button className={o.btn} onClick={() => { setCat(null); load(); }}>הוספתי, לבדוק שוב</button><button className={`${o.btn} ${o.alt}`} onClick={() => onNext("none")}>להמשיך בלי מחירים</button></div>
    </>
  );
  const more = cat.count - cat.sample.length;
  return (
    <>
      <p>{cat.count === 1 ? "מצאנו מחיר אחד" : `מצאנו ${cat.count} מחירים`} בתבניות ובהצעות שלך. לפיהם המזכירה תכין טיוטות.</p>
      <div className={o.box}>
        {cat.sample.map((x) => <div key={x.name} className={o.line}><span>{x.name}</span><span>{x.price.toLocaleString("he-IL")} ₪</span></div>)}
        {more > 0 && <div className={o.line}><span>ועוד {more}</span><span /></div>}
      </div>
      <div className={o.acts}><button className={o.btn} onClick={() => onNext("ok")}>נראה טוב, הלאה</button></div>
    </>
  );
}

function SwitchOn({ call, business, reload }: { call: Call; business: BusinessRow | null; reload: Props["reload"] }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  async function on() {
    setBusy(true);
    setErr("");
    try {
      await call({ ...business, action: "save_business", enabled: true });
      await reload();
    } catch (e) {
      setErr(errText(e));
      setBusy(false);
    }
  }
  return (
    <>
      <p>מרגע ההפעלה היא עונה לכל לקוח שכותב לוואטסאפ של העסק. אפשר לכבות בכל רגע.</p>
      <div className={o.box}><b>שני דברים שכדאי למלא אחר כך בהגדרות:</b> איפה עובדים, ומה מינימום העבודה.</div>
      <div className={o.acts}><button className={o.btn} disabled={busy} onClick={on}>{busy ? "מפעיל…" : "להפעיל את המזכירה"}</button></div>
      {err && <p className={o.err} role="alert">{err}</p>}
    </>
  );
}

function Missed({ call, reload, onNext }: { call: Call; reload: Props["reload"]; onNext: (m: "on" | "skip") => void }) {
  const [st, setSt] = useState<MissedSettings | null>(null);
  const [busy, setBusy] = useState<"" | "play" | "save">("");
  const [err, setErr] = useState("");
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    call({ action: "missed_call" }).then((r) => {
      const s = r.settings as MissedSettings;
      const voices = (r.voices as { key: string }[]) ?? [];
      if (s.voice !== "upload" && voices.length && !voices.some((v) => v.key === s.voice)) s.voice = voices[0].key;
      setSt({ ...s });
    }).catch((e) => setErr(errText(e)));
    return () => audio.current?.pause();
  }, [call]);

  async function play() {
    if (!st) return;
    setBusy("play");
    setErr("");
    try {
      let src = st.audio_url && (st.voice === "upload" || st.audio_text === st.say) ? st.audio_url : audio.current?.src;
      if (!src) src = String((await call({ action: "tts_preview", text: st.say, voice: st.voice })).audio);
      audio.current?.pause();
      audio.current = new Audio(src);
      await audio.current.play();
    } catch {
      setErr("ההשמעה לא הצליחה כרגע. אפשר להמשיך, ולשמוע אותה אחר כך בהגדרות");
    } finally {
      setBusy("");
    }
  }
  async function on() {
    if (!st) return;
    setBusy("save");
    setErr("");
    try {
      const r = await call({ action: "save_missed_call", settings: { ...st, enabled: true } });
      setSt(r.settings as MissedSettings);
      await reload();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy("");
    }
  }

  const skip = <button className={`${o.btn} ${o.alt}`} onClick={() => onNext("skip")}>לדלג בינתיים</button>;
  const problem = err && <p className={o.err} role="alert">{err}</p>;
  if (!st) return err ? <>{problem}<div className={o.acts}>{skip}</div></> : <p>טוען…</p>;
  const n = st.twilio_number;
  const code = n ? `**61*${n.startsWith("972") ? "0" + n.slice(3) : "+" + n}#` : "";

  return (
    <>
      <p>כשלא עונים, הנייד מעביר את השיחה למזכירה. הלקוח שומע הודעה קולית ומקבל וואטסאפ.</p>
      <div className={o.box}>
        <b>מה הלקוח שומע</b>
        <p>&quot;{st.say}&quot;</p>
        <button type="button" className={o.play} disabled={!!busy} onClick={play}>{busy === "play" ? "רגע…" : "לשמוע איך היא עונה"}</button>
        <p>אפשר לבחור קול אחר, או להקליט בקול שלך, בהגדרות.</p>
      </div>
      {!st.enabled ? (
        <div className={o.acts}><button className={o.btn} disabled={!!busy} onClick={on}>{busy === "save" ? "מפעיל…" : "להפעיל"}</button>{skip}</div>
      ) : code ? (
        <>
          <div className={o.box}>
            <b>ועכשיו פעם אחת, מהנייד של העסק</b>
            <p>מחייגים את הקוד הזה, והנייד יעביר למזכירה שיחות שלא ענית להן: <span className={o.code}>{code}</span></p>
            <p>בנייד אפשר ללחוץ &quot;לחייג&quot; והקוד כבר מוכן. באייפון מקלידים אותו ידנית.</p>
          </div>
          <div className={o.acts}><a className={o.btn} href={`tel:${code.replace(/#/g, "%23")}`}>לחייג</a><button className={`${o.btn} ${o.alt}`} onClick={() => onNext("on")}>חייגתי, הלאה</button></div>
        </>
      ) : (
        <>
          <div className={`${o.box} ${o.warn}`}><b>הקו שלך בהכנה אצלנו.</b> כשהוא יהיה מוכן, קוד ההפעלה יופיע בהגדרות, תחת &quot;לא עניתם?&quot;. עד אז המזכירה עונה למי שכותב בוואטסאפ.</div>
          <div className={o.acts}><button className={o.btn} onClick={() => onNext("skip")}>הלאה</button></div>
        </>
      )}
      {problem}
    </>
  );
}
