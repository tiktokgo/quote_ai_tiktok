"use client";

import { useCallback, useEffect, useState } from "react";

interface Msg { direction: "in" | "out" | "status"; kind?: string; body?: string; status?: string; at?: string; wa_message_id?: string }
interface Tpl { id: string; name: string; status: string; category: string; language: string }

const BLUE = "#0066FE";
const NAVY = "#06001F";

const card: React.CSSProperties = { background: "#fff", borderRadius: 16, padding: 20, boxShadow: "0 1px 3px rgba(6,0,31,.08)", marginBottom: 16 };
const input: React.CSSProperties = { width: "100%", padding: "10px 12px", border: "1px solid #d1d5db", borderRadius: 10, fontSize: 15, fontFamily: "inherit", boxSizing: "border-box" };
const btn: React.CSSProperties = { background: BLUE, color: "#fff", border: 0, borderRadius: 10, padding: "10px 16px", fontSize: 15, fontWeight: 600, cursor: "pointer", fontFamily: "inherit" };
const btnGhost: React.CSSProperties = { ...btn, background: "#F0F6FF", color: BLUE };
const label: React.CSSProperties = { display: "block", fontSize: 13, color: "#4b5563", margin: "10px 0 4px" };
// English under each Hebrew label, for Meta's reviewers
const en: React.CSSProperties = { display: "block", color: "#9ca3af", fontSize: 12, fontWeight: 400, direction: "ltr", unicodeBidi: "isolate" };

function L({ he, en: e }: { he: string; en: string }) {
  return <>{he}<span style={en}>{e}</span></>;
}

export default function WaCloudDemo() {
  const [key, setKey] = useState("");
  const [to, setTo] = useState("");
  const [text, setText] = useState("שלום! קיבלנו את הפנייה שלך ונחזור אליך בקרוב 🙂");
  const [messages, setMessages] = useState<Msg[]>([]);
  const [tplName, setTplName] = useState("quote_ready");
  const [tplText, setTplText] = useState("הצעת המחיר שביקשת מוכנה. אפשר לצפות בה ולחתום דרך הקישור ששלחנו.");
  const [templates, setTemplates] = useState<Tpl[]>([]);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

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
    } catch { /* the next poll tries again */ }
  }, [call, key, to]);

  useEffect(() => {
    if (!key || !to) return;
    refresh();
    const t = setInterval(refresh, 3000);
    return () => clearInterval(t);
  }, [key, to, refresh]);

  async function run(fn: () => Promise<string>) {
    setBusy(true);
    setNote(null);
    try {
      setNote({ ok: true, text: await fn() });
      refresh();
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
    }
  }

  const saveKey = (v: string) => { setKey(v); sessionStorage.setItem("wa_cloud_key", v); };
  const saveTo = (v: string) => { setTo(v); sessionStorage.setItem("wa_cloud_to", v); };

  const statusOf = (id?: string) => {
    if (!id) return "";
    const s = [...messages].reverse().find((m) => m.direction === "status" && m.wa_message_id === id);
    return s?.status ?? "";
  };
  const chat = messages.filter((m) => m.direction !== "status");

  return (
    <div dir="rtl" style={{ minHeight: "100dvh", background: "#F0F6FF", padding: "24px 16px", color: NAVY }}>
      <div style={{ maxWidth: 720, margin: "0 auto" }}>
        <h1 style={{ fontSize: 24, fontWeight: 700, margin: "0 0 4px" }}>תיקתוק · WhatsApp</h1>
        <p style={{ margin: "0 0 20px", color: "#4b5563", fontSize: 14 }}>
          <L he="שליחת הודעות וניהול תבניות דרך WhatsApp Cloud API" en="Send messages and manage templates via the WhatsApp Cloud API" />
        </p>

        <div style={card}>
          <label style={label}><L he="מפתח גישה" en="Access key" /></label>
          <input style={input} type="password" value={key} onChange={(e) => saveKey(e.target.value)} autoComplete="off" />
          <label style={label}><L he="מספר הלקוח בוואטסאפ" en="Customer WhatsApp number" /></label>
          <input style={{ ...input, direction: "ltr", textAlign: "left" }} value={to} onChange={(e) => saveTo(e.target.value)} placeholder="9725XXXXXXXX" inputMode="tel" />
        </div>

        {note && (
          <div style={{ ...card, background: note.ok ? "#ecfdf5" : "#fef2f2", color: note.ok ? "#065f46" : "#991b1b", padding: 14 }}>{note.text}</div>
        )}

        {/* 1. Messaging (whatsapp_business_messaging) */}
        <div style={card}>
          <h2 style={{ fontSize: 18, margin: "0 0 4px" }}><L he="1. שליחת הודעה" en="1. Send a message" /></h2>
          <p style={{ fontSize: 13, color: "#6b7280", margin: "0 0 12px" }}>
            <L he="הודעה חופשית עובדת תוך 24 שעות מההודעה האחרונה של הלקוח. מחוץ לחלון: תבנית מאושרת." en="Free text works within 24h of the customer's last message; outside it, an approved template." />
          </p>
          <button style={btnGhost} disabled={busy || !key || !to} onClick={() => run(async () => { await call({ action: "send_template", to, name: "hello_world", language: "en_US" }); return "התבנית hello_world נשלחה · Template sent"; })}>
            <L he="שליחת תבנית hello_world" en="Send hello_world template" />
          </button>
          <label style={label}><L he="הודעה" en="Message" /></label>
          <textarea style={{ ...input, minHeight: 70, resize: "vertical" }} value={text} onChange={(e) => setText(e.target.value)} />
          <div style={{ marginTop: 10 }}>
            <button style={btn} disabled={busy || !key || !to || !text.trim()} onClick={() => run(async () => { await call({ action: "send_text", to, text }); return "ההודעה נשלחה · Message sent"; })}>
              <L he="שליחה" en="Send" />
            </button>
          </div>

          <div style={{ marginTop: 16, borderTop: "1px solid #e5e7eb", paddingTop: 12 }}>
            <div style={{ fontSize: 13, color: "#6b7280", marginBottom: 8 }}><L he="השיחה (מתעדכן כל 3 שניות)" en="Conversation (refreshes every 3s)" /></div>
            {chat.length === 0 && <div style={{ fontSize: 14, color: "#9ca3af" }}>—</div>}
            {chat.map((m, i) => (
              <div key={i} style={{ display: "flex", justifyContent: m.direction === "out" ? "flex-start" : "flex-end", margin: "6px 0" }}>
                <div style={{ maxWidth: "80%", padding: "8px 12px", borderRadius: 12, fontSize: 14, whiteSpace: "pre-wrap", background: m.direction === "out" ? "#dcf8c6" : "#fff", border: "1px solid #e5e7eb" }}>
                  <div style={{ fontSize: 11, color: "#6b7280", marginBottom: 2 }}>
                    {m.direction === "out" ? "תיקתוק → לקוח" : "לקוח → תיקתוק"}
                    {m.at ? ` · ${new Date(m.at).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}` : ""}
                    {m.direction === "out" && statusOf(m.wa_message_id) ? ` · ${statusOf(m.wa_message_id)}` : ""}
                  </div>
                  {m.body || `[${m.kind ?? "message"}]`}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* 2. Templates (whatsapp_business_management) */}
        <div style={card}>
          <h2 style={{ fontSize: 18, margin: "0 0 12px" }}><L he="2. יצירת תבנית הודעה" en="2. Create a message template" /></h2>
          <label style={label}><L he="שם התבנית (אותיות לטיניות קטנות, ספרות, _)" en="Template name" /></label>
          <input style={{ ...input, direction: "ltr", textAlign: "left" }} value={tplName} onChange={(e) => setTplName(e.target.value.toLowerCase())} />
          <label style={label}><L he="תוכן (עברית, קטגוריה Utility)" en="Body (Hebrew, Utility category)" /></label>
          <textarea style={{ ...input, minHeight: 70, resize: "vertical" }} value={tplText} onChange={(e) => setTplText(e.target.value)} />
          <div style={{ marginTop: 10, display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button style={btn} disabled={busy || !key || !tplName || !tplText.trim()} onClick={() => run(async () => { const d = await call({ action: "create_template", name: tplName, text: tplText, language: "he" }); return `התבנית נוצרה · Template created (status: ${String(d.status)})`; })}>
              <L he="יצירת תבנית" en="Create template" />
            </button>
            <button style={btnGhost} disabled={busy || !key} onClick={() => run(async () => { const d = await call({ action: "list_templates" }); setTemplates((d.templates as Tpl[]) ?? []); return "הרשימה עודכנה · List refreshed"; })}>
              <L he="רשימת התבניות" en="List templates" />
            </button>
          </div>
          {templates.length > 0 && (
            <table style={{ width: "100%", marginTop: 14, fontSize: 13, borderCollapse: "collapse" }}>
              <thead><tr style={{ textAlign: "right", color: "#6b7280" }}><th>שם · Name</th><th>שפה</th><th>קטגוריה</th><th>סטטוס · Status</th></tr></thead>
              <tbody>
                {templates.map((t) => (
                  <tr key={t.id} style={{ borderTop: "1px solid #e5e7eb" }}>
                    <td style={{ padding: "6px 0", direction: "ltr", textAlign: "right" }}>{t.name}</td><td>{t.language}</td><td>{t.category}</td><td>{t.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
