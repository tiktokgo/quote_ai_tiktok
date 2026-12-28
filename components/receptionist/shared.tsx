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

/** Small line icons (24×24, stroke), so the portal needs no icon font. */
const ICONS: Record<string, string> = {
  bot: "M8 9h8a3 3 0 0 1 3 3v4a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3v-4a3 3 0 0 1 3-3zM12 5v4M9.5 13.5v.5M14.5 13.5v.5M10 17h4M12 4a1 1 0 1 0 0 .01",
  file: "M14 3v4a1 1 0 0 0 1 1h4M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2zM9 13h6M9 17h4",
  phone: "M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2",
  chat: "M3 20l1.3-3.9A9 8 0 1 1 7.7 19L3 20M8 10h8M8 14h5",
  home: "M5 12H3l9-9 9 9h-2M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7M10 21v-6h4v6",
  settings: "M10.3 4.3c.4-1.8 3-1.8 3.4 0a1.7 1.7 0 0 0 2.6 1c1.5-.9 3.3.8 2.4 2.4a1.7 1.7 0 0 0 1 2.6c1.8.4 1.8 3 0 3.4a1.7 1.7 0 0 0-1 2.6c.9 1.5-.8 3.3-2.4 2.4a1.7 1.7 0 0 0-2.6 1c-.4 1.8-3 1.8-3.4 0a1.7 1.7 0 0 0-2.6-1c-1.5.9-3.3-.8-2.4-2.4a1.7 1.7 0 0 0-1-2.6c-1.8-.4-1.8-3 0-3.4a1.7 1.7 0 0 0 1-2.6c-.9-1.5.8-3.3 2.4-2.4a1.7 1.7 0 0 0 2.6-1zM9 12a3 3 0 1 0 6 0 3 3 0 0 0-6 0",
  check: "M5 12l5 5L20 7",
  user: "M8 7a4 4 0 1 0 8 0 4 4 0 0 0-8 0M6 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2",
  missed: "M3 5a2 2 0 0 1 2-2h3l2 5-2.5 1.5a11 11 0 0 0 5 5L14 12l5 2v3a2 2 0 0 1-2 2A16 16 0 0 1 3 5M15 3l6 6M21 3l-6 6",
  sparkles: "M16 18a2 2 0 0 1 2 2 2 2 0 0 1 2-2 2 2 0 0 1-2-2 2 2 0 0 1-2 2zm0-12a2 2 0 0 1 2 2 2 2 0 0 1 2-2 2 2 0 0 1-2-2 2 2 0 0 1-2 2zM9 18a6 6 0 0 1 6-6 6 6 0 0 1-6-6 6 6 0 0 1-6 6 6 6 0 0 1 6 6",
  link: "M9 15l6-6M11 6l.5-.5a5 5 0 0 1 7 7l-.5.5M13 18l-.4.5a5 5 0 0 1-7-7l.4-.5",
};
export function Icon({ name, size = 20 }: { name: keyof typeof ICONS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name] ?? ""} />
    </svg>
  );
}

/** "בוקר טוב" / "צהריים טובים" / "ערב טוב" / "לילה טוב" by the viewer's clock. */
export const greeting = (h = new Date().getHours()) => (h >= 5 && h < 12 ? "בוקר טוב" : h < 17 && h >= 12 ? "צהריים טובים" : h >= 17 && h < 22 ? "ערב טוב" : "לילה טוב");
