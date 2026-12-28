"use client";

import d from "../WaCloudDemo.module.css";
import s from "./Portal.module.css";

export type Call = (body: Record<string, unknown>) => Promise<Record<string, unknown>>;

/** 9725… → 05…, anything else → +… */
export const local = (p: string) => (p.startsWith("972") ? "0" + p.slice(3) : "+" + p);
export const when = (iso?: string) => (iso ? new Date(iso).toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }) : "");
/** Opens a chat with the customer in the owner's WhatsApp (the business app, on coexistence). */
export const waLink = (p: string) => `https://wa.me/${p}`;

/** A status chip with Hebrew text (the demo page chip is LTR, which breaks "אושר ב-Meta"). */
export const chip = (tone: "ok" | "wait" | "bad") => `${d.chip} ${s.rtl} ${tone === "ok" ? d.chipApproved : tone === "bad" ? d.chipRejected : d.chipPending}`;

export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
      className={`${s.switch} ${on ? s.switchOn : ""}`} onClick={() => onChange(!on)} />
  );
}

export const ERRORS: Record<string, string> = {
  not_entitled: "מזכירת AI לא פעילה בחשבון שלכם",
  bad_company: "צריך למלא שם עסק",
  bad_template_text: "הנוסח יכול להכיל רק {{1}} (שם העסק), ולא בתחילת הנוסח או בסופו",
  bad_owner_phone: "מספר הנייד לא תקין",
  bad_hours: "השעות לא תקינות",
  bad_audio_size: "ההקלטה ארוכה מדי (עד 30 שניות)",
  bad_audio_type: "סוג קובץ לא נתמך",
  tts_limit: "הגעתם למכסה של 20 השמעות קול להיום. אפשר שוב מחר",
  no_owner_phone: "קודם למלא את הנייד ולשמור",
  unauthorized: "פג תוקף הכניסה. סגרו את החלון ופתחו אותו שוב מתוך תיקתוק",
};
export const errText = (e: unknown) => { const m = e instanceof Error ? e.message : String(e); // Our own Hebrew messages pass through; codes are translated; anything else is not shown raw.
  return ERRORS[m] ?? (/[\u0590-\u05FF]/.test(m) ? m : "משהו השתבש. נסו שוב"); };
