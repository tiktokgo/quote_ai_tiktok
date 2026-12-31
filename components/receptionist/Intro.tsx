"use client";

import { useRef, useState } from "react";
import o from "./Onboarding.module.css";
import { Icon } from "./shared";

/**
 * The opening screen: what the receptionist does, shown as one example from an unanswered call to a task.
 * Before a number is connected the big button scrolls to step 1, which sits right under it.
 * Every promise here must be true in the code: see tiktok-hq/docs/decisions.md, 31/12/2026.
 */

/** A recording of SAMPLE_LINE in Tiktok's ElevenLabs voice (a file in /public). Empty = no play button yet. */
const SAMPLE_VOICE = "";
const SAMPLE_LINE = "שלום, הגעתם למשה שיפוצים. שלחנו לך עכשיו הודעה בוואטסאפ, נמשיך שם.";

export default function Intro({ cta, arrow, onStart }: { cta: string; arrow?: boolean; onStart: () => void }) {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  function toggle() {
    if (playing) { audio.current?.pause(); return; }
    const a = (audio.current ??= new Audio(SAMPLE_VOICE));
    a.onplay = () => setPlaying(true);
    a.onpause = a.onended = () => setPlaying(false);
    a.currentTime = 0;
    a.play().catch(() => setPlaying(false));
  }

  return (
    <>
      <section className={o.intro}>
        <div className={o.introIn}>
          <div>
            <h1>לא ענית לטלפון? המזכירה כבר מטפלת בלקוח</h1>
            <p className={o.lead}>היא עונה לשיחה, ממשיכה עם הלקוח בוואטסאפ, מכינה טיוטת הצעת מחיר ופותחת לך משימה לחזור אליו. הכול לבד.</p>
            <div className={o.acts}>
              <button className={`${o.btn} ${o.big}`} onClick={onStart}>
                {cta}
                {arrow && (
                  <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6" /></svg>
                )}
              </button>
            </div>
            {arrow && <p className={o.fine}>חמישה צעדים קצרים. המזכירה לא עונה לאף לקוח עד שמפעילים אותה.</p>}
          </div>
          <div role="group" aria-label="דוגמה: שיחה שלא נענתה, מענה קולי, שיחת וואטסאפ, טיוטת הצעת מחיר ומשימה">
            <div className={o.call}>
              <Icon name="missed" size={24} />
              <div>
                <b>שיחה שלא נענתה</b>
                <p>הלקוח שומע: &quot;{SAMPLE_LINE}&quot;</p>
                {SAMPLE_VOICE && <button type="button" className={o.play} onClick={toggle}>{playing ? "עצירה" : "לשמוע איך היא עונה"}</button>}
              </div>
            </div>
            <div className={o.chat}>
              <div className={o.out}>היי, ראינו שהתקשרת למשה שיפוצים ולא הספקנו לענות. אפשר לכתוב כאן במה נוכל לעזור, ונחזור אליך בהקדם.</div>
              <div className={o.in}>היי, כמה עולה לצבוע דירת 4 חדרים? יש גם סדקים בסלון</div>
              <div className={o.out}>הדירה ריקה או מרוהטת, ובאיזו עיר?</div>
              <div className={o.in}>ריקה, בחולון</div>
              <div className={o.out}>תודה, הפרטים אצלנו. נחזור אליך עם הצעת מחיר.</div>
            </div>
            <div className={o.draft}>
              <div className={o.draftTop}><span>הצעת מחיר</span><span className={o.tag}>טיוטה, מחכה לאישור שלך</span></div>
              <div className={o.line}><span>צביעת דירת 4 חדרים</span><span>4,800 ₪</span></div>
              <div className={o.line}><span>תיקון סדקים</span><span>650 ₪</span></div>
              <div className={`${o.line} ${o.total}`}><span>סה&quot;כ</span><span>5,450 ₪</span></div>
            </div>
            <div className={o.task}><span className={o.tick} /><div><b>לחזור ללקוח עם הצעת מחיר</b><p>משימה ביומן, מחר</p></div></div>
          </div>
        </div>
      </section>
      <section className={o.facts}>
        <div><h2>עונה גם כשהידיים תפוסות</h2><p>מי שמתקשר ולא נענה שומע הודעה קולית, ומקבל מיד וואטסאפ מהמספר של העסק.</p></div>
        <div><h2>זוכרת במקומך</h2><p>נפתחת משימה לחזור ללקוח. אחרי ששלחת הצעה, תיקתוק מזכיר לך אם הלקוח פתח אותה ולא חתם.</p></div>
        <div><h2>הצעה לא נשלחת בלי אישור שלך</h2><p>המחירים מגיעים מהתבניות ומההצעות שלך. בודקים את הטיוטה, משנים מה שרוצים ושולחים.</p></div>
      </section>
    </>
  );
}
