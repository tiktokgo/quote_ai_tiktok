"use client";

import { useEffect, useState } from "react";
import d from "../WaCloudDemo.module.css";
import s from "./Portal.module.css";
import { Icon, local, waLink, when, type Call } from "./shared";

/** The portal's home: what is waiting for the owner, this week in numbers, and the latest chat (lib/wa-cloud/overview.ts). */

interface Waiting { kind: "handoff" | "draft" | "no_reply"; customer: string; at: string; text: string; quote_url?: string }
interface Latest { customer: string; at: string; messages: { direction: "in" | "out"; kind?: string | null; body: string; at: string }[] }
interface Data {
  stats: { conversations: number; conversations_prev?: number; missed_caught: number; drafts: number; waiting: number };
  waiting: Waiting[];
  latest?: Latest | null;
}

const KIND: Record<Waiting["kind"], { icon: string; tone: string }> = {
  handoff: { icon: "phone", tone: s.toneWarm },
  draft: { icon: "file", tone: s.tonePurple },
  no_reply: { icon: "missed", tone: s.toneGrey },
};

const LIVE_MS = 10 * 60 * 1000;

export default function Overview({ call, onOpen, onAll }: { call: Call; onOpen: (customer: string) => void; onAll: () => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(0);

  useEffect(() => {
    let live = true;
    const tick = () => call({ action: "overview" }).then((r) => { if (live) { setData(r as unknown as Data); setNow(Date.now()); setFailed(false); } }).catch(() => live && setFailed(true));
    tick();
    const t = setInterval(tick, 20000);
    return () => { live = false; clearInterval(t); };
  }, [call]);

  if (!data) return <p className={s.sub}>{failed ? "לא הצלחנו לטעון את הסקירה. נסו לרענן." : "טוען…"}</p>;
  const st = data.stats;
  const delta = st.conversations - (st.conversations_prev ?? st.conversations);
  const latest = data.latest;
  const isLive = !!latest && now - Date.parse(latest.at) < LIVE_MS;

  return (
    <>
      <div className={s.sectionRow}>
        <h2 className={s.h2}>מחכים לך {data.waiting.length > 0 && <span className={s.count}>{data.waiting.length}</span>}</h2>
      </div>

      {data.waiting.length === 0 ? (
        <div className={s.allClear}>
          <div className={`${s.tile} ${s.toneGreen}`}><Icon name="check" size={22} /></div>
          <div>
            <div className={s.taskTitle}>הכל מטופל</div>
            <div className={s.taskSub}>כשלקוח יבקש לדבר איתך, או כשתהיה טיוטת הצעה, זה יופיע כאן.</div>
          </div>
        </div>
      ) : (
        <div className={s.tasks}>
          {data.waiting.map((w) => {
            const k = KIND[w.kind];
            const phone = <span className={d.ltr}>{local(w.customer)}</span>;
            const title = w.kind === "handoff" ? "לקוח ביקש לדבר איתך" : w.kind === "draft" ? (w.text || "טיוטת הצעה מוכנה") : "התקשר ולא ענה להודעה";
            const sub = w.kind === "handoff" ? <>{w.text ? <>&quot;{w.text}&quot; · </> : null}{phone}</>
              : w.kind === "draft" ? <>טיוטת הצעה לפי המחירון שלך · {phone}</>
              : <>קיבל הודעת וואטסאפ ולא כתב · {phone}</>;
            return (
              <div key={`${w.kind}-${w.customer}`} className={s.task}>
                <div className={`${s.tile} ${k.tone}`}><Icon name={k.icon} size={21} /></div>
                <div className={s.taskBody}>
                  <div className={s.taskTitle}>{title}</div>
                  <div className={s.taskSub}>{sub}{w.at ? ` · ${when(w.at)}` : ""}</div>
                </div>
                <div className={s.taskActions}>
                  {w.kind !== "no_reply" && (
                    <button className={`${d.btn} ${d.btnSecondary} ${s.btnSm}`} onClick={() => onOpen(w.customer)}>לשיחה</button>
                  )}
                  {w.kind === "draft" && w.quote_url && (
                    <a className={`${d.btn} ${s.btnSm}`} href={w.quote_url} target="_blank" rel="noreferrer">לפתוח הצעה</a>
                  )}
                  {w.kind === "handoff" && (
                    <a className={`${d.btn} ${s.btnSm}`} href={waLink(w.customer)} target="_blank" rel="noreferrer">לענות</a>
                  )}
                  {w.kind === "no_reply" && (
                    <a className={`${d.btn} ${s.btnSm}`} href={`tel:${local(w.customer)}`}>להתקשר</a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className={s.stats}>
        <div className={s.stat}>
          <div className={s.statLabel}>לקוחות שכתבו השבוע</div>
          <div className={s.statNum}>{st.conversations}{delta > 0 && <span className={s.up}>↑ {delta}</span>}</div>
        </div>
        <div className={s.stat}>
          <div className={s.statLabel}>שיחות שלא נענו ונתפסו</div>
          <div className={s.statNum}>{st.missed_caught}</div>
        </div>
        <div className={s.stat}>
          <div className={s.statLabel}>טיוטות הצעה שהמזכירה הכינה</div>
          <div className={s.statNum}>{st.drafts}</div>
        </div>
      </div>

      {latest && (
        <section className={s.chatCard}>
          <div className={s.chatHead}>
            <div className={s.taskTitle}>
              {isLive && <span className={s.liveDot} />}
              {isLive ? "עכשיו בשיחה" : "שיחה אחרונה"} · <span className={d.ltr}>{local(latest.customer)}</span>
              {!isLive && <span className={s.taskSub}> · {when(latest.at)}</span>}
            </div>
            <button className={s.link} onClick={onAll}>לכל השיחות</button>
          </div>
          <button className={s.chatBox} onClick={() => onOpen(latest.customer)} aria-label="לפתוח את השיחה">
            {latest.messages.map((m, i) => (
              <div key={i} className={m.direction === "in" ? s.bIn : s.bOut}>
                {m.body}
                {m.direction === "out" && <div className={s.meta}>{m.kind === "owner" ? "אתה" : "המזכירה"}</div>}
              </div>
            ))}
          </button>
        </section>
      )}
    </>
  );
}
