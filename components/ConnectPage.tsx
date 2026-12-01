"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The owner's personal link for Claude or ChatGPT: make it, copy it, replace it, disconnect.
 * The link is shown only right after it is made (the server keeps its hash, not the link).
 */

interface Props {
  token: string;
  bubbleEnv: "live" | "test";
}

type Status = { connected: boolean; createdAt: string | null; lastUsedAt: string | null };

const C = { dark: "#06001F", blue: "#0066FE", yellow: "#FFBB4A", bg: "#F0F6FF", line: "#D6E4FF", muted: "#5B6478", red: "#C62828" };

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("he-IL") : "");

const card: React.CSSProperties = { background: "#fff", border: `1px solid ${C.line}`, borderRadius: 16, padding: 20 };
const primary: React.CSSProperties = { background: C.blue, color: "#fff", border: 0, borderRadius: 12, padding: "12px 20px", fontSize: 16, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" };
const quiet: React.CSSProperties = { background: "transparent", color: C.blue, border: `1px solid ${C.line}`, borderRadius: 12, padding: "10px 16px", fontSize: 14, fontWeight: 500, fontFamily: "inherit", cursor: "pointer" };

function Steps({ title, steps }: { title: string; steps: string[] }) {
  return (
    <section style={card}>
      <h2 style={{ fontSize: 17, fontWeight: 600, color: C.dark, marginBottom: 10 }}>{title}</h2>
      <ol style={{ listStyle: "decimal", paddingInlineStart: 22, color: C.dark, fontSize: 15, lineHeight: 1.7 }}>
        {steps.map((s) => <li key={s}>{s}</li>)}
      </ol>
    </section>
  );
}

export default function ConnectPage({ token, bubbleEnv }: Props) {
  const [status, setStatus] = useState<Status | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<"new" | "off" | null>(null);
  const linkBox = useRef<HTMLInputElement>(null);

  const call = useCallback(async (method: "GET" | "POST" | "DELETE") => {
    const res = await fetch("/api/mcp-key", {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      ...(method === "POST" ? { body: JSON.stringify({ bubble_env: bubbleEnv }) } : {}),
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; link?: string } & Partial<Status>;
    if (!res.ok || !j.ok) throw new Error("failed");
    return j;
  }, [token, bubbleEnv]);

  useEffect(() => {
    call("GET")
      .then((j) => setStatus({ connected: !!j.connected, createdAt: j.createdAt ?? null, lastUsedAt: j.lastUsedAt ?? null }))
      .catch(() => setError(true));
  }, [call]);

  const run = async (what: "new" | "off") => {
    setBusy(true); setError(false); setConfirm(null); setCopied(false);
    try {
      if (what === "new") {
        const j = await call("POST");
        setLink(j.link ?? "");
        setStatus({ connected: true, createdAt: new Date().toISOString(), lastUsedAt: null });
      } else {
        await call("DELETE");
        setLink("");
        setStatus({ connected: false, createdAt: null, lastUsedAt: null });
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
    } catch {
      // Inside an iframe the clipboard API may be blocked: select the text and use the old command.
      linkBox.current?.select();
      document.execCommand("copy");
    }
    setCopied(true);
  };

  return (
    <main dir="rtl" style={{ minHeight: "100dvh", background: C.bg, padding: "24px 16px 48px" }}>
      <div style={{ maxWidth: 620, margin: "0 auto", display: "grid", gap: 16 }}>
        <header>
          <h1 style={{ fontSize: 24, fontWeight: 700, color: C.dark, marginBottom: 6 }}>תיקתוק בתוך Claude או ChatGPT</h1>
          <p style={{ fontSize: 15, lineHeight: 1.6, color: C.muted }}>
            מחברים את ה-Claude או ה-ChatGPT שלכם לתיקתוק, ומבקשים מהם במילים שלכם הצעת מחיר, משימה או פגישה. ההצעה נשמרת בתיקתוק כטיוטה שאתם עוברים עליה ושולחים ללקוח, והמשימות והפגישות נכנסות ליומן.
          </p>
        </header>

        <section style={card}>
          <h2 style={{ fontSize: 17, fontWeight: 600, color: C.dark, marginBottom: 10 }}>הקישור האישי שלכם</h2>

          {!status && !error && <p style={{ color: C.muted, fontSize: 15 }}>טוען…</p>}

          {status && !status.connected && (
            <button style={primary} disabled={busy} onClick={() => run("new")}>ליצור קישור</button>
          )}

          {status?.connected && link && (
            <div style={{ display: "grid", gap: 10 }}>
              <input ref={linkBox} readOnly dir="ltr" value={link} onFocus={(e) => e.currentTarget.select()}
                style={{ width: "100%", padding: "12px 14px", border: `1px solid ${C.line}`, borderRadius: 12, fontSize: 13, fontFamily: "ui-monospace, monospace", color: C.dark, background: C.bg }} />
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button style={primary} onClick={copy}>{copied ? "הועתק ✓" : "להעתיק את הקישור"}</button>
                <span style={{ fontSize: 13, color: C.muted }}>הקישור מוצג רק עכשיו. העתיקו אותו לפני שסוגרים את העמוד.</span>
              </div>
            </div>
          )}

          {status?.connected && !link && (
            <p style={{ fontSize: 15, lineHeight: 1.6, color: C.dark }}>
              יש קישור פעיל{status.createdAt ? `, נוצר בתאריך ${day(status.createdAt)}` : ""}{status.lastUsedAt ? `, שימוש אחרון ${day(status.lastUsedAt)}` : ""}.
              {" "}כדי להעתיק אותו שוב יוצרים קישור חדש, והישן מפסיק לעבוד.
            </p>
          )}

          {status?.connected && (
            <div style={{ display: "flex", gap: 10, marginTop: 14, flexWrap: "wrap" }}>
              <button style={quiet} disabled={busy} onClick={() => setConfirm("new")}>קישור חדש</button>
              <button style={{ ...quiet, color: C.red }} disabled={busy} onClick={() => setConfirm("off")}>ניתוק</button>
            </div>
          )}

          {confirm && (
            <div style={{ marginTop: 14, padding: 14, borderRadius: 12, background: "#FFF7E6", border: `1px solid ${C.yellow}` }}>
              <p style={{ fontSize: 14, lineHeight: 1.6, color: C.dark, marginBottom: 10 }}>
                {confirm === "new"
                  ? "הקישור הישן יפסיק לעבוד, וצריך להדביק את החדש ב-Claude או ב-ChatGPT."
                  : "הקישור יפסיק לעבוד. ההצעות שכבר נוצרו נשארות."}
              </p>
              <div style={{ display: "flex", gap: 10 }}>
                <button style={{ ...primary, padding: "8px 16px", fontSize: 14 }} onClick={() => run(confirm)}>{confirm === "new" ? "ליצור קישור חדש" : "לנתק"}</button>
                <button style={quiet} onClick={() => setConfirm(null)}>ביטול</button>
              </div>
            </div>
          )}

          {error && <p role="alert" style={{ marginTop: 12, fontSize: 14, color: C.red }}>לא הצליח. נסו שוב.</p>}

          <p style={{ marginTop: 14, fontSize: 13, lineHeight: 1.6, color: C.muted }}>
            הקישור הוא כמו סיסמה: מי שמחזיק בו יכול ליצור הצעות מחיר ומשימות בחשבון שלכם. אל תשתפו אותו, ואם הוא הגיע למישהו אחר צרו קישור חדש.
          </p>
        </section>

        <Steps title="ב-Claude" steps={[
          "באתר או באפליקציה של Claude: הגדרות ← Connectors.",
          "Add custom connector, בשם כותבים תיקתוק, ומדביקים את הקישור.",
          "בשיחה חדשה מפעילים את תיקתוק ומבקשים: \"תכין הצעת מחיר לדני מחולון, צביעת 3 חדרים, 2,400 ש\"ח\".",
          "אפשר גם: \"תקבע לי פגישה עם רונית ביום חמישי ב-10:30\", או \"תוסיף משימה להתקשר לספק מחר\".",
        ]} />

        <Steps title="ב-ChatGPT" steps={[
          "ב-ChatGPT במחשב: Plugins ← Add ← Add custom MCP server.",
          "בשם כותבים תיקתוק, ב-Server URL מדביקים את הקישור, ב-Authentication בוחרים בלי אימות, מסמנים את תיבת האישור ולוחצים Create as a plugin.",
          "בשיחה חדשה בוחרים את תיקתוק מהכלים ומבקשים הצעת מחיר, משימה או פגישה.",
        ]} />

        <p style={{ fontSize: 13, lineHeight: 1.6, color: C.muted }}>
          ב-ChatGPT וב-Claude האפשרות לחבר כלי חיצוני קיימת רק בחלק מהמנויים. כל הצעה שנוצרת כך נספרת כמו הצעה שנוצרה באפליקציה.
        </p>
      </div>
    </main>
  );
}
