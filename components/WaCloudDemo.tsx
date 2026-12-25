"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import s from "./WaCloudDemo.module.css";
import WaReceptionistPanel from "./WaReceptionistPanel";
import WaMissedCallPanel from "./WaMissedCallPanel";
import WaConnectPanel from "./WaConnectPanel";

interface Msg { direction: "in" | "out" | "status"; kind?: string; body?: string; status?: string; at?: string; wa_message_id?: string }
interface Tpl { id: string; name: string; status: string; category: string; language: string }

const TEST_NUMBER = "+1 555 180 6273";

function En({ children }: { children: React.ReactNode }) {
  return <span className={s.en}>{children}</span>;
}

function Ticks({ status }: { status: string }) {
  if (status === "read") return <span className={`${s.ticks} ${s.ticksRead}`}>✓✓</span>;
  if (status === "delivered") return <span className={s.ticks}>✓✓</span>;
  if (status === "sent") return <span className={s.ticks}>✓</span>;
  if (status === "failed") return <span style={{ color: "#c62828" }}>!</span>;
  return <span className={s.ticks}>🕓</span>;
}

function chipClass(status: string) {
  if (status === "APPROVED") return `${s.chip} ${s.chipApproved}`;
  if (status === "REJECTED") return `${s.chip} ${s.chipRejected}`;
  return `${s.chip} ${s.chipPending}`;
}

export default function WaCloudDemo() {
  const [key, setKey] = useState("");
  const [to, setTo] = useState("");
  const [text, setText] = useState("שלום! קיבלנו את הפנייה שלך. אפשר לספר לי בכמה מילים מה צריך לעשות?");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [tplName, setTplName] = useState("quote_ready");
  const [tplText, setTplText] = useState("הצעת המחיר שביקשת מוכנה. אפשר לצפות בה ולחתום דרך הקישור ששלחנו.");
  const [templates, setTemplates] = useState<Tpl[]>([]);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [linked, setLinked] = useState(false);
  const chatRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setKey(sessionStorage.getItem("wa_cloud_key") ?? "");
    setTo(sessionStorage.getItem("wa_cloud_to") ?? "");
  }, []);

  const call = useCallback(async (body: Record<string, unknown>) => {
    const res = await fetch("/api/wa-cloud/demo", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-demo-key": key },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(String(data.detail ?? data.error ?? res.status));
    return data;
  }, [key]);

  const refresh = useCallback(async () => {
    if (!key || !to) return;
    try {
      const d = await call({ action: "messages", to });
      setMessages((d.messages as Msg[]) ?? []);
      setLinked(true);
    } catch {
      setLinked(false);
    }
  }, [call, key, to]);

  useEffect(() => {
    if (!key || !to) return;
    const first = setTimeout(refresh, 0);
    const t = setInterval(refresh, 3000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [key, to, refresh]);

  useEffect(() => {
    chatRef.current?.scrollTo({ top: chatRef.current.scrollHeight, behavior: "smooth" });
  }, [messages.length]);

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setToast(null);
    try {
      setToast({ ok: true, text: await fn() });
      refresh();
    } catch (e) {
      setToast({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const saveKey = (v: string) => { setKey(v); sessionStorage.setItem("wa_cloud_key", v); };
  const saveTo = (v: string) => { setTo(v); sessionStorage.setItem("wa_cloud_to", v); };

  const statusOf = (id?: string) => {
    if (!id) return "";
    const st = [...messages].reverse().find((m) => m.direction === "status" && m.wa_message_id === id);
    return st?.status ?? "";
  };
  const chat = messages.filter((m) => m.direction !== "status");
  const ready = !!key && !!to;
  const time = (at?: string) => (at ? new Date(at).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" }) : "");

  return (
    <div dir="rtl" className={s.page}>
      <header className={s.topbar}>
        <div className={s.topbarInner}>
          <div className={s.brand}>
            <span className={s.brandDot} />
            תיקתוק
            <span className={s.brandSub}>WhatsApp Business Platform</span>
          </div>
          <span className={s.envBadge}>סביבת בדיקה · Test environment</span>
        </div>
      </header>

      <main className={s.wrap}>
        <section className={s.intro}>
          <div>
            <h1 className={s.h1}>מזכירה בוואטסאפ לעסקים: מסך בדיקה</h1>
            <p className={s.lead}>
              תיקתוק עונה ללקוחות של בעלי העסקים בוואטסאפ, אוספת את פרטי העבודה ומכינה להם טיוטת הצעת מחיר.
              במסך הזה מראים ל-Meta שתי יכולות בסיס: <b>שליחת הודעה</b> ללקוח, ו<b>יצירת תבנית הודעה</b> בחשבון הוואטסאפ של העסק.
            </p>
            <En>
              Tiktok answers its business customers&apos; clients on WhatsApp and prepares draft quotes. This screen demonstrates
              sending a message (whatsapp_business_messaging) and creating a message template (whatsapp_business_management).
            </En>
          </div>
          <ol className={s.steps}>
            <li className={`${s.step} ${linked ? s.stepDone : ""}`}>
              <span className={s.stepNum}>1</span>
              <div>
                <div className={s.stepTitle}>מתחברים</div>
                <div className={s.stepText}>מפתח גישה ומספר הוואטסאפ של הלקוח (בבדיקה: נמען מאושר של מספר הבדיקה)</div>
              </div>
            </li>
            <li className={`${s.step} ${chat.some((m) => m.direction === "out") ? s.stepDone : ""}`}>
              <span className={s.stepNum}>2</span>
              <div>
                <div className={s.stepTitle}>שולחים הודעה</div>
                <div className={s.stepText}>ההודעה יוצאת מתיקתוק ומופיעה בוואטסאפ של הלקוח. התשובה שלו חוזרת לכאן.</div>
              </div>
            </li>
            <li className={`${s.step} ${templates.length > 0 ? s.stepDone : ""}`}>
              <span className={s.stepNum}>3</span>
              <div>
                <div className={s.stepTitle}>יוצרים תבנית</div>
                <div className={s.stepText}>תבנית שתיקתוק תשלח כשההצעה מוכנה. Meta בודקים אותה ומאשרים.</div>
              </div>
            </li>
          </ol>
        </section>

        <div className={s.grid}>
          <div className={s.col}>
            <section className={s.card}>
              <div className={s.cardHead}>
                <h2 className={s.cardTitle}>פרטי חיבור</h2>
                {linked && <span className={s.connected}>מחובר</span>}
              </div>
              <div className={s.row}>
                <label className={s.field}>
                  <span className={s.label}>מפתח גישה <En>Access key</En></span>
                  <input className={s.input} type="password" value={key} onChange={(e) => saveKey(e.target.value)} autoComplete="off" />
                </label>
                <label className={s.field}>
                  <span className={s.label}>וואטסאפ של הלקוח <En>Customer WhatsApp number</En></span>
                  <input className={`${s.input} ${s.ltr}`} value={to} onChange={(e) => saveTo(e.target.value)} placeholder="972 5X XXX XXXX" inputMode="tel" />
                </label>
              </div>
            </section>

            {toast && <div className={`${s.toast} ${toast.ok ? s.toastOk : s.toastErr}`}>{toast.ok ? "✓" : "⚠"} {toast.text}</div>}

            <section className={s.card}>
              <div className={s.cardHead}>
                <h2 className={s.cardTitle}>שליחת הודעה <En>Send a message</En></h2>
                <span className={s.tag}>whatsapp_business_messaging</span>
              </div>
              <p className={s.hint}>
                הודעה חופשית אפשר לשלוח רק תוך 24 שעות מההודעה האחרונה של הלקוח. כדי לפתוח שיחה, שולחים קודם תבנית מאושרת.
                <En>Free text only within 24h of the customer&apos;s last message; a conversation opens with an approved template.</En>
              </p>
              <button className={`${s.btn} ${s.btnSecondary}`} disabled={busy || !ready}
                onClick={() => run(async () => { await call({ action: "send_template", to, name: "hello_world", language: "en_US" }); return "התבנית hello_world נשלחה ללקוח · Template sent"; })}>
                פתיחת שיחה בתבנית hello_world
              </button>
              <div className={s.divider} />
              <label className={s.field}>
                <span className={s.label}>הודעה ללקוח <En>Message to the customer</En></span>
                <textarea dir="auto" className={s.textarea} value={text} onChange={(e) => setText(e.target.value)} />
              </label>
              <div className={s.actions}>
                <button className={s.btn} disabled={busy || !ready || !text.trim()}
                  onClick={() => run(async () => { await call({ action: "send_text", to, text }); return "ההודעה נשלחה · Message sent"; })}>
                  שליחה · Send
                </button>
              </div>
            </section>

            <section className={s.card}>
              <div className={s.cardHead}>
                <h2 className={s.cardTitle}>תבנית הודעה <En>Message template</En></h2>
                <span className={s.tag}>whatsapp_business_management</span>
              </div>
              <p className={s.hint}>
                תבנית היא הודעה קבועה שמאושרת מראש על ידי Meta, ומותר לשלוח אותה גם אחרי 24 שעות, למשל &quot;ההצעה מוכנה&quot;.
                <En>A template is a pre-approved message that may be sent outside the 24h window.</En>
              </p>
              <div className={s.row}>
                <label className={s.field}>
                  <span className={s.label}>שם <En>Name (a-z, 0-9, _)</En></span>
                  <input className={`${s.input} ${s.ltr}`} value={tplName} onChange={(e) => setTplName(e.target.value.toLowerCase())} />
                </label>
                <label className={s.field}>
                  <span className={s.label}>סוג ושפה <En>Category · language</En></span>
                  <input className={`${s.input} ${s.ltr}`} value="UTILITY · he" readOnly />
                </label>
              </div>
              <label className={s.field} style={{ marginTop: 12 }}>
                <span className={s.label}>תוכן <En>Body</En></span>
                <textarea dir="auto" className={s.textarea} value={tplText} onChange={(e) => setTplText(e.target.value)} />
              </label>
              <div className={s.actions}>
                <button className={s.btn} disabled={busy || !key || !tplName || !tplText.trim()}
                  onClick={() => run(async () => { const d = await call({ action: "create_template", name: tplName, text: tplText, language: "he" }); const l = await call({ action: "list_templates" }); setTemplates((l.templates as Tpl[]) ?? []); return `התבנית נוצרה ונשלחה לאישור Meta · Template created (${String(d.status)})`; })}>
                  יצירת תבנית · Create
                </button>
                <button className={`${s.btn} ${s.btnSecondary}`} disabled={busy || !key}
                  onClick={() => run(async () => { const d = await call({ action: "list_templates" }); setTemplates((d.templates as Tpl[]) ?? []); return "רשימת התבניות עודכנה · List refreshed"; })}>
                  התבניות בחשבון
                </button>
              </div>
              {templates.length > 0 && (
                <div className={s.tplList}>
                  {templates.map((t) => (
                    <div key={t.id} className={s.tplRow}>
                      <div>
                        <div className={s.tplName}>{t.name}</div>
                        <div className={s.tplMeta}>{t.category} · {t.language}</div>
                      </div>
                      <span className={chipClass(t.status)}>{t.status}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>

            <WaReceptionistPanel call={call} to={to} ready={ready} />
            <WaMissedCallPanel call={call} to={to} ready={ready} />
            <WaConnectPanel demoKey={key} ready={!!key} />
          </div>

          <aside className={s.phoneCol}>
            <div className={s.phone}>
              <div className={s.screen}>
                <div className={s.waHead}>
                  <div className={s.avatar}>ת</div>
                  <div>
                    <div className={s.waName}>תיקתוק</div>
                    <div className={s.waSub}>{TEST_NUMBER}</div>
                  </div>
                </div>
                <div className={s.chat} ref={chatRef}>
                  {chat.length === 0 && (
                    <div className={s.empty}>{ready ? "עוד אין הודעות. שלחו את התבנית כדי לפתוח שיחה." : "מלאו את פרטי החיבור כדי לראות את השיחה."}</div>
                  )}
                  {chat.map((m, i) => (
                    <div key={i} className={`${s.bubble} ${m.direction === "out" ? s.out : s.in}`}>
                      {m.kind === "template" ? <div className={s.tplBubble}>TEMPLATE</div> : null}
                      <div dir="auto">{m.body || `[${m.kind ?? "message"}]`}</div>
                      <div className={s.meta}>
                        {time(m.at)}
                        {m.direction === "out" && <Ticks status={statusOf(m.wa_message_id)} />}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className={s.phoneCaption}>
              השיחה כפי שהיא נשמרת בתיקתוק · מתעדכנת כל 3 שניות
              <En>Conversation as stored by Tiktok · refreshes every 3s</En>
            </div>
          </aside>
        </div>
      </main>
    </div>
  );
}
