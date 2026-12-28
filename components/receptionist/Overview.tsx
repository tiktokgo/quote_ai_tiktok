"use client";

import { useEffect, useState } from "react";
import d from "../WaCloudDemo.module.css";
import s from "./Portal.module.css";
import { local, waLink, when, type Call } from "./shared";

/** The portal's home: this week in numbers, and what is waiting for the owner (lib/wa-cloud/overview.ts). */

interface Waiting { kind: "handoff" | "draft" | "no_reply"; customer: string; at: string; text: string; quote_url?: string }
interface Data { stats: { conversations: number; missed_caught: number; drafts: number; waiting: number }; waiting: Waiting[] }

const KIND: Record<Waiting["kind"], { title: string; icon: string; cls: string }> = {
  handoff: { title: "ביקש לדבר איתך", icon: "💬", cls: s.iconHandoff },
  draft: { title: "טיוטת הצעה מחכה לך", icon: "📄", cls: s.iconDraft },
  no_reply: { title: "התקשר ולא ענה להודעה", icon: "📞", cls: s.iconCall },
};

export default function Overview({ call, onOpen }: { call: Call; onOpen: (customer: string) => void }) {
  const [data, setData] = useState<Data | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    const tick = () => call({ action: "overview" }).then((r) => { if (live) { setData(r as unknown as Data); setFailed(false); } }).catch(() => live && setFailed(true));
    tick();
    const t = setInterval(tick, 20000);
    return () => { live = false; clearInterval(t); };
  }, [call]);

  if (!data) return <p className={s.sub}>{failed ? "לא הצלחנו לטעון את הסקירה. נסו לרענן." : "טוען…"}</p>;
  const st = data.stats;

  return (
    <>
      <div className={s.stats}>
        <div className={s.stat}><div className={s.statLabel}>לקוחות שכתבו השבוע</div><div className={s.statNum}>{st.conversations}</div></div>
        <div className={s.stat}><div className={s.statLabel}>שיחות שלא נענו ונתפסו</div><div className={s.statNum}>{st.missed_caught}</div></div>
        <div className={s.stat}><div className={s.statLabel}>טיוטות הצעה השבוע</div><div className={s.statNum}>{st.drafts}</div></div>
        <div className={s.stat}><div className={s.statLabel}>מחכים לך</div><div className={s.statNum}>{st.waiting}</div></div>
      </div>

      <section className={d.card}>
        <div className={d.cardHead}><h2 className={d.cardTitle}>מחכים לך</h2></div>
        {data.waiting.length === 0 ? (
          <div className={s.empty}>אין כרגע משהו שמחכה לך. כשלקוח יבקש לדבר איתך, או כשתהיה טיוטת הצעה, זה יופיע כאן.</div>
        ) : (
          data.waiting.map((w) => {
            const k = KIND[w.kind];
            return (
              <div key={`${w.kind}-${w.customer}`} className={s.waitRow}>
                <div className={s.waitMain}>
                  <div className={`${s.waitIcon} ${k.cls}`} aria-hidden="true">{k.icon}</div>
                  <div style={{ minWidth: 0 }}>
                    <div className={s.waitTitle}>{k.title}</div>
                    <div className={s.waitText}>
                      <span className={d.ltr}>{local(w.customer)}</span>
                      {w.text ? ` · ${w.text}` : ""}
                      {w.at ? ` · ${when(w.at)}` : ""}
                    </div>
                  </div>
                </div>
                <div className={s.convActions}>
                  {w.kind === "draft" && w.quote_url && (
                    <a className={`${d.btn} ${s.btnSm}`} href={w.quote_url} target="_blank" rel="noreferrer">לפתוח הצעה</a>
                  )}
                  {w.kind === "handoff" && (
                    <a className={`${d.btn} ${s.btnSm}`} href={waLink(w.customer)} target="_blank" rel="noreferrer">לענות בוואטסאפ</a>
                  )}
                  {w.kind === "no_reply" && (
                    <a className={`${d.btn} ${s.btnSm}`} href={`tel:${local(w.customer)}`}>להתקשר</a>
                  )}
                  {w.kind !== "no_reply" && (
                    <button className={`${d.btn} ${d.btnSecondary} ${s.btnSm}`} onClick={() => onOpen(w.customer)}>לשיחה</button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </section>
    </>
  );
}
