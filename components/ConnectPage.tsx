"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The owner's personal link for Claude or ChatGPT: make it, copy it, replace it, disconnect.
 * The link is shown only right after it is made (the server keeps its hash, not the link).
 */

interface Props {
  token: string;
}

type Scopes = { create: boolean; read: boolean; invoices: boolean };
type Status = { connected: boolean; createdAt: string | null; lastUsedAt: string | null; scopes: Scopes };
const DEFAULT_SCOPES: Scopes = { create: true, read: true, invoices: false };

/** What the link may do. Issuing invoices is not here yet: it gets its own switch, off, when it is built. */
const SWITCHES: { key: "create" | "read"; label: string; hint: string }[] = [
  { key: "create", label: "יצירת הצעות מחיר ומשימות", hint: "ה-AI יכול לשמור הצעות, משימות ופגישות בחשבון." },
  { key: "read", label: "קריאת מידע מהחשבון", hint: "ה-AI יכול לראות הצעות, אנשי קשר, משימות ומסמכים שהופקו." },
];

const C = { dark: "#06001F", blue: "#0066FE", yellow: "#FFBB4A", bg: "#F0F6FF", line: "#D6E4FF", muted: "#5B6478", red: "#C62828" };

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("he-IL") : "");

const card: React.CSSProperties = { background: "#fff", border: `1px solid ${C.line}`, borderRadius: 16, padding: 20 };
const primary: React.CSSProperties = { background: C.blue, color: "#fff", border: 0, borderRadius: 12, padding: "12px 20px", fontSize: 16, fontWeight: 600, fontFamily: "inherit", cursor: "pointer" };
const quiet: React.CSSProperties = { background: "transparent", color: C.blue, border: `1px solid ${C.line}`, borderRadius: 12, padding: "10px 16px", fontSize: 14, fontWeight: 500, fontFamily: "inherit", cursor: "pointer" };

/** The two logos (public/connect, supplied by Amit). The how-to steps live in Bubble, next to the button that opens this page. */
function Logo({ src, name }: { src: string; name: string }) {
  return (
    <span style={{ display: "inline-flex", alignItems: "center", justifyContent: "center", width: 56, height: 56, borderRadius: 16, background: "#fff", border: `1px solid ${C.line}` }}>
      {/* eslint-disable-next-line @next/next/no-img-element -- two small fixed files; no need for the image optimizer */}
      <img src={src} alt={name} width={34} height={34} style={{ display: "block" }} />
    </span>
  );
}

export default function ConnectPage({ token }: Props) {
  const [status, setStatus] = useState<Status | null>(null);
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirm, setConfirm] = useState<"new" | "off" | null>(null);
  const linkBox = useRef<HTMLInputElement>(null);

  const call = useCallback(async (method: "GET" | "POST" | "DELETE" | "PATCH", body?: Partial<Scopes>) => {
    const res = await fetch("/api/mcp-key", {
      method,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      ...(method === "POST" ? { body: "{}" } : method === "PATCH" ? { body: JSON.stringify(body ?? {}) } : {}),
    });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; link?: string } & Partial<Status>;
    if (!res.ok || !j.ok) throw new Error("failed");
    return j;
  }, [token]);

  useEffect(() => {
    call("GET")
      .then((j) => setStatus({ connected: !!j.connected, createdAt: j.createdAt ?? null, lastUsedAt: j.lastUsedAt ?? null, scopes: j.scopes ?? DEFAULT_SCOPES }))
      .catch(() => setError(true));
  }, [call]);

  const run = async (what: "new" | "off") => {
    setBusy(true); setError(false); setConfirm(null); setCopied(false);
    try {
      if (what === "new") {
        const j = await call("POST");
        setLink(j.link ?? "");
        setStatus((s) => ({ connected: true, createdAt: new Date().toISOString(), lastUsedAt: null, scopes: s?.scopes ?? DEFAULT_SCOPES }));
      } else {
        await call("DELETE");
        setLink("");
        setStatus((s) => ({ connected: false, createdAt: null, lastUsedAt: null, scopes: s?.scopes ?? DEFAULT_SCOPES }));
      }
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };

  /** A switch moves at once and goes back if the save failed. */
  const flip = async (key: "create" | "read") => {
    if (!status || busy) return;
    const before = status.scopes;
    const next = { ...before, [key]: !before[key] };
    setBusy(true); setError(false);
    setStatus({ ...status, scopes: next });
    try {
      const j = await call("PATCH", { [key]: next[key] });
      setStatus((s) => (s ? { ...s, scopes: j.scopes ?? next } : s));
    } catch {
      setStatus((s) => (s ? { ...s, scopes: before } : s));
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
      <div style={{ maxWidth: 520, margin: "0 auto", display: "grid", gap: 16 }}>
        <header style={{ textAlign: "center" }}>
          <div style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: 12, marginBottom: 14 }}>
            <Logo src="/connect/claude.jpg" name="Claude" />
            <Logo src="/connect/chatgpt.png" name="ChatGPT" />
          </div>
          <h1 style={{ fontSize: 22, fontWeight: 700, color: C.dark, marginBottom: 6 }}>הקישור האישי שלכם</h1>
          <p style={{ fontSize: 15, lineHeight: 1.6, color: C.muted }}>
            יוצרים קישור, מעתיקים, ומדביקים אותו ב-Claude או ב-ChatGPT.
          </p>
        </header>

        <section style={card}>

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

          {status?.connected && (
            <div style={{ marginTop: 18, paddingTop: 16, borderTop: `1px solid ${C.line}`, display: "grid", gap: 12 }}>
              <p style={{ fontSize: 14, fontWeight: 600, color: C.dark }}>מה מותר לקישור לעשות</p>
              {SWITCHES.map((s) => {
                const on = status.scopes[s.key];
                return (
                  <label key={s.key} style={{ display: "flex", alignItems: "center", gap: 12, cursor: busy ? "default" : "pointer" }}>
                    <button type="button" role="switch" aria-checked={on} aria-label={s.label} disabled={busy} onClick={() => flip(s.key)}
                      style={{ flex: "none", width: 44, height: 26, borderRadius: 13, border: 0, padding: 3, background: on ? C.blue : "#C5CCDA", cursor: "inherit", display: "flex", justifyContent: on ? "flex-start" : "flex-end" }}>
                      <span style={{ width: 20, height: 20, borderRadius: 10, background: "#fff", display: "block" }} />
                    </button>
                    <span style={{ display: "grid", gap: 2 }}>
                      <span style={{ fontSize: 15, color: C.dark }}>{s.label}</span>
                      <span style={{ fontSize: 13, color: C.muted }}>{s.hint}</span>
                    </span>
                  </label>
                );
              })}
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

          <p role="note" style={{ marginTop: 16, padding: "12px 14px", borderRadius: 12, background: "#FDECEC", border: `1px solid ${C.red}`, fontSize: 14, lineHeight: 1.6, fontWeight: 500, color: C.red }}>
            הקישור הוא כמו סיסמה. מי שמחזיק בו יכול לעשות בחשבון שלכם את מה שמסומן למעלה, כולל לראות פרטי לקוחות. אל תשתפו אותו עם אף אחד. אם הוא הגיע למישהו אחר, צרו קישור חדש מיד.
          </p>
        </section>
      </div>
    </main>
  );
}
