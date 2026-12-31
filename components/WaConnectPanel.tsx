"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import s from "./WaCloudDemo.module.css";

/**
 * "Connect your WhatsApp" — Embedded Signup (Meta's popup), for the demo page now and the in-app screen later.
 * Loads Facebook's JS SDK, opens FB.login with our configuration, takes the account / number ids from the
 * popup's message and the code from the login callback, and hands both to /api/wa-cloud/signup.
 * Coexistence ("I already use the WhatsApp Business app") keeps the number on the owner's phone as well.
 */

interface Conn {
  phone_number_id: string;
  waba_id: string;
  display_phone: string;
  verified_name: string;
  coexistence: boolean;
  bubble_user_id: string | null;
  connected_at?: string;
}

interface FBLoginResponse { authResponse?: { code?: string } | null; status?: string }
interface FBSdk {
  init(o: Record<string, unknown>): void;
  login(cb: (r: FBLoginResponse) => void, o: Record<string, unknown>): void;
}
declare global {
  interface Window { FB?: FBSdk; fbAsyncInit?: () => void }
}

const ERRORS: Record<string, string> = {
  not_configured: "החיבור עוד לא מוגדר בשרת (חסר META_APP_ID או WA_SIGNUP_CONFIG_ID)",
  unauthorized: "אין הרשאה",
  code_exchange_failed: "Meta לא אישרה את החיבור. נסו שוב",
  waba_not_reachable: "אין גישה לחשבון הוואטסאפ שנבחר",
  phone_number_not_found: "המספר שנבחר לא נמצא בחשבון",
  no_phone_numbers: "בחשבון הוואטסאפ שנבחר אין מספר",
  not_connected: "המספר כבר לא מחובר",
  not_entitled: "הפיצ'ר לא פעיל בחשבון שלכם",
  twilio_number_taken: "מספר ה-Twilio כבר משויך לעסק אחר",
  bad_twilio_number: "מספר Twilio לא תקין",
};

const STEP_NAMES: Record<string, string> = {
  subscribe: "קבלת הודעות",
  register: "רישום המספר",
  contacts_sync: "סנכרון אנשי קשר",
  history_sync: "סנכרון היסטוריה",
  business_row: "כרטיס העסק",
};

const errText = (m: string) => ERRORS[m.split(":")[0]] ? `${ERRORS[m.split(":")[0]]}${m.includes(":") ? ` (${m.split(":").slice(1).join(":").trim()})` : ""}` : m;

function loadSdk(appId: string, version: string): Promise<FBSdk> {
  if (window.FB) return Promise.resolve(window.FB);
  return new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB!);
    };
    const el = document.createElement("script");
    el.src = "https://connect.facebook.net/en_US/sdk.js";
    el.async = true;
    el.crossOrigin = "anonymous";
    el.onerror = () => reject(new Error("sdk_load_failed"));
    document.body.appendChild(el);
  });
}

export default function WaConnectPanel({ demoKey = "", token = "", ready, compact, onChange }: { demoKey?: string; token?: string; ready: boolean; /** Inside a setup step: no card, title or explanation of its own. */ compact?: boolean; onChange?: () => void }) {
  const portal = !!token;
  const [cfg, setCfg] = useState<{ appId: string; configId: string; version: string } | null>(null);
  const [cfgError, setCfgError] = useState("");
  const [coexistence, setCoexistence] = useState(true);
  const [bubbleUser, setBubbleUser] = useState("");
  const [conns, setConns] = useState<Conn[]>([]);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  // What Meta's popup reported (account / number), waiting for the login callback's code.
  const session = useRef<{ waba_id?: string; phone_number_id?: string; event?: string }>({});

  const api = useCallback(async (body: Record<string, unknown>) => {
    const res = await fetch("/api/wa-cloud/signup", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : { "x-demo-key": demoKey }) },
      body: JSON.stringify(body),
    });
    const d = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(String(d.error ?? res.status));
    return d;
  }, [demoKey, token]);

  const refresh = useCallback(async () => {
    try {
      const d = await api({ action: "list" });
      setConns((d.connections as Conn[]) ?? []);
    } catch { /* shown on the next action */ }
  }, [api]);

  useEffect(() => {
    if (!ready) return;
    fetch("/api/wa-cloud/signup")
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error === "not_configured" ? `חסר בשרת: ${(d.missing ?? []).join(", ")}` : String(d.error));
        setCfg(d);
      })
      .catch((e) => setCfgError(e instanceof Error ? e.message : String(e)));
    const first = setTimeout(refresh, 0);
    return () => clearTimeout(first);
  }, [ready, refresh]);

  // Meta's popup posts its result (account, number, or where the owner stopped) to this window.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!/^https:\/\/([\w-]+\.)?facebook\.com$/.test(event.origin)) return;
      try {
        const d = typeof event.data === "string" ? JSON.parse(event.data) : event.data;
        if (d?.type !== "WA_EMBEDDED_SIGNUP") return;
        if (d.event === "FINISH" || d.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING" || d.event === "FINISH_ONLY_WABA") {
          session.current = { waba_id: d.data?.waba_id, phone_number_id: d.data?.phone_number_id, event: d.event };
        } else if (d.event === "CANCEL") {
          session.current = { event: "CANCEL" };
          setNote({ ok: false, text: `החיבור הופסק באמצע${d.data?.current_step ? ` (בשלב ${d.data.current_step})` : ""}` });
        } else if (d.event === "ERROR") {
          setNote({ ok: false, text: `Meta החזירה שגיאה: ${d.data?.error_message ?? ""}` });
        }
      } catch { /* not our message */ }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  async function connect() {
    if (!cfg) return;
    setNote(null);
    session.current = {};
    let FB: FBSdk;
    try {
      FB = await loadSdk(cfg.appId, cfg.version);
    } catch {
      setNote({ ok: false, text: "לא הצלחנו לטעון את החלון של פייסבוק. אולי חוסם פרסומות חוסם אותו" });
      return;
    }
    const extras: Record<string, unknown> = { setup: {}, sessionInfoVersion: "3" };
    if (coexistence) extras.featureType = "whatsapp_business_app_onboarding";
    FB.login((r) => {
      const code = r.authResponse?.code;
      if (!code) {
        if (session.current.event !== "CANCEL") setNote({ ok: false, text: "החלון נסגר בלי חיבור" });
        return;
      }
      // The popup's message can arrive a moment after the callback.
      setTimeout(async () => {
        const sess = session.current;
        if (!sess.waba_id) {
          setNote({ ok: false, text: "Meta לא החזירה את חשבון הוואטסאפ. נסו שוב" });
          return;
        }
        setBusy(true);
        try {
          const d = await api({
            action: "connect",
            code,
            waba_id: sess.waba_id,
            phone_number_id: sess.phone_number_id,
            coexistence: coexistence || sess.event === "FINISH_WHATSAPP_BUSINESS_APP_ONBOARDING",
            bubble_user_id: bubbleUser.trim() || undefined,
          });
          const steps = Object.entries((d.steps as Record<string, string>) ?? {});
          const failed = steps.filter(([, v]) => v !== "ok");
          setNote({
            ok: !failed.length,
            text: `${String(d.verifiedName || "העסק")} (${String(d.displayPhone)}) מחובר ✓` +
              (failed.length ? ` · לא הצליח: ${failed.map(([k, v]) => `${STEP_NAMES[k] ?? k}: ${v}`).join(" · ")}` : ""),
          });
          await refresh();
          onChange?.();
        } catch (e) {
          setNote({ ok: false, text: errText(e instanceof Error ? e.message : String(e)) });
        } finally {
          setBusy(false);
        }
      }, 800);
    }, { config_id: cfg.configId, response_type: "code", override_default_response_type: true, extras });
  }

  async function assignTwilio(c: Conn) {
    const num = prompt(`מספר ה-Twilio של ${c.verified_name || c.display_phone} (ריק = להסיר):`, "+972");
    if (num === null) return;
    setBusy(true);
    setNote(null);
    try {
      const d = await api({ action: "assign_twilio", phone_number_id: c.phone_number_id, twilio_number: num.trim() === "+972" ? "" : num });
      setNote({ ok: true, text: d.twilio_number ? `הוקצה מספר Twilio: +${String(d.twilio_number)}` : "מספר ה-Twilio הוסר" });
    } catch (e) {
      setNote({ ok: false, text: errText(e instanceof Error ? e.message : String(e)) });
    } finally {
      setBusy(false);
    }
  }

  async function disconnect(c: Conn) {
    if (!confirm(`לנתק את ${c.verified_name || c.display_phone}? תיקתוק תמחק את הגישה, והמזכירה תפסיק לענות במספר הזה.`)) return;
    setBusy(true);
    setNote(null);
    try {
      const d = await api({ action: "disconnect", phone_number_id: c.phone_number_id });
      setNote({
        ok: true,
        text: c.coexistence
          ? "נותק, והגישה נמחקה. כדי לעזוב את Meta לגמרי: באפליקציית WhatsApp Business ← הגדרות ← חשבון ← Business Platform ← Disconnect"
          : `נותק, והגישה נמחקה${d.unsubscribed !== "ok" ? ` (הפסקת ההודעות ב-Meta לא הצליחה: ${String(d.unsubscribed)})` : ""}`,
      });
      await refresh();
      onChange?.();
    } catch (e) {
      setNote({ ok: false, text: errText(e instanceof Error ? e.message : String(e)) });
    } finally {
      setBusy(false);
    }
  }

  if (!ready) return null;
  return (
    <section className={compact ? undefined : s.card} style={compact ? { marginTop: 14, boxShadow: "none" } : undefined}>
      {!compact && <><div className={s.cardHead}>
        <h2 className={s.cardTitle}>חיבור הוואטסאפ של העסק <span className={s.en}>Embedded Signup</span></h2>
        <span className={`${s.chip} ${conns.length ? s.chipApproved : s.chipPending}`}>{conns.length ? `${conns.length} מחוברים` : "אין חיבורים"}</span>
      </div>
      <p className={s.hint}>
        בעל העסק לוחץ, נכנס עם הפייסבוק שלו, ובוחר את מספר הוואטסאפ של העסק. מאותו רגע המזכירה וה&quot;לא עניתם?&quot; עובדים
        מהמספר שלו. מי שכבר משתמש באפליקציית WhatsApp Business ממשיך להשתמש בה כרגיל בטלפון.
      </p></>}
      {cfgError && <p className={s.hint} style={{ color: "#c62828" }}>{cfgError}</p>}

      <label className={s.field} style={{ display: compact ? "flex" : undefined, flexDirection: "row", alignItems: "center", gap: 8 }}>
        <input type="checkbox" checked={coexistence} onChange={(e) => setCoexistence(e.target.checked)} />
        <span>המספר כבר פועל באפליקציית WhatsApp Business (להמשיך להשתמש בה גם בטלפון)</span>
      </label>
      {!portal && (
      <label className={s.field}>
        <span className={s.label}>משתמש תיקתוק (Bubble user id) · רק בדף הבדיקה</span>
        <input className={`${s.input} ${s.ltr}`} value={bubbleUser} onChange={(e) => setBubbleUser(e.target.value)} placeholder="1655061764180x…" />
      </label>
      )}
      <div className={s.actions}>
        <button className={s.btn} disabled={busy || !cfg} onClick={connect} style={{ background: "#1877F2" }}>
          {busy ? "מחבר…" : "חיבור עם פייסבוק"}
        </button>
      </div>
      {note && <p className={s.hint} style={{ color: note.ok ? "#1b5e20" : "#c62828", marginTop: 8 }}>{note.text}</p>}

      {conns.length > 0 && (
        <div style={{ marginTop: 12 }}>
          {conns.map((c) => (
            <div key={c.phone_number_id} className={s.row} style={{ alignItems: "center", justifyContent: "space-between", padding: "8px 0", borderTop: "1px solid #eee" }}>
              <div>
                <strong>{c.verified_name || "—"}</strong> <span className={s.ltr}>{c.display_phone}</span>
                <div className={s.hint}>
                  {c.coexistence ? "גם באפליקציה" : "Cloud API בלבד"}
                  {portal ? "" : c.bubble_user_id ? ` · משתמש ${c.bubble_user_id}` : " · לא משויך למשתמש"}
                  {c.connected_at ? ` · ${new Date(c.connected_at).toLocaleString("he-IL")}` : ""}
                </div>
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                {!portal && (
                  <button className={`${s.btn} ${s.btnSecondary}`} disabled={busy} onClick={() => assignTwilio(c)}>מספר Twilio</button>
                )}
                <button className={`${s.btn} ${s.btnSecondary}`} disabled={busy} onClick={() => disconnect(c)}>ניתוק</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
